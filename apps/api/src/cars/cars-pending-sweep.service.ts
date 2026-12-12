import { Injectable, Logger, Optional } from '@nestjs/common';
import { sql, type ExpressionBuilder } from 'kysely';
import { AuditService } from '../audit/audit.service.js';
import { DatabaseService } from '../database/database.service.js';
import type { DB, OrderStatus } from '../database/database.types.js';
import { GovernancePaymentsService } from '../governance/governance-payments.service.js';
import { ORDER_EVENTS } from '../orders/order-events.js';
import { BookingHoldLedger } from '../portfolios/booking-hold.ledger.js';
import { AgentCarsProviderFactory } from '../providers-agent-cars/agent-cars.factory.js';
import { classifyCarReservationStatus } from './car-reservation-status.js';
import { driverSurname } from './driver-surname.js';

const PROVIDER = 'agent-cars';

/** Lo que el barrido escribe cuando una reserva en espera se resuelve en AgentCars. */
export const CAR_RESERVATION_EVENTS = {
  /** La arrendadora confirmó una reserva en espera / on request: la orden pasa a `confirmed`. */
  confirmed: 'CarReservationConfirmed',
  /** Se canceló o venció en AgentCars (p. ej. en espera sin activar): la orden pasa a `cancelled`. */
  cancelled: 'CarReservationCancelled',
  /** La arrendadora no la aceptó: la orden pasa a `failed`. */
  rejected: 'CarReservationRejected',
} as const;

/**
 * Hasta cuándo se sigue mirando una orden pendiente: hasta unos días después del retiro (ahí
 * AgentCars ya la resolvió o ya no importa). Una reserva en espera puede hacerse meses antes del
 * retiro, así que la antigüedad de la orden no la saca; sólo vale de tope para una orden sin fecha
 * de retiro legible.
 */
export const CAR_PENDING_MAX_AGE_DAYS = 120;
export const CAR_PENDING_PICKUP_GRACE_DAYS = 3;
/** Órdenes por tenant y corrida: un tenant con muchas no acapara el proveedor. */
export const CAR_PENDING_PER_TENANT_LIMIT = 50;
/** Pausa entre lecturas al proveedor: una a la vez y espaciadas, para no tumbar AgentCars. */
export const CAR_PENDING_CALL_GAP_MS = 500;

const DAY_MS = 24 * 60 * 60_000;

export interface CarPendingSweepReport {
  tenants: number;
  tenantsFailed: number;
  examined: number;
  confirmed: number;
  cancelled: number;
  rejected: number;
  /** Sigue en espera, o el estado no se entendió: la orden no se toca. */
  unchanged: number;
  /** La lectura al proveedor falló (no encontrada, red, credencial): se reintenta en la próxima. */
  failed: number;
}

interface PendingCarOrder {
  id: string;
  user_id: string;
  provider_order_id: string | null;
  passengers: unknown;
  search_criteria: unknown;
}

/**
 * Una cancelación en curso también deja la orden en `pending` (el claim la mueve ahí y el trigger
 * de 0060 devuelve la retención a `held`). El barrido no la toca: si leía «Confirmada» mientras
 * AgentCars procesaba la cancelación, la volvía a `confirmed` y el cierre de la cancelación ya no
 * encontraba la fila (409) con el auto cancelado en el proveedor y el saldo cobrado en la red.
 * Lo mismo que hace el barrido de vuelos (`FlightOrderLifecycleStore`).
 */
function noCancelInFlight(eb: ExpressionBuilder<DB, 'orders'>, tenantId: string) {
  return eb.not(
    eb.exists(
      eb
        .selectFrom('order_operations as op')
        .select(sql<number>`1`.as('one'))
        .whereRef('op.order_id', '=', 'orders.id')
        .where('op.tenant_id', '=', tenantId)
        .where((w) => w.or([w('op.status', '=', 'pending'), w('op.type', '=', 'cancel')])),
    ),
  );
}

/**
 * Barrido de las órdenes de autos que quedaron `pending` (en espera / on request, A3 de
 * docs/platform/19). Lee cada una en AgentCars con la credencial del tenant (la que resuelve el
 * factory: la propia o la heredada del consolidador) y, si se resolvió, mueve la orden y emite el
 * domain event. Una lectura a la vez con pausa entre ellas; un tenant que falla no frena a los demás.
 *
 * `orders` tiene RLS forzada: se recorren los tenants (sin RLS) y cada uno se lee con `withTenant`,
 * como el barrido de post-venta. Cada escritura es un CAS sobre `status = 'pending'`: dos corridas a
 * la vez, o una cancelación manual en medio, no se pisan.
 */
@Injectable()
export class CarsPendingSweepService {
  private readonly logger = new Logger('CarsPendingSweep');

  constructor(
    private readonly db: DatabaseService,
    private readonly factory: AgentCarsProviderFactory,
    private readonly audit: AuditService,
    @Optional() private readonly governance?: GovernancePaymentsService,
    /**
     * La retención de cartera de la reserva (CAMP-30). Una en espera que AgentCars confirma la cobra
     * el trigger de 0060; una que se cancela, vence o se rechaza la libera esta corrida. Opcional
     * para los dobles de las suites: en la app siempre está.
     */
    @Optional() private readonly holds?: BookingHoldLedger,
  ) {}

  async sweep(now: number = Date.now()): Promise<CarPendingSweepReport> {
    const report: CarPendingSweepReport = {
      tenants: 0,
      tenantsFailed: 0,
      examined: 0,
      confirmed: 0,
      cancelled: 0,
      rejected: 0,
      unchanged: 0,
      failed: 0,
    };
    const tenants = await this.db.db.selectFrom('tenants').select('id').orderBy('id').execute();
    report.tenants = tenants.length;
    for (const { id } of tenants) {
      try {
        await this.sweepTenant(id, now, report);
      } catch (err) {
        report.tenantsFailed += 1;
        this.logger.warn(`cars.pending_sweep.tenant_failed tenant=${id} error=${errorName(err)}`);
      }
    }
    this.logger.log(
      `cars.pending_sweep examined=${report.examined} confirmed=${report.confirmed} cancelled=${report.cancelled} rejected=${report.rejected} unchanged=${report.unchanged} failed=${report.failed} tenantsFailed=${report.tenantsFailed}`,
    );
    return report;
  }

  async sweepTenant(tenantId: string, now: number, report: CarPendingSweepReport): Promise<void> {
    const pending = (await this.db.withTenant(tenantId, (trx) =>
      trx
        .selectFrom('orders')
        .select(['id', 'user_id', 'provider_order_id', 'passengers', 'search_criteria'])
        .where('tenant_id', '=', tenantId)
        .where('provider', '=', PROVIDER)
        .where('status', '=', 'pending')
        // Los filtros van antes del LIMIT: filtradas después, 50 órdenes sin código o con el retiro
        // ya pasado ocupaban el cupo para siempre y las que importaban no se miraban nunca.
        .where('provider_order_id', 'is not', null)
        .where(sql<string>`btrim(provider_order_id)`, '<>', '')
        .where(pickupStillAhead(now))
        .where((eb) => noCancelInFlight(eb, tenantId))
        .orderBy('created_at', 'asc')
        .limit(CAR_PENDING_PER_TENANT_LIMIT)
        .execute(),
    )) as PendingCarOrder[];
    const due = pending.filter((o) => stillWorthChecking(o, now));
    if (due.length === 0) return;

    // Con el proveedor apagado para el tenant (kill-switch / gobierno), ni siquiera se lee.
    if (this.governance && !(await this.governance.isEnabled(tenantId, PROVIDER, ''))) return;

    const adapter = await this.factory.forTenant(tenantId);
    let first = true;
    for (const order of due) {
      const code = order.provider_order_id?.trim();
      const lastName = driverSurname(order.passengers);
      if (!code || !lastName) continue;
      if (!first) await this.pause(CAR_PENDING_CALL_GAP_MS);
      first = false;
      report.examined += 1;

      let providerStatus: string;
      try {
        providerStatus = (await adapter.myReservation({ lastName, confirmationCode: code })).status;
      } catch (err) {
        report.failed += 1;
        this.logger.warn(
          `cars.pending_sweep.read_failed tenant=${tenantId} order=${order.id} error=${errorName(err)}`,
        );
        continue;
      }

      const outcome = classifyCarReservationStatus(providerStatus);
      if (outcome === 'pending' || outcome === 'unknown') {
        report.unchanged += 1;
        continue;
      }
      const next: OrderStatus =
        outcome === 'confirmed' ? 'confirmed' : outcome === 'cancelled' ? 'cancelled' : 'failed';
      const moved = await this.db.withTenant(tenantId, (trx) =>
        trx
          .updateTable('orders')
          .set({ status: next })
          .where('id', '=', order.id)
          .where('status', '=', 'pending')
          .where((eb) => noCancelInFlight(eb, tenantId))
          .returning('id')
          .executeTakeFirst(),
      );
      // Otro (una cancelación manual, otra corrida) ya la movió: no se repite el evento.
      if (!moved) {
        report.unchanged += 1;
        continue;
      }
      report[outcome] += 1;
      if (next !== 'confirmed') await this.releaseHold(tenantId, order);
      await this.audit.emit({
        eventType: CAR_RESERVATION_EVENTS[outcome],
        tenantId,
        actorUserId: null,
        aggregateType: 'order',
        aggregateId: order.id,
        payload: {
          provider: PROVIDER,
          confirmationCode: code,
          previous: 'pending',
          current: next,
          providerStatus: providerStatus.slice(0, 60),
          source: 'pending-sweep',
        },
      });
    }
  }

  /**
   * Libera la retención de una orden que el barrido cerró `cancelled` o `failed`, en todos sus
   * niveles, por la misma vía que la cancelación de un auto. Best-effort: la orden ya se movió; si la
   * liberación falla o queda en conflicto, se escala y la retoma el rechazo desde Carteras.
   */
  private async releaseHold(tenantId: string, order: PendingCarOrder): Promise<void> {
    if (this.holds === undefined) return;
    let reason: string | undefined;
    try {
      const outcome = await this.holds.settle(tenantId, order.id, order.user_id);
      if (outcome === 'conflict') reason = 'portfolio-hold-state-conflict';
    } catch (err) {
      reason = 'portfolio-hold-release-failed';
      this.logger.warn(
        `cars.pending_sweep.hold_release_failed tenant=${tenantId} order=${order.id} error=${errorName(err)}`,
      );
    }
    if (reason === undefined) return;
    try {
      await this.audit.emit({
        eventType: ORDER_EVENTS.escalated,
        tenantId,
        actorUserId: null,
        aggregateType: 'order',
        aggregateId: order.id,
        payload: { provider: PROVIDER, reason, queued: false, source: 'pending-sweep' },
      });
    } catch {
      this.logger.warn(`cars.pending_sweep.hold_escalation_unsaved order=${order.id}`);
    }
  }

  /** Protegido para que las suites no duerman. */
  protected pause(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/**
 * El retiro todavía no pasó hace más de la gracia, con la fecha que guardó la orden. Una fecha
 * ilegible no se castea (rompería la consulta): esa orden se mira mientras no supere la antigüedad
 * máxima.
 */
export function pickupStillAhead(now: number) {
  const cutoff = new Date(now - CAR_PENDING_PICKUP_GRACE_DAYS * DAY_MS).toISOString().slice(0, 10);
  const since = new Date(now - CAR_PENDING_MAX_AGE_DAYS * DAY_MS);
  return sql<boolean>`case
    when (search_criteria ->> 'pickUpDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      then (search_criteria ->> 'pickUpDate')::date >= ${cutoff}::date
    else created_at >= ${since}
  end`;
}

function stillWorthChecking(order: PendingCarOrder, now: number): boolean {
  const criteria = asRecord(order.search_criteria);
  const pickUp = typeof criteria?.['pickUpDate'] === 'string' ? criteria['pickUpDate'] : '';
  const at = Date.parse(`${pickUp}T00:00:00Z`);
  // Sin fecha legible se sigue mirando: el tope de antigüedad de la consulta igual la saca.
  if (Number.isNaN(at)) return true;
  return at + CAR_PENDING_PICKUP_GRACE_DAYS * DAY_MS >= now;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'string') {
    try {
      return asRecord(JSON.parse(value) as unknown);
    } catch {
      return undefined;
    }
  }
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

function errorName(err: unknown): string {
  return err instanceof Error ? err.name : 'error';
}

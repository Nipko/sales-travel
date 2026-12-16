import { Injectable, Logger, Optional } from '@nestjs/common';
import type { OrderView } from '@sales-travel/domain';
import { AuditService } from '../audit/audit.service.js';
import type { OrderStatus } from '../database/database.types.js';
import { BookingHoldLedger } from '../portfolios/booking-hold.ledger.js';
import { FlightProviderRegistry } from '../providers/flight-provider.registry.js';
import { isTestSelectedOffer } from '../providers/provider-environment.js';
import {
  LIFECYCLE_CALL_GAP_MS,
  LIFECYCLE_PENDING_BATCH,
  LIFECYCLE_READ_BATCH,
  PENDING_ABANDON_AFTER_MS,
  PENDING_READ_AFTER_MS,
  cancelledProviderStatus,
  confirmedLifecycleTrigger,
  firstDepartureAt,
  lifecycleReadVerdict,
  pendingLifecyclePlan,
  type LifecycleReadVerdict,
} from './flight-order-lifecycle.plan.js';
import {
  FlightOrderLifecycleStore,
  type LifecycleCandidate,
} from './flight-order-lifecycle.store.js';
import { ORDER_EVENTS } from './order-events.js';
import { OrdersService } from './orders.service.js';

/** Lo que dejó el barrido de UN tenant. Sólo conteos. */
export interface FlightLifecycleSweepReport {
  /** Órdenes candidatas que se miraron (confirmadas vencidas y pendientes atascadas). */
  examined: number;
  /** Lecturas que el proveedor contestó (las que fallaron van en `unavailable`). */
  read: number;
  /** Pasaron a `cancelled` porque el proveedor las da por canceladas. */
  cancelled: number;
  /** Creaciones sin localizador cerradas como `failed`, sin llamar al proveedor. */
  abandoned: number;
  /** El proveedor contestó y no hay nada que mover: viva, inexistente o con tiquetes. */
  unchanged: number;
  /** La lectura falló: nada cambia y se reintenta al cumplirse el intervalo. */
  unavailable: number;
  /** No tocaba todavía, u otra corrida o una persona se adelantó. */
  skipped: number;
  /** La base falló en el candado o en la transición. */
  failed: number;
}

export function emptyFlightLifecycleReport(): FlightLifecycleSweepReport {
  return {
    examined: 0,
    read: 0,
    cancelled: 0,
    abandoned: 0,
    unchanged: 0,
    unavailable: 0,
    skipped: 0,
    failed: 0,
  };
}

type Trigger = 'departed' | 'deadline-passed' | 'stuck';

function errorName(error: unknown): string {
  return error instanceof Error ? error.name.slice(0, 64) : 'UnknownError';
}

/**
 * Conciliación automática de reservas de vuelo vencidas o atascadas (CAMP-08). La corre el barrido
 * de post-venta cada 15 minutos, tenant por tenant; las decisiones están en
 * `flight-order-lifecycle.plan.ts`.
 *
 * - Una **confirmada sin emitir** con el plazo de emisión vencido o la salida pasada se relee al
 *   proveedor con la cuenta de la reserva (la misma lectura que «Consultar estado», que además
 *   guarda localizadores, documentos y plazo). Si el proveedor la da por cancelada, pasa a
 *   `cancelled`, con su `domain_event` en la misma transacción, y su retención de cartera se cierra
 *   como en una cancelación. Cualquier otra respuesta —o ninguna— la deja como está.
 * - Una **pendiente en creación** con localizador, igual. Sin localizador, pasado el umbral, se
 *   cierra `failed` sin llamar al proveedor ({@link FlightOrderLifecycleStore.markAbandoned}).
 *
 * Idempotente: el candado de 0105 (`lifecycle_checked_at`) se toma con un CAS antes de leer, y cada
 * transición es un CAS sobre el estado sin operaciones en curso. Acotado: a lo sumo
 * {@link LIFECYCLE_READ_BATCH} lecturas por tenant y corrida, una a la vez y espaciadas. Los logs
 * llevan códigos e ids internos, nunca el localizador ni datos del pasajero.
 *
 * Nunca escribe al proveedor: ni cancela, ni emite, ni reenvía una creación.
 */
@Injectable()
export class FlightOrderLifecycleService {
  private readonly logger = new Logger('FlightOrderLifecycle');

  constructor(
    private readonly store: FlightOrderLifecycleStore,
    private readonly orders: OrdersService,
    private readonly registry: FlightProviderRegistry,
    private readonly audit: AuditService,
    /** La retención de cartera (0060). Opcional para los dobles: en la app siempre está. */
    @Optional() private readonly holds?: BookingHoldLedger,
  ) {}

  async sweepTenant(
    tenantId: string,
    now: number = Date.now(),
  ): Promise<FlightLifecycleSweepReport> {
    const report = emptyFlightLifecycleReport();
    const providers = this.registry.registeredProviders().map((p) => p.code);
    const readable = providers.filter((code) => this.registry.capabilitiesOf(code)?.retrieve);
    const at = new Date(now);
    let reads = 0;

    const confirmed = await this.store.listConfirmed(tenantId, readable, at, LIFECYCLE_READ_BATCH);
    for (const order of confirmed) {
      report.examined += 1;
      const trigger = confirmedLifecycleTrigger(
        {
          deadlineAt: order.deadlineAt?.getTime(),
          departureAt: firstDepartureAt(order.selectedOffer, order.searchCriteria),
        },
        now,
      );
      if (trigger === null) {
        // La consulta la eligió por la fecha y el plan dice que todavía no: se toma igual el turno
        // para que no ocupe el lote en cada corrida.
        report.skipped += 1;
        await this.claim(tenantId, order, at, report, false);
        continue;
      }
      if (!(await this.claim(tenantId, order, at, report, true))) continue;
      if (reads > 0) await this.pause(LIFECYCLE_CALL_GAP_MS);
      reads += 1;
      await this.reconcileRead(tenantId, order, 'confirmed', trigger, report);
    }

    const pending = await this.store.listPending(tenantId, providers, at, LIFECYCLE_PENDING_BATCH);
    for (const order of pending) {
      report.examined += 1;
      const plan = pendingLifecyclePlan(
        {
          createdAt: order.createdAt.getTime(),
          locator: order.providerOrderId,
          departureAt: firstDepartureAt(order.selectedOffer, order.searchCriteria),
        },
        now,
      );
      if (plan.kind === 'wait') {
        report.skipped += 1;
        continue;
      }
      if (plan.kind === 'abandon') {
        await this.abandon(tenantId, order, plan.trigger, now, report);
        continue;
      }
      if (!readable.includes(order.provider) || reads >= LIFECYCLE_READ_BATCH) {
        report.skipped += 1;
        continue;
      }
      if (!(await this.claim(tenantId, order, at, report, true))) continue;
      if (reads > 0) await this.pause(LIFECYCLE_CALL_GAP_MS);
      reads += 1;
      await this.reconcileRead(tenantId, order, 'pending', 'stuck', report);
    }

    return report;
  }

  /** El candado de la relectura. `false` si otra corrida la tiene o la base falló (contado). */
  private async claim(
    tenantId: string,
    order: LifecycleCandidate,
    at: Date,
    report: FlightLifecycleSweepReport,
    count: boolean,
  ): Promise<boolean> {
    try {
      const claimed = await this.store.claim(tenantId, order.orderId, at);
      if (!claimed && count) report.skipped += 1;
      return claimed;
    } catch (error) {
      report.failed += 1;
      this.logger.warn(
        `flights.lifecycle.claim_failed tenant=${tenantId} order=${order.orderId} error=${errorName(error)}`,
      );
      return false;
    }
  }

  /** Lee la reserva al proveedor y refleja sólo una cancelación explícita. */
  private async reconcileRead(
    tenantId: string,
    order: LifecycleCandidate,
    from: Extract<OrderStatus, 'confirmed' | 'pending'>,
    trigger: Trigger,
    report: FlightLifecycleSweepReport,
  ): Promise<void> {
    let view: OrderView | null;
    try {
      view = await this.orders.retrieveFlightOrder(tenantId, {
        id: order.orderId,
        provider: order.provider,
        provider_account_id: order.providerAccountId,
        provider_order_id: order.providerOrderId,
      });
    } catch (error) {
      view = null;
      this.logger.warn(
        `flights.lifecycle.read_failed tenant=${tenantId} order=${order.orderId} provider=${order.provider} error=${errorName(error)}`,
      );
    }
    report.read += view === null ? 0 : 1;
    const verdict: LifecycleReadVerdict = lifecycleReadVerdict(view);
    if (verdict === 'unavailable') {
      report.unavailable += 1;
      return;
    }
    if (verdict !== 'cancelled') {
      report.unchanged += 1;
      this.logger.log(
        `flights.lifecycle.unchanged tenant=${tenantId} order=${order.orderId} provider=${order.provider} status=${from} trigger=${trigger} verdict=${verdict}`,
      );
      return;
    }

    const providerStatus = cancelledProviderStatus(view);
    let moved: boolean;
    try {
      moved = await this.store.markCancelled(tenantId, order.orderId, from, (trx) =>
        this.audit.emitWithin(trx, {
          eventType: ORDER_EVENTS.lifecycleReconciled,
          tenantId,
          actorUserId: null,
          aggregateType: 'order',
          aggregateId: order.orderId,
          payload: {
            provider: order.provider,
            source: 'lifecycle-sweep',
            previous: from,
            current: 'cancelled',
            reason: 'provider-cancelled',
            trigger,
            ...(providerStatus === undefined ? {} : { providerStatus }),
            testContent: isTestSelectedOffer(order.selectedOffer),
          },
        }),
      );
    } catch (error) {
      report.failed += 1;
      this.logger.warn(
        `flights.lifecycle.cancel_failed tenant=${tenantId} order=${order.orderId} error=${errorName(error)}`,
      );
      return;
    }
    if (!moved) {
      report.skipped += 1;
      return;
    }
    report.cancelled += 1;
    this.logger.log(
      `flights.lifecycle.cancelled tenant=${tenantId} order=${order.orderId} provider=${order.provider} previous=${from} trigger=${trigger}`,
    );
    await this.settleHold(tenantId, order);
  }

  /** Cierra como `failed` una creación sin localizador, sin llamar al proveedor. */
  private async abandon(
    tenantId: string,
    order: LifecycleCandidate,
    trigger: 'departed' | 'stuck',
    now: number,
    report: FlightLifecycleSweepReport,
  ): Promise<void> {
    // El CAS repite el umbral del plan: una orden que cambió entre la lectura y el cierre no se toca.
    const createdBefore = new Date(
      now - (trigger === 'departed' ? PENDING_READ_AFTER_MS : PENDING_ABANDON_AFTER_MS),
    );
    let moved: boolean;
    try {
      moved = await this.store.markAbandoned(tenantId, order.orderId, createdBefore, (trx) =>
        this.audit.emitWithin(trx, {
          eventType: ORDER_EVENTS.lifecycleReconciled,
          tenantId,
          actorUserId: null,
          aggregateType: 'order',
          aggregateId: order.orderId,
          payload: {
            provider: order.provider,
            source: 'lifecycle-sweep',
            previous: 'pending',
            current: 'failed',
            reason: 'create-unresolved',
            trigger,
            pendingMinutes: Math.max(0, Math.floor((now - order.createdAt.getTime()) / 60_000)),
            reconciliationRequired: true,
            testContent: isTestSelectedOffer(order.selectedOffer),
          },
        }),
      );
    } catch (error) {
      report.failed += 1;
      this.logger.warn(
        `flights.lifecycle.abandon_failed tenant=${tenantId} order=${order.orderId} error=${errorName(error)}`,
      );
      return;
    }
    if (!moved) {
      report.skipped += 1;
      return;
    }
    report.abandoned += 1;
    this.logger.warn(
      `flights.lifecycle.abandoned tenant=${tenantId} order=${order.orderId} provider=${order.provider} trigger=${trigger}`,
    );
    await this.settleHold(tenantId, order);
  }

  /**
   * La retención de cartera de la orden, según el estado en que quedó (cancelada o fallida: se
   * libera), como en una cancelación. Nunca lanza: la orden ya quedó conciliada, y un conflicto o
   * una caída se escalan a una persona.
   */
  private async settleHold(tenantId: string, order: LifecycleCandidate): Promise<void> {
    if (this.holds === undefined) return;
    let reason: 'portfolio-hold-state-conflict' | 'portfolio-hold-release-failed' | undefined;
    let failure: string | undefined;
    try {
      const outcome = await this.holds.settle(tenantId, order.orderId, order.userId);
      if (outcome === 'conflict') reason = 'portfolio-hold-state-conflict';
    } catch (error) {
      reason = 'portfolio-hold-release-failed';
      failure = errorName(error);
    }
    if (reason === undefined) return;
    this.logger.warn(
      `flights.lifecycle.hold_${reason === 'portfolio-hold-state-conflict' ? 'conflict' : 'release_failed'} tenant=${tenantId} order=${order.orderId}${failure === undefined ? '' : ` error=${failure}`}`,
    );
    await this.audit.emit({
      eventType: ORDER_EVENTS.escalated,
      tenantId,
      actorUserId: null,
      aggregateType: 'order',
      aggregateId: order.orderId,
      payload: {
        provider: order.provider,
        reason,
        source: 'lifecycle-sweep',
        queued: false,
        ...(failure === undefined ? {} : { errorName: failure }),
      },
    });
  }

  /** Protegido para que las suites no duerman. */
  protected pause(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

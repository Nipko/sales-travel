import { Injectable } from '@nestjs/common';
import { sql, type ExpressionBuilder, type Transaction } from 'kysely';
import { DatabaseService } from '../database/database.service.js';
import type { DB, OrderStatus } from '../database/database.types.js';
import {
  CREATE_ABANDONED_MARKER,
  LIFECYCLE_GRACE_MS,
  LIFECYCLE_RECHECK_MS,
  LIFECYCLE_WINDOW_MS,
  PENDING_ABANDON_AFTER_MS,
  PENDING_READ_AFTER_MS,
  utcDateOf,
} from './flight-order-lifecycle.plan.js';

/**
 * Lo que la conciliación de reservas vencidas o atascadas (CAMP-08) lee y escribe en Postgres.
 *
 * Todo con el tenant fijado (`withTenant`): `orders`, `flight_order_tracking`, sus documentos y las
 * operaciones tienen RLS forzada, y el barrido recorre los tenants uno por uno. Cada escritura es un
 * CAS: dos corridas o dos réplicas a la vez, o una persona que cancela o emite en el medio, no se
 * pisan.
 */

/** Una orden de vuelo candidata, sin PII: lo justo para leerla al proveedor y decidir. */
export interface LifecycleCandidate {
  readonly orderId: string;
  readonly provider: string;
  readonly providerAccountId: string | null;
  readonly providerOrderId: string | null;
  /** El dueño de la orden: el actor de la retención de cartera que se cierra. */
  readonly userId: string;
  readonly selectedOffer: unknown;
  readonly searchCriteria: unknown;
  readonly createdAt: Date;
  /** El instante del plazo de emisión guardado por la última lectura (0084), si lo hay. */
  readonly deadlineAt: Date | null;
}

/** Lo que acompaña a una transición: el `domain_event`, en la misma transacción. */
export type LifecycleTransitionHook = (trx: Transaction<DB>) => Promise<void>;

function dateOrNull(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value : new Date(value);
}

/** Ninguna operación en curso sobre la orden: se está cancelando, emitiendo o cambiando. */
function noPendingOperation(eb: ExpressionBuilder<DB, 'orders'>, tenantId: string) {
  return eb.not(
    eb.exists(
      eb
        .selectFrom('order_operations as op')
        .select(sql<number>`1`.as('one'))
        .whereRef('op.order_id', '=', 'orders.id')
        .where('op.tenant_id', '=', tenantId)
        .where('op.status', '=', 'pending'),
    ),
  );
}

/**
 * Ninguna cancelación, en ningún estado. Una orden `pending` con una cancelación detrás no está en
 * creación: es una cancelación sin verificar (HARD-1) que concilia una persona.
 */
function noCancelOperation(eb: ExpressionBuilder<DB, 'orders'>, tenantId: string) {
  return eb.not(
    eb.exists(
      eb
        .selectFrom('order_operations as op')
        .select(sql<number>`1`.as('one'))
        .whereRef('op.order_id', '=', 'orders.id')
        .where('op.tenant_id', '=', tenantId)
        .where('op.type', '=', 'cancel'),
    ),
  );
}

@Injectable()
export class FlightOrderLifecycleStore {
  constructor(private readonly db: DatabaseService) {}

  /**
   * Las órdenes de vuelo confirmadas de ESTE tenant que pueden haber vencido: con localizador, sin un
   * tiquete emitido guardado, sin operaciones en curso, sin relectura reciente, y con el plazo de
   * emisión vencido (por su instante) o con la fecha de ida ya pasada (por la búsqueda; el instante
   * exacto de la salida lo decide el plan). Las nunca revisadas primero, después la más vieja.
   */
  async listConfirmed(
    tenantId: string,
    providers: readonly string[],
    now: Date,
    limit: number,
  ): Promise<LifecycleCandidate[]> {
    if (providers.length === 0) return [];
    const nowMs = now.getTime();
    const deadlineBefore = new Date(nowMs - LIFECYCLE_GRACE_MS);
    const windowStart = new Date(nowMs - LIFECYCLE_WINDOW_MS);
    const recheckBefore = new Date(nowMs - LIFECYCLE_RECHECK_MS);
    // La fecha de ida es la local del vuelo: «antes de ayer en UTC» ya salió en cualquier zona.
    const departedOnOrBefore = utcDateOf(nowMs - 24 * 60 * 60_000);
    const departedSince = utcDateOf(nowMs - LIFECYCLE_WINDOW_MS - 2 * 24 * 60 * 60_000);
    const departureDate = sql<string>`o.search_criteria->>'departureDate'`;

    const rows = await this.db.withTenant(tenantId, (trx) =>
      trx
        .selectFrom('orders as o')
        .leftJoin('flight_order_tracking as t', (join) =>
          join.onRef('t.order_id', '=', 'o.id').onRef('t.tenant_id', '=', 'o.tenant_id'),
        )
        .select([
          'o.id',
          'o.provider',
          'o.provider_account_id',
          'o.provider_order_id',
          'o.user_id',
          'o.selected_offer',
          'o.search_criteria',
          'o.created_at',
          't.ticketing_deadline_at',
        ])
        .where('o.tenant_id', '=', tenantId)
        .where('o.status', '=', 'confirmed')
        .where('o.provider', 'in', [...providers])
        .where('o.provider_order_id', 'is not', null)
        .where((eb) =>
          eb.or([
            eb('t.lifecycle_checked_at', 'is', null),
            eb('t.lifecycle_checked_at', '<=', recheckBefore),
          ]),
        )
        .where((eb) =>
          eb.or([
            eb.and([
              eb('t.ticketing_deadline_at', '<=', deadlineBefore),
              eb('t.ticketing_deadline_at', '>', windowStart),
            ]),
            eb.and([
              eb(departureDate, '<=', departedOnOrBefore),
              eb(departureDate, '>=', departedSince),
            ]),
          ]),
        )
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('order_flight_documents as d')
                .select(sql<number>`1`.as('one'))
                .whereRef('d.order_id', '=', 'o.id')
                .where('d.tenant_id', '=', tenantId)
                .where('d.kind', '=', 'TICKET')
                .where('d.status', '=', 'ISSUED'),
            ),
          ),
        )
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('order_operations as op')
                .select(sql<number>`1`.as('one'))
                .whereRef('op.order_id', '=', 'o.id')
                .where('op.tenant_id', '=', tenantId)
                .where('op.status', '=', 'pending'),
            ),
          ),
        )
        .orderBy(sql`t.lifecycle_checked_at ASC NULLS FIRST`)
        .orderBy('o.created_at')
        .orderBy('o.id')
        .limit(limit)
        .execute(),
    );
    return rows.map((row) => ({
      orderId: row.id,
      provider: row.provider,
      providerAccountId: row.provider_account_id,
      providerOrderId: row.provider_order_id,
      userId: row.user_id,
      selectedOffer: row.selected_offer,
      searchCriteria: row.search_criteria,
      createdAt: dateOrNull(row.created_at as unknown as Date | string) ?? new Date(0),
      deadlineAt: dateOrNull(row.ticketing_deadline_at),
    }));
  }

  /**
   * Las órdenes de vuelo de ESTE tenant que siguen `pending` hace más de
   * {@link PENDING_READ_AFTER_MS}, sin ninguna cancelación (en ningún estado) ni operación en curso.
   * Con localizador: dentro de la ventana y sin relectura reciente. Sin localizador: sólo las que ya
   * pueden cerrarse (viejas, o con la fecha de ida pasada). La más vieja primero.
   */
  async listPending(
    tenantId: string,
    providers: readonly string[],
    now: Date,
    limit: number,
  ): Promise<LifecycleCandidate[]> {
    if (providers.length === 0) return [];
    const nowMs = now.getTime();
    const stuckBefore = new Date(nowMs - PENDING_READ_AFTER_MS);
    const abandonBefore = new Date(nowMs - PENDING_ABANDON_AFTER_MS);
    const windowStart = new Date(nowMs - LIFECYCLE_WINDOW_MS);
    const recheckBefore = new Date(nowMs - LIFECYCLE_RECHECK_MS);
    const departedOnOrBefore = utcDateOf(nowMs - 24 * 60 * 60_000);

    const rows = await this.db.withTenant(tenantId, (trx) =>
      trx
        .selectFrom('orders')
        .leftJoin('flight_order_tracking as t', (join) =>
          join.onRef('t.order_id', '=', 'orders.id').onRef('t.tenant_id', '=', 'orders.tenant_id'),
        )
        .select([
          'orders.id',
          'orders.provider',
          'orders.provider_account_id',
          'orders.provider_order_id',
          'orders.user_id',
          'orders.selected_offer',
          'orders.search_criteria',
          'orders.created_at',
          't.ticketing_deadline_at',
        ])
        .where('orders.tenant_id', '=', tenantId)
        .where('orders.status', '=', 'pending')
        .where('orders.provider', 'in', [...providers])
        .where(sql<Date>`orders.created_at`, '<=', stuckBefore)
        .where((eb) =>
          eb.or([
            eb.and([
              eb('orders.provider_order_id', 'is not', null),
              eb(sql<Date>`orders.created_at`, '>=', windowStart),
              eb.or([
                eb('t.lifecycle_checked_at', 'is', null),
                eb('t.lifecycle_checked_at', '<=', recheckBefore),
              ]),
            ]),
            eb.and([
              eb('orders.provider_order_id', 'is', null),
              eb.or([
                eb(sql<Date>`orders.created_at`, '<=', abandonBefore),
                eb(sql<string>`orders.search_criteria->>'departureDate'`, '<=', departedOnOrBefore),
              ]),
            ]),
          ]),
        )
        .where((eb) => noCancelOperation(eb, tenantId))
        .where((eb) => noPendingOperation(eb, tenantId))
        .orderBy('orders.created_at')
        .orderBy('orders.id')
        .limit(limit)
        .execute(),
    );
    return rows.map((row) => ({
      orderId: row.id,
      provider: row.provider,
      providerAccountId: row.provider_account_id,
      providerOrderId: row.provider_order_id,
      userId: row.user_id,
      selectedOffer: row.selected_offer,
      searchCriteria: row.search_criteria,
      createdAt: dateOrNull(row.created_at as unknown as Date | string) ?? new Date(0),
      deadlineAt: dateOrNull(row.ticketing_deadline_at),
    }));
  }

  /**
   * Toma la relectura de la orden: `lifecycle_checked_at` (0105) pasa de NULL, o de más viejo que el
   * intervalo de relectura, a `now`. Es el candado ANTES de llamar al proveedor —otra corrida u otra
   * réplica no la lee a la vez— y el ritmo: haya contestado o no, no se relee hasta el próximo
   * intervalo. `false`: otra corrida la tomó.
   */
  async claim(tenantId: string, orderId: string, now: Date): Promise<boolean> {
    const recheckBefore = new Date(now.getTime() - LIFECYCLE_RECHECK_MS);
    const row = await this.db.withTenant(tenantId, (trx) =>
      trx
        .insertInto('flight_order_tracking')
        .values({ order_id: orderId, tenant_id: tenantId, lifecycle_checked_at: now })
        .onConflict((oc) =>
          oc
            .column('order_id')
            .doUpdateSet({ lifecycle_checked_at: now })
            .where((eb) =>
              eb.or([
                eb('flight_order_tracking.lifecycle_checked_at', 'is', null),
                eb('flight_order_tracking.lifecycle_checked_at', '<=', recheckBefore),
              ]),
            ),
        )
        .returning('order_id')
        .executeTakeFirst(),
    );
    return row !== undefined;
  }

  /**
   * `from` → `cancelled` porque el proveedor la da por cancelada. CAS sobre el estado y sobre que no
   * haya una operación en curso (una persona que cancela o emite en el medio gana); una pendiente,
   * además, sin ninguna cancelación detrás. `hook` escribe el `domain_event` en la misma transacción:
   * o quedan los dos, o ninguno. `false`: otro camino ya la movió.
   */
  async markCancelled(
    tenantId: string,
    orderId: string,
    from: Extract<OrderStatus, 'confirmed' | 'pending'>,
    hook: LifecycleTransitionHook,
  ): Promise<boolean> {
    return this.db.withTenant(tenantId, async (trx) => {
      let update = trx
        .updateTable('orders')
        .set({ status: 'cancelled' })
        .where('id', '=', orderId)
        .where('tenant_id', '=', tenantId)
        .where('status', '=', from)
        .where('provider_order_id', 'is not', null)
        .where((eb) => noPendingOperation(eb, tenantId));
      if (from === 'pending') update = update.where((eb) => noCancelOperation(eb, tenantId));
      const moved = await update.returning('id').executeTakeFirst();
      if (moved === undefined) return false;
      await hook(trx);
      return true;
    });
  }

  /**
   * Cierra como `failed` una creación sin localizador que no se resolvió: sin llamar al proveedor.
   * CAS sobre `pending`, sin localizador, creada antes de `createdBefore` y sin operaciones. El
   * marcador dice que puede haber algo del otro lado; `provider_raw` sólo se completa si estaba vacío
   * (el intent abierto), así un cierre tardío del saga —su CAS mira `provider_raw IS NULL`— tampoco
   * escribe. La clave de creación NO se libera: el mismo formulario reenviado sigue viendo esta
   * orden en vez de reservar otra vez, como pide «No vuelvas a reservar».
   */
  async markAbandoned(
    tenantId: string,
    orderId: string,
    createdBefore: Date,
    hook: LifecycleTransitionHook,
  ): Promise<boolean> {
    return this.db.withTenant(tenantId, async (trx) => {
      const moved = await trx
        .updateTable('orders')
        .set({
          status: 'failed',
          error_message: CREATE_ABANDONED_MARKER,
          provider_raw: sql`COALESCE(provider_raw, ${JSON.stringify({
            phase: 'create',
            outcome: 'UNRESOLVED',
            closedBy: 'lifecycle-sweep',
          })}::jsonb)`,
        })
        .where('id', '=', orderId)
        .where('tenant_id', '=', tenantId)
        .where('status', '=', 'pending')
        .where('provider_order_id', 'is', null)
        .where(sql<Date>`created_at`, '<=', createdBefore)
        .where((eb) => noCancelOperation(eb, tenantId))
        .where((eb) => noPendingOperation(eb, tenantId))
        .returning('id')
        .executeTakeFirst();
      if (moved === undefined) return false;
      await hook(trx);
      return true;
    });
  }
}

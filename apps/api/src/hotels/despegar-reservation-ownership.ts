import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { DatabaseService } from '../database/database.service.js';
import { DESPEGAR_HOTELS_PROVIDER_CODE } from '../providers-despegar/despegar-hotel-provider.adapter.js';

/**
 * De qué agencia es una reserva de Despegar (QA-H-30, db/migrations/0103).
 *
 * Es suya si es la reserva de una orden suya (`orders.provider_order_id`, el flujo neutral del
 * panel) o si la hizo ella por el Book directo, que no abre orden y la anota en
 * `despegar_direct_reservations`. Todo corre con el tenant fijado: la RLS de las dos tablas deja
 * fuera lo de otro tenant aunque el filtro explícito faltara.
 */
@Injectable()
export class DespegarReservationOwnership {
  constructor(private readonly db: DatabaseService) {}

  async isOwned(tenantId: string, reservationId: string): Promise<boolean> {
    return this.db.withTenant(tenantId, async (trx) => {
      const r = await sql<{ ok: boolean }>`
        SELECT EXISTS (
          SELECT 1 FROM orders
          WHERE tenant_id = ${tenantId}::uuid
            AND provider = ${DESPEGAR_HOTELS_PROVIDER_CODE}
            AND provider_order_id = ${reservationId}
        ) OR EXISTS (
          SELECT 1 FROM despegar_direct_reservations
          WHERE tenant_id = ${tenantId}::uuid AND reservation_id = ${reservationId}
        ) AS ok
      `.execute(trx);
      return r.rows[0]?.ok === true;
    });
  }

  /** La orden del tenant a la que pertenece la reserva, si la hay. */
  async orderOf(tenantId: string, reservationId: string): Promise<string | undefined> {
    return this.db.withTenant(tenantId, async (trx) => {
      const r = await sql<{ id: string }>`
        SELECT id FROM orders
        WHERE tenant_id = ${tenantId}::uuid
          AND provider = ${DESPEGAR_HOTELS_PROVIDER_CODE}
          AND provider_order_id = ${reservationId}
        LIMIT 1
      `.execute(trx);
      return r.rows[0]?.id;
    });
  }

  /** Anota la reserva de un Book directo a nombre del tenant. Una ya anotada no cambia de dueño. */
  async record(tenantId: string, reservationId: string, userId?: string): Promise<void> {
    await this.db.withTenant(tenantId, (trx) =>
      sql`
        INSERT INTO despegar_direct_reservations (reservation_id, tenant_id, created_by)
        VALUES (${reservationId}, ${tenantId}::uuid, ${userId ?? null}::uuid)
        ON CONFLICT (reservation_id) DO NOTHING
      `.execute(trx),
    );
  }
}

import { sql } from 'kysely';
import type { DatabaseService } from '../database/database.service.js';
import type { FakeHotelAccount, FakeHotelAccounts } from './fake-hotels.js';

interface AccountRow {
  id: string | null;
  tenant_id: string | null;
  updated_at: Date | null;
}

function accountOf(row: AccountRow | undefined): FakeHotelAccount | undefined {
  if (!row?.id || !row.tenant_id) return undefined;
  return { id: row.id, ownerTenantId: row.tenant_id, updatedAt: row.updated_at ?? new Date(0) };
}

/**
 * La cuenta de `fake-hotels` por las mismas funciones que usa la bóveda: la propia o la heredable
 * del ancestro más cercano para vender, y la de la orden (si sigue en la red) para su post-venta.
 * No lee `credentials_enc`: el falso no tiene secreto.
 */
export class DbFakeHotelAccounts implements FakeHotelAccounts {
  constructor(private readonly db: Pick<DatabaseService, 'db' | 'withTenant'>) {}

  async forTenant(tenantId: string): Promise<FakeHotelAccount | undefined> {
    const result = await sql<AccountRow>`
      SELECT id, tenant_id, updated_at FROM resolve_provider_account(${tenantId}::uuid, 'fake-hotels')
    `.execute(this.db.db);
    return accountOf(result.rows[0]);
  }

  async forOrder(tenantId: string, orderId: string): Promise<FakeHotelAccount | undefined> {
    const row = await this.db.withTenant(tenantId, async (trx) => {
      const result = await sql<AccountRow & { provider_code: string | null }>`
        SELECT id, tenant_id, updated_at, provider_code
          FROM resolve_order_provider_account(${orderId}::uuid)
      `.execute(trx);
      return result.rows[0];
    });
    return row?.provider_code === 'fake-hotels' ? accountOf(row) : undefined;
  }
}

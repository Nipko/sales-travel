import { randomBytes, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../audit/audit.service.js';
import { DatabaseService } from '../database/database.service.js';
import type { DB } from '../database/database.types.js';
import { ExternalOrderIntentService } from '../orders/external-order-intent.service.js';
import { BookingHoldLedger } from '../portfolios/booking-hold.ledger.js';
import { BookingHoldPolicyService } from '../portfolios/booking-hold-policy.service.js';
import {
  clearWalletHoldsOfTenants,
  seedWallet,
} from '../portfolios/__fixtures__/wallet-hold-seed.js';
import type { AgentCarsProviderFactory } from '../providers-agent-cars/agent-cars.factory.js';
import { platformRootId } from '../__fixtures__/platform-root.js';
import {
  CAR_CREATE_ABANDONED_MARKER,
  CarsPendingSweepService,
  type CarPendingSweepReport,
} from './cars-pending-sweep.service.js';

function emptyReport(): CarPendingSweepReport {
  return {
    tenants: 0,
    tenantsFailed: 0,
    examined: 0,
    confirmed: 0,
    cancelled: 0,
    rejected: 0,
    unchanged: 0,
    failed: 0,
    abandoned: 0,
  };
}

/**
 * Una reserva de autos que quedó abierta sin código (la respuesta de AgentCars se perdió, o el
 * proceso cayó a mitad) retenía la cartera para siempre: el barrido sólo lee las que tienen código.
 * Desde lote 10 la cierra `failed` a las 24 h y libera la retención en toda la red, con el SQL real
 * como `app_user` (RLS y guardas de 0060).
 *
 * Se salta sin credenciales de app_user (APP_USER_PASSWORD), como wallets-rls.
 */
const hasDb = Boolean(process.env['PGHOST'] && process.env['APP_USER_PASSWORD']);
const d = hasDb ? describe : describe.skip;

d('barrido de autos: las creaciones sin código liberan su retención (app_user)', () => {
  const sfx = randomBytes(4).toString('hex');
  /** SUPERUSUARIO: sólo para montar la red, envejecer órdenes, mirar y desmontar. */
  const admin = new pg.Pool();
  const database = new DatabaseService();
  database.db = new Kysely<DB>({
    dialect: new PostgresDialect({
      pool: new pg.Pool({
        user: 'app_user',
        password: process.env['APP_USER_PASSWORD'],
        host: process.env['PGHOST'],
        port: Number(process.env['PGPORT'] ?? 5432),
        database: process.env['PGDATABASE'],
      }),
    }),
  });
  const intents = new ExternalOrderIntentService(database);
  const policy = new BookingHoldPolicyService(database);
  const factory = {
    forTenant: vi.fn(() => Promise.reject(new Error('sin código no se llama al proveedor'))),
  };
  const sweeper = new CarsPendingSweepService(
    database,
    factory as unknown as AgentCarsProviderFactory,
    new AuditService(database),
    undefined,
    new BookingHoldLedger(database),
  );

  const tenants: string[] = [];
  const users: string[] = [];
  let agency: string;
  let seller: string;

  async function tenant(slug: string, type: string, parent: string): Promise<string> {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO tenants (slug, name, country_code, default_currency, tenant_type, parent_tenant_id)
       VALUES ($1::text, $1::text, 'CO', 'COP', $2, $3) RETURNING id`,
      [`cps-${slug}-${sfx}`, type, parent],
    );
    tenants.push(rows[0]!.id);
    return rows[0]!.id;
  }

  async function balance(): Promise<number> {
    const { rows } = await admin.query<{ b: string }>(
      `SELECT balance_minor AS b FROM agency_portfolios WHERE tenant_id = $1 AND currency = 'USD'`,
      [agency],
    );
    return Number(rows[0]!.b);
  }

  /** Una reserva de auto abierta y retenida, como la deja `CarsService.book` antes del proveedor. */
  async function heldIntent(ageHours: number): Promise<string> {
    const intent = await intents.openExternalCreateIntent(agency, seller, {
      provider: 'agent-cars',
      vertical: 'cars',
      idempotencyKey: randomUUID(),
      searchCriteria: { vertical: 'cars', pickUpDate: '2027-01-15' },
      selectedOffer: { pricing: { netMinor: 9_000, currency: 'USD' } },
      passengers: [{ givenName: 'Ana', surname: 'García', paxType: 'DRIVER' }],
      contactInfo: { email: `conductor-${sfx}@example.test` },
      totalAmountMinor: 10_000,
      currency: 'USD',
      providerBookingRef: null,
      providerAccountId: null,
    });
    await policy.holdBookingIntent(agency, intent.id, seller, {
      amountMinor: 10_000,
      currency: 'USD',
    });
    await admin.query(
      `UPDATE orders SET created_at = now() - make_interval(hours => $2) WHERE id = $1`,
      [intent.id, ageHours],
    );
    return intent.id;
  }

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const platform = await platformRootId(admin);
    const consolidator = await tenant('c', 'consolidator', platform);
    agency = await tenant('a', 'agency', consolidator);
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO users (email, name) VALUES ($1, 'Vendedor') RETURNING id`,
      [`cps-vend-${sfx}@test.local`],
    );
    seller = rows[0]!.id;
    users.push(seller);
    await admin.query(
      `INSERT INTO memberships (tenant_id, user_id, role, status) VALUES ($1, $2, 'vendedor', 'active')`,
      [agency, seller],
    );
    await seedWallet(admin, consolidator, { currency: 'USD', creditLimitMinor: 1_000_000_00 });
    await seedWallet(admin, agency, { currency: 'USD', balanceMinor: 100_000 });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await clearWalletHoldsOfTenants(admin, tenants);
    const { rows } = await admin.query<{ id: string }>(
      'SELECT id FROM tenants WHERE id = ANY($1::uuid[]) ORDER BY nlevel(path) DESC',
      [tenants],
    );
    for (const r of rows) await admin.query('DELETE FROM tenants WHERE id = $1', [r.id]);
    await admin.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [users]);
    await database.db.destroy();
    await admin.end();
  });

  it('cierra failed la de más de 24 h, libera la retención una sola vez y deja la reciente', async () => {
    const start = await balance();
    const stuck = await heldIntent(30);
    const fresh = await heldIntent(1);
    expect(await balance()).toBe(start - 20_000);

    const first = emptyReport();
    await sweeper.sweepTenant(agency, Date.now(), first);
    expect(first.abandoned).toBe(1);
    expect(factory.forTenant).not.toHaveBeenCalled();

    const { rows } = await admin.query<{ id: string; status: string; error_message: string }>(
      'SELECT id, status, error_message FROM orders WHERE id = ANY($1::uuid[])',
      [[stuck, fresh]],
    );
    expect(rows.find((r) => r.id === stuck)).toMatchObject({
      status: 'failed',
      error_message: CAR_CREATE_ABANDONED_MARKER,
    });
    expect(rows.find((r) => r.id === fresh)?.status).toBe('pending');
    expect(await balance()).toBe(start - 10_000);
    const events = await admin.query(
      `SELECT 1 FROM domain_events WHERE aggregate_id = $1 AND event_type = 'OrderLifecycleReconciled'`,
      [stuck],
    );
    expect(events.rows).toHaveLength(1);

    const second = emptyReport();
    await sweeper.sweepTenant(agency, Date.now(), second);
    expect(second.abandoned).toBe(0);
    expect(await balance()).toBe(start - 10_000);
  });
});

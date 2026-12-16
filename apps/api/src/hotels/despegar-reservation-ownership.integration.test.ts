import { randomBytes } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformRootId } from '../__fixtures__/platform-root.js';
import { DatabaseService } from '../database/database.service.js';
import type { DB } from '../database/database.types.js';
import { DespegarReservationOwnership } from './despegar-reservation-ownership.js';

/**
 * QA-H-30 contra Postgres (db/migrations/0103): de qué agencia es una reserva de Despegar, como
 * `app_user` y con la RLS de `orders` y `despegar_direct_reservations`.
 */
const hasDb = Boolean(process.env['PGHOST'] && process.env['PGUSER'] && process.env['PGPASSWORD']);
const d = hasDb ? describe : describe.skip;

class ComoAppUser extends DatabaseService {
  override async withTenant<T>(
    tenantId: string,
    fn: (trx: Transaction<DB>) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction().execute(async (trx) => {
      await sql`SET LOCAL ROLE app_user`.execute(trx);
      await sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`.execute(trx);
      return fn(trx);
    });
  }
}

d('propiedad de una reserva de Despegar (QA-H-30)', () => {
  const pool = new pg.Pool();
  const database = new ComoAppUser();
  const ownership = new DespegarReservationOwnership(database);
  const sfx = randomBytes(4).toString('hex');
  let agenciaA: string;
  let agenciaB: string;
  let usuario: string;

  async function crearTenant(slug: string): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO tenants (slug, name, country_code, default_currency, tenant_type, parent_tenant_id)
       VALUES ($1::text, $1::text, 'CO', 'COP', 'agency', $2) RETURNING id`,
      [slug, await platformRootId(pool)],
    );
    return rows[0]!.id;
  }

  beforeAll(async () => {
    database.onModuleInit();
    agenciaA = await crearTenant(`desp-own-a-${sfx}`);
    agenciaB = await crearTenant(`desp-own-b-${sfx}`);
    const u = await pool.query<{ id: string }>(
      `INSERT INTO users (email) VALUES ($1) RETURNING id`,
      [`desp-own-${sfx}@test.local`],
    );
    usuario = u.rows[0]!.id;
    await pool.query(
      `INSERT INTO orders (tenant_id, user_id, provider, search_criteria, selected_offer, passengers,
                           contact_info, total_amount, order_number, status, provider_order_id)
       VALUES ($1, $2, 'despegar-hotels', '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb,
               1000, 1, 'confirmed', $3)`,
      [agenciaA, usuario, `ORD-${sfx}`],
    );
  });

  afterAll(async () => {
    for (const id of [agenciaA, agenciaB]) {
      if (id) await pool.query('DELETE FROM tenants WHERE id = $1', [id]);
    }
    if (usuario) await pool.query('DELETE FROM users WHERE id = $1', [usuario]);
    await database.onModuleDestroy();
    await pool.end();
  });

  it('la reserva de una orden es de su agencia, no de otra', async () => {
    expect(await ownership.isOwned(agenciaA, `ORD-${sfx}`)).toBe(true);
    expect(await ownership.isOwned(agenciaB, `ORD-${sfx}`)).toBe(false);
  });

  it('orderOf: la orden de la agencia, y nada para otra agencia o un Book directo', async () => {
    expect(await ownership.orderOf(agenciaA, `ORD-${sfx}`)).toEqual(expect.any(String));
    expect(await ownership.orderOf(agenciaB, `ORD-${sfx}`)).toBeUndefined();
    expect(await ownership.orderOf(agenciaA, `NADA-${sfx}`)).toBeUndefined();
  });

  it('la del Book directo queda anotada a nombre de quien la hizo', async () => {
    const id = `DIR-${sfx}`;
    expect(await ownership.isOwned(agenciaA, id)).toBe(false);
    await ownership.record(agenciaA, id, usuario);
    expect(await ownership.isOwned(agenciaA, id)).toBe(true);
    expect(await ownership.isOwned(agenciaB, id)).toBe(false);
  });

  it('anotarla otra vez no cambia de dueño, ni desde otra agencia', async () => {
    const id = `DIR2-${sfx}`;
    await ownership.record(agenciaA, id);
    await ownership.record(agenciaA, id);
    await expect(ownership.record(agenciaB, id)).resolves.toBeUndefined();
    const { rows } = await pool.query<{ tenant_id: string }>(
      'SELECT tenant_id FROM despegar_direct_reservations WHERE reservation_id = $1',
      [id],
    );
    expect(rows.map((r) => r.tenant_id)).toEqual([agenciaA]);
  });

  it('una reserva que no es de nadie no es de nadie', async () => {
    expect(await ownership.isOwned(agenciaA, `NADA-${sfx}`)).toBe(false);
  });
});

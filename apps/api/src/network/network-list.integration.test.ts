import { randomBytes } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformRootId } from '../__fixtures__/platform-root.js';
import { DatabaseService } from '../database/database.service.js';
import type { DB } from '../database/database.types.js';
import { NetworkService } from './network.service.js';

/**
 * `listNetwork` contra Postgres: la red que lista un admin es la misma que después le deja
 * administrar `canManageTenant`. Una membership en un nodo suspendido, o bajo uno suspendido, no
 * da red. Corre como `app_user`; el superusuario sólo siembra. Se SALTA sin PGHOST.
 */
const hasDb = Boolean(process.env['PGHOST'] && process.env['PGUSER'] && process.env['PGPASSWORD']);
const d = hasDb ? describe : describe.skip;

/** `DatabaseService` que entra como `app_user`, el rol de la API. */
class ComoAppUser extends DatabaseService {
  override async withRequestContext<T>(
    ctx: { userId?: string; tenantId?: string },
    fn: (trx: Transaction<DB>) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction().execute(async (trx) => {
      await sql`SET LOCAL ROLE app_user`.execute(trx);
      if (ctx.userId) {
        await sql`SELECT set_config('app.current_user_id', ${ctx.userId}, true)`.execute(trx);
      }
      if (ctx.tenantId) {
        await sql`SELECT set_config('app.current_tenant_id', ${ctx.tenantId}, true)`.execute(trx);
      }
      return fn(trx);
    });
  }
}

d('listNetwork: un nodo suspendido no da red', () => {
  const pool = new pg.Pool();
  const database = new ComoAppUser();
  const network = new NetworkService(database);
  const sfx = randomBytes(4).toString('hex');

  let cons: string;
  let agency: string;
  let sub: string;
  let consAdmin: string;
  let agencyAdmin: string;

  async function tenant(label: string, type: string, parent: string): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO tenants (slug, name, country_code, default_currency, tenant_type, parent_tenant_id)
       VALUES ($1::text, $1::text, 'CO', 'COP', $2, $3) RETURNING id`,
      [`netlist-${label}-${sfx}`, type, parent],
    );
    return rows[0]!.id;
  }

  async function user(label: string): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO users (email, name, password_hash) VALUES ($1::text, $1::text, 'x') RETURNING id`,
      [`netlist-${label}-${sfx}@test.local`],
    );
    return rows[0]!.id;
  }

  async function member(tenantId: string, userId: string, role: string): Promise<void> {
    await pool.query(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [
      tenantId,
      userId,
      role,
    ]);
  }

  async function setStatus(tenantId: string, status: 'active' | 'suspended'): Promise<void> {
    await pool.query(`UPDATE tenants SET status = $2 WHERE id = $1`, [tenantId, status]);
  }

  beforeAll(async () => {
    database.onModuleInit();
    const root = await platformRootId(pool);
    cons = await tenant('cons', 'consolidator', root);
    agency = await tenant('agency', 'agency', cons);
    sub = await tenant('sub', 'subagency', agency);
    consAdmin = await user('cons-admin');
    agencyAdmin = await user('agency-admin');
    await member(cons, consAdmin, 'consolidator_admin');
    await member(agency, agencyAdmin, 'tenant_admin');
  });

  afterAll(async () => {
    for (const id of [sub, agency, cons]) {
      if (id) await pool.query('DELETE FROM tenants WHERE id = $1', [id]);
    }
    await pool.query(`DELETE FROM users WHERE email LIKE $1`, [`netlist-%-${sfx}@test.local`]);
    await database.onModuleDestroy();
    await pool.end();
  });

  const ids = async (userId: string) => (await network.listNetwork(userId)).map((t) => t.id);

  it('con todo activo, cada admin ve su subárbol', async () => {
    expect(await ids(agencyAdmin)).toEqual([agency, sub]);
    expect(await ids(consAdmin)).toEqual([cons, agency, sub]);
  });

  it('con el consolidador suspendido, ni su admin ni el de la agencia ven red', async () => {
    await setStatus(cons, 'suspended');
    try {
      expect(await ids(agencyAdmin)).toEqual([]);
      expect(await network.canManageTenant(agencyAdmin, agency)).toBe(false);
      expect(await ids(consAdmin)).toEqual([]);
    } finally {
      await setStatus(cons, 'active');
    }
  });

  it('con su propio nodo suspendido tampoco; el consolidador activo sigue viéndolo', async () => {
    await setStatus(agency, 'suspended');
    try {
      expect(await ids(agencyAdmin)).toEqual([]);
      expect(await ids(consAdmin)).toEqual([cons, agency, sub]);
      expect(await network.canManageTenant(consAdmin, agency)).toBe(true);
    } finally {
      await setStatus(agency, 'active');
    }
  });
});

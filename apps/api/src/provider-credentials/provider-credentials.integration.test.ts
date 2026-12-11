import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { platformRootId } from '../__fixtures__/platform-root.js';

/**
 * Test de integración del modelo CONSOLIDADOR (jerarquía + BYOC con herencia).
 * Requiere una base de datos con las migraciones 0011 y 0012 aplicadas.
 * Se SALTA automáticamente si no hay PGHOST (p. ej. CI sin DB). Para correrlo:
 *   PGHOST=... PGUSER=... PGPASSWORD=... PGDATABASE=... pnpm --filter @sales-travel/api test
 *
 * Conecta como el usuario privilegiado (owner) sólo para sembrar datos y llamar a
 * la función SECURITY DEFINER `resolve_provider_account`. La validación de aislamiento
 * cross-tenant vía RLS (app_user NOBYPASSRLS) se cubre con el mismo mecanismo de
 * policy que el resto de tablas tenant-scoped (ver migración 0012).
 */
const hasDb = Boolean(process.env['PGHOST'] && process.env['PGUSER'] && process.env['PGPASSWORD']);
const d = hasDb ? describe : describe.skip;

d('consolidator hierarchy + BYOC resolution', () => {
  const pool = new pg.Pool();
  const sfx = randomBytes(4).toString('hex');
  const enc = Buffer.from('not-a-real-secret'); // credentials_enc es BYTEA NOT NULL; el contenido no importa aquí
  const PROV = `test-prov-${sfx}`;
  let consolidatorId: string;
  let agencyId: string;
  let subagencyId: string;

  async function createTenant(
    slug: string,
    type: string,
    parentId: string | null,
  ): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO tenants (slug, name, country_code, default_currency, tenant_type, parent_tenant_id)
       VALUES ($1::text, $1::text, 'CO', 'COP', $2, $3) RETURNING id`,
      [slug, type, parentId ?? (await platformRootId(pool))],
    );
    return rows[0]!.id;
  }

  async function addAccount(tenantId: string, inheritable: boolean, label: string): Promise<void> {
    await pool.query(
      `INSERT INTO provider_accounts (tenant_id, provider_code, label, credentials_enc, is_inheritable, status)
       VALUES ($1, $2, $3, $4, $5, 'active')`,
      [tenantId, PROV, label, enc, inheritable],
    );
  }

  async function resolveOwner(tenantId: string): Promise<string | null> {
    const { rows } = await pool.query<{ tenant_id: string | null }>(
      `SELECT tenant_id FROM resolve_provider_account($1::uuid, $2)`,
      [tenantId, PROV],
    );
    return rows[0]?.tenant_id ?? null;
  }

  beforeAll(async () => {
    consolidatorId = await createTenant(`cons-${sfx}`, 'consolidator', null);
    agencyId = await createTenant(`ag-${sfx}`, 'agency', consolidatorId);
    subagencyId = await createTenant(`sub-${sfx}`, 'subagency', agencyId);
  });

  afterAll(async () => {
    // ON DELETE RESTRICT en parent_tenant_id ⇒ borrar de hoja a raíz.
    for (const id of [subagencyId, agencyId, consolidatorId]) {
      if (id) await pool.query('DELETE FROM tenants WHERE id = $1', [id]);
    }
    await pool.end();
  });

  it('builds a 4-level path platform → consolidator → agency → subagency', async () => {
    const { rows } = await pool.query<{ depth: number }>(
      `SELECT nlevel(path) AS depth FROM tenants WHERE id = $1`,
      [subagencyId],
    );
    expect(Number(rows[0]!.depth)).toBe(4);
  });

  it("resolves a tenant's OWN account when present", async () => {
    await addAccount(consolidatorId, true, 'c');
    await addAccount(agencyId, false, 'a'); // own but NOT inheritable by descendants
    expect(await resolveOwner(agencyId)).toBe(agencyId);
    expect(await resolveOwner(consolidatorId)).toBe(consolidatorId);
  });

  it('inherits the nearest INHERITABLE ancestor, skipping a non-inheritable one', async () => {
    // subagency has no own account; agency's is non-inheritable ⇒ falls back to consolidator.
    expect(await resolveOwner(subagencyId)).toBe(consolidatorId);
  });

  it('prefers the OWN account over any inherited one', async () => {
    await addAccount(subagencyId, false, 's');
    expect(await resolveOwner(subagencyId)).toBe(subagencyId);
  });

  it('con dos cuentas activas en el mismo nodo resuelve siempre la `default` (0110)', async () => {
    const prov = `test-prov-tie-${sfx}`;
    // `backup` se crea antes: sin el desempate por label, el orden de inserción podía ganar.
    const labels = ['backup', 'default', 'zz-otra'];
    for (const [i, label] of labels.entries()) {
      await pool.query(
        `INSERT INTO provider_accounts (tenant_id, provider_code, label, credentials_enc, is_inheritable, status, created_at)
         VALUES ($1, $2, $3, $4, TRUE, 'active', now() - make_interval(mins => $5::int))`,
        [consolidatorId, prov, label, enc, labels.length - i],
      );
    }
    for (let i = 0; i < 5; i++) {
      const { rows } = await pool.query<{ label: string }>(
        `SELECT label FROM resolve_provider_account($1::uuid, $2)`,
        [agencyId, prov],
      );
      expect(rows[0]?.label).toBe('default');
    }
    await pool.query(
      `DELETE FROM provider_accounts WHERE provider_code = $1 AND label = 'default'`,
      [prov],
    );
    // Sin `default`, la más antigua.
    const { rows } = await pool.query<{ label: string }>(
      `SELECT label FROM resolve_provider_account($1::uuid, $2)`,
      [agencyId, prov],
    );
    expect(rows[0]?.label).toBe('backup');
    await pool.query(`DELETE FROM provider_accounts WHERE provider_code = $1`, [prov]);
  });

  it('returns no row when nothing is resolvable', async () => {
    const { rows } = await pool.query<{ id: string | null }>(
      `SELECT id FROM resolve_provider_account($1::uuid, $2)`,
      [consolidatorId, `missing-${sfx}`],
    );
    expect(rows[0]?.id ?? null).toBeNull();
  });

  it('nothing hangs below the level-4 subagency', async () => {
    // Nivel 5 → rechazado. Con la matriz D4 (0050) lo corta la regla de tipos antes que el límite
    // de profundidad: una sub-agencia no admite hijos.
    await expect(createTenant(`l5-${sfx}`, 'subagency', subagencyId)).rejects.toMatchObject({
      code: 'STH01',
    });
  });
});

import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { platformRootId } from '../__fixtures__/platform-root.js';

/**
 * Verifica el pricing waterfall multinivel (compute_price_waterfall) contra Postgres real.
 * Requiere migraciones 0011 + 0016. Se SALTA sin PGHOST.
 */
const hasDb = Boolean(process.env['PGHOST'] && process.env['PGUSER'] && process.env['PGPASSWORD']);
const d = hasDb ? describe : describe.skip;

d('pricing waterfall (compute_price_waterfall)', () => {
  const pool = new pg.Pool();
  const sfx = randomBytes(4).toString('hex');
  let cons: string;
  let agency: string;
  let sub: string;

  async function tenant(slug: string, type: string, parent: string | null): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO tenants (slug, name, country_code, default_currency, tenant_type, parent_tenant_id)
       VALUES ($1::text,$1::text,'CO','COP',$2,$3) RETURNING id`,
      [slug, type, parent ?? (await platformRootId(pool))],
    );
    return rows[0]!.id;
  }
  async function rule(
    tenantId: string,
    vertical: string,
    type: string,
    value: number,
  ): Promise<void> {
    await pool.query(
      `INSERT INTO markup_rules (tenant_id, vertical, rule_type, value_minor) VALUES ($1,$2,$3,$4)`,
      [tenantId, vertical, type, value],
    );
  }
  async function waterfall(tenantId: string, vertical: string, net: number) {
    const { rows } = await pool.query<{
      net_minor: string;
      final_minor: string;
      total_markup_minor: string;
      breakdown: unknown;
    }>(`SELECT * FROM compute_price_waterfall($1::uuid, $2, $3::bigint)`, [
      tenantId,
      vertical,
      net,
    ]);
    const r = rows[0]!;
    return {
      net: Number(r.net_minor),
      final: Number(r.final_minor),
      markup: Number(r.total_markup_minor),
      steps: (r.breakdown as unknown[]) ?? [],
    };
  }

  beforeAll(async () => {
    cons = await tenant(`pc-${sfx}`, 'consolidator', null);
    agency = await tenant(`pa-${sfx}`, 'agency', cons);
    sub = await tenant(`ps-${sfx}`, 'subagency', agency);
    await rule(cons, 'flights', 'percentage', 1000); // 10%
    await rule(agency, 'flights', 'percentage', 500); // 5%
    await rule(sub, 'flights', 'fixed', 2000); // +2000 minor
  });

  afterAll(async () => {
    for (const id of [sub, agency, cons]) {
      if (id) await pool.query('DELETE FROM tenants WHERE id = $1', [id]); // markup_rules cascade
    }
    await pool.end();
  });

  it('cascades ancestor→descendant: 100000 → +10% → +5% → +2000 = 117500', async () => {
    const w = await waterfall(sub, 'flights', 100000);
    expect(w.net).toBe(100000);
    expect(w.final).toBe(117500); // 100000 → 110000 → 115500 → 117500
    expect(w.markup).toBe(17500);
    expect(w.steps).toHaveLength(3);
  });

  it('applies only ancestors for an intermediate node (agency: just consolidator override)', async () => {
    const w = await waterfall(agency, 'flights', 100000);
    expect(w.final).toBe(115500); // 100000 → +10% (cons) → +5% (agency) = 115500; sub fixed NO aplica
    expect(w.steps).toHaveLength(2);
  });

  it('returns net unchanged when no rules match the vertical', async () => {
    const w = await waterfall(sub, 'hotels', 50000);
    expect(w.final).toBe(50000);
    expect(w.markup).toBe(0);
    expect(w.steps).toHaveLength(0);
  });
});

/**
 * Dueño y moneda de las reglas (0111): el override del consolidador CO (COP) guardado en su agencia
 * PE (PEN) se atribuye al consolidador, y su monto fijo sólo entra a tarifas en COP.
 */
d('markup_rules: dueño y moneda (0111)', () => {
  const pool = new pg.Pool();
  const sfx = randomBytes(4).toString('hex');
  let cons = '';
  let agency = '';
  let consLevel = 0;
  let agencyLevel = 0;

  async function tenant(
    slug: string,
    type: string,
    country: string,
    currency: string,
    parent: string | null,
  ): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO tenants (slug, name, country_code, default_currency, tenant_type, parent_tenant_id)
       VALUES ($1::text,$1::text,$2,$3,$4,$5) RETURNING id`,
      [slug, country, currency, type, parent ?? (await platformRootId(pool))],
    );
    return rows[0]!.id;
  }
  async function level(id: string): Promise<number> {
    const { rows } = await pool.query<{ l: number }>(
      'SELECT nlevel(path) AS l FROM tenants WHERE id = $1',
      [id],
    );
    return Number(rows[0]!.l);
  }
  async function waterfall(net: number, currency?: string) {
    const { rows } = await pool.query<{ final_minor: string; breakdown: unknown }>(
      currency === undefined
        ? `SELECT * FROM compute_price_waterfall($1::uuid, 'flights', $2::bigint)`
        : `SELECT * FROM compute_price_waterfall($1::uuid, 'flights', $2::bigint, $3::text)`,
      currency === undefined ? [agency, net] : [agency, net, currency],
    );
    return {
      final: Number(rows[0]!.final_minor),
      steps: rows[0]!.breakdown as { tenantId: string; level: number; addedMinor: number }[],
    };
  }

  beforeAll(async () => {
    cons = await tenant(`oc-${sfx}`, 'consolidator', 'CO', 'COP', null);
    agency = await tenant(`oa-${sfx}`, 'agency', 'PE', 'PEN', cons);
    consLevel = await level(cons);
    agencyLevel = await level(agency);
    // El override del consolidador, guardado en la agencia: sin moneda explícita toma la del dueño.
    await pool.query(
      `INSERT INTO markup_rules (tenant_id, owner_tenant_id, vertical, rule_type, value_minor)
       VALUES ($1, $2, 'flights', 'fixed', 2000000)`,
      [agency, cons],
    );
    // La regla propia de la agencia: sin dueño explícito, la agencia. El porcentaje no guarda moneda.
    await pool.query(
      `INSERT INTO markup_rules (tenant_id, vertical, rule_type, value_minor, currency)
       VALUES ($1, 'flights', 'percentage', 500, 'PEN')`,
      [agency],
    );
  });

  afterAll(async () => {
    for (const id of [agency, cons]) {
      if (id) await pool.query('DELETE FROM tenants WHERE id = $1', [id]);
    }
    await pool.end();
  });

  it('el trigger completa dueño y moneda', async () => {
    const { rows } = await pool.query<{
      owner_tenant_id: string;
      rule_type: string;
      currency: string | null;
    }>(
      `SELECT owner_tenant_id, rule_type, currency FROM markup_rules WHERE tenant_id = $1
       ORDER BY rule_type`,
      [agency],
    );
    expect(rows).toEqual([
      { owner_tenant_id: cons, rule_type: 'fixed', currency: 'COP' },
      { owner_tenant_id: agency, rule_type: 'percentage', currency: null },
    ]);
  });

  it('un dueño que no es ancestro del nodo se rechaza', async () => {
    await expect(
      pool.query(
        `INSERT INTO markup_rules (tenant_id, owner_tenant_id, vertical, rule_type, value_minor)
         VALUES ($1, $2, 'flights', 'percentage', 100)`,
        [cons, agency],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('applicable_markup_rules atribuye el override al consolidador y da la moneda del fijo', async () => {
    const { rows } = await pool.query<{
      tenant_id: string;
      lvl: number;
      rule_type: string;
      currency: string | null;
    }>(
      `SELECT tenant_id, lvl, rule_type, currency FROM applicable_markup_rules($1::uuid, 'flights')`,
      [agency],
    );
    expect(rows).toEqual([
      { tenant_id: cons, lvl: consLevel, rule_type: 'fixed', currency: 'COP' },
      { tenant_id: agency, lvl: agencyLevel, rule_type: 'percentage', currency: null },
    ]);
  });

  it('en la moneda de la agencia (PEN) el fijo en COP no entra', async () => {
    const w = await waterfall(100000);
    expect(w.final).toBe(105000);
    expect(w.steps.map((s) => s.tenantId)).toEqual([agency]);
    expect((await waterfall(100000, 'PEN')).final).toBe(105000);
  });

  it('en COP entra, primero y a nombre del consolidador', async () => {
    const w = await waterfall(100000, 'cop');
    expect(w.final).toBe(2205000); // (100000 + 2000000) × 1,05
    expect(w.steps[0]).toMatchObject({ tenantId: cons, level: consLevel, addedMinor: 2000000 });
  });

  it('el costo de la agencia en la retención incluye el override sólo en su moneda', async () => {
    const { rows } = await pool.query<{ cop: string; pen: string }>(
      `SELECT wallet_hold_level_cost($1, 'flights', 100000, $2, 'COP')::bigint::text AS cop,
              wallet_hold_level_cost($1, 'flights', 100000, $2, 'PEN')::bigint::text AS pen`,
      [agency, agencyLevel],
    );
    expect(rows[0]).toEqual({ cop: '2100000', pen: '100000' });
  });
});

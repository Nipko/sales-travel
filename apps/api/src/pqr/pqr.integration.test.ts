import { randomBytes } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { platformRootId } from '../__fixtures__/platform-root.js';
import { AuditService } from '../audit/audit.service.js';
import { DatabaseService } from '../database/database.service.js';
import type { DB } from '../database/database.types.js';
import type { MailerService, MailMessage } from '../mail/mailer.service.js';
import { SuperadminRequiredError } from '../network/superadmin.errors.js';
import { addBusinessDays, colombianDate } from './business-days.js';
import { PqrAlreadyStartedError, PqrNotFoundError, PqrTooManyError } from './pqr.errors.js';
import { FilePqrSchema } from './pqr.schemas.js';
import { PqrService } from './pqr.service.js';

/**
 * Las PQR contra Postgres de verdad (0115): radicar sin sesión, seguirla con radicado y correo,
 * responderla como superadmin, y que nadie más lea ni reescriba nada. Como `app_user`, porque como
 * superusuario la RLS no aplicaría. Se SALTA sin PGHOST.
 */
const hasDb = Boolean(process.env['PGHOST'] && process.env['PGUSER'] && process.env['PGPASSWORD']);
const d = hasDb ? describe : describe.skip;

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
      return fn(trx);
    });
  }
}

d('PQR (0115) contra Postgres', () => {
  const pool = new pg.Pool();
  const database = new ComoAppUser();
  const sent: MailMessage[] = [];
  let mailWorks = true;
  const mailer = {
    sendToTenant: vi.fn((_: string | null, msg: MailMessage) => {
      sent.push(msg);
      return Promise.resolve(mailWorks);
    }),
  } as unknown as MailerService;
  const service = new PqrService(database, new AuditService(database), mailer);
  const sfx = randomBytes(4).toString('hex');
  const users: string[] = [];
  let superadmin = '';
  let agencyAdmin = '';
  let agency = '';

  const email = (who: string) => `pqr-${who}-${sfx}@test.local`;
  const dto = (who: string, over: Record<string, unknown> = {}) =>
    FilePqrSchema.parse({
      kind: 'claim',
      name: 'Ana Pérez',
      email: email(who),
      description: 'El hotel no tenía mi reserva al llegar.',
      consentVersion: '1.0',
      ...over,
    });
  const idOf = async (radicado: string): Promise<string> => {
    const { rows } = await pool.query<{ id: string }>(
      'SELECT id FROM pqr_requests WHERE radicado = $1',
      [radicado],
    );
    return rows[0]!.id;
  };

  async function user(label: string, tenantId: string, role: string): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO users (email, name, status) VALUES ($1, $2, 'active') RETURNING id`,
      [email(`user-${label}`), label],
    );
    users.push(rows[0]!.id);
    await pool.query(
      `INSERT INTO memberships (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'active')`,
      [tenantId, rows[0]!.id, role],
    );
    return rows[0]!.id;
  }

  beforeAll(async () => {
    database.onModuleInit();
    const platform = await platformRootId(pool);
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO tenants (slug, name, country_code, default_currency, tenant_type, parent_tenant_id)
       VALUES ($1::text, $1::text, 'CO', 'COP', 'agency', $2) RETURNING id`,
      [`pqr-${sfx}`, platform],
    );
    agency = rows[0]!.id;
    superadmin = await user('superadmin', platform, 'superadmin');
    agencyAdmin = await user('admin', agency, 'agency_admin');
  });

  afterAll(async () => {
    const mine = `SELECT id FROM pqr_requests WHERE person_email LIKE '%-${sfx}@test.local'`;
    await pool.query(`DELETE FROM domain_events WHERE aggregate_type = 'pqr'
                        AND aggregate_id IN (SELECT id::text FROM (${mine}) m)`);
    await pool.query(`DELETE FROM pqr_events WHERE pqr_id IN (${mine})`);
    await pool.query(`DELETE FROM pqr_requests WHERE person_email LIKE '%-${sfx}@test.local'`);
    await pool.query('DELETE FROM memberships WHERE user_id = ANY($1::uuid[])', [users]);
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [users]);
    await pool.query('DELETE FROM tenants WHERE id = $1', [agency]);
    await database.onModuleDestroy();
    await pool.end();
  });

  it('radica sin sesión: radicado, fecha, plazo y rastro sin datos personales', async () => {
    const filed = await service.file(dto('ana'));
    expect(filed.radicado).toMatch(/^PQR-\d{4}-/);
    expect(filed.emailed).toBe(true);
    expect(filed.dueOn).toBe(addBusinessDays(colombianDate(new Date(filed.receivedAt)), 15));
    expect(sent.at(-1)?.to).toBe(email('ana'));
    // La constancia no repite lo que escribió un desconocido.
    expect(sent.at(-1)?.text).not.toMatch(/Ana|reserva al llegar/);

    const { rows } = await pool.query<{ payload: unknown }>(
      `SELECT payload FROM domain_events WHERE event_type = 'platform.pqr.filed' AND aggregate_id = $1`,
      [await idOf(filed.radicado)],
    );
    expect(rows).toEqual([
      { payload: { radicado: filed.radicado, kind: 'claim', dueOn: filed.dueOn } },
    ]);
  });

  it('se sigue con el radicado y el correo juntos; con uno solo, no', async () => {
    const { radicado } = await service.file(dto('sigue'));
    await expect(
      service.status({ radicado: radicado.toLowerCase(), email: email('sigue') }),
    ).resolves.toMatchObject({ radicado, status: 'received', answers: [] });
    await expect(service.status({ radicado, email: email('otra') })).rejects.toThrow(
      PqrNotFoundError,
    );
    await expect(
      service.status({ radicado: 'PQR-2026-22222222', email: email('sigue') }),
    ).rejects.toThrow(PqrNotFoundError);
  });

  it('en trámite, respondida, y la persona lee la respuesta', async () => {
    const { radicado } = await service.file(dto('resp'));
    const id = await idOf(radicado);
    expect((await service.start(superadmin, id)).status).toBe('in_progress');
    await expect(service.start(superadmin, id)).rejects.toThrow(PqrAlreadyStartedError);

    const { pqr, emailed } = await service.answer(superadmin, id, {
      body: 'Te devolvemos el valor completo de la noche.',
    });
    expect(emailed).toBe(true);
    expect(pqr.status).toBe('answered');
    expect(pqr.events.map((e) => e.kind)).toEqual([
      'received',
      'in_progress',
      'answer',
      'email_sent',
    ]);
    expect(sent.at(-1)).toMatchObject({ to: email('resp') });

    const seen = await service.status({ radicado, email: email('resp') });
    expect(seen.status).toBe('answered');
    expect(seen.answers.map((a) => a.body)).toEqual([
      'Te devolvemos el valor completo de la noche.',
    ]);
  });

  it('si el correo no sale, la respuesta queda igual y la historia lo dice; otra no corre la fecha', async () => {
    const { radicado } = await service.file(dto('sincorreo'));
    const id = await idOf(radicado);
    mailWorks = false;
    const first = await service.answer(superadmin, id, { body: 'Primera respuesta a tu caso.' });
    mailWorks = true;
    expect(first.emailed).toBe(false);
    expect(first.pqr.events.at(-1)?.kind).toBe('email_failed');
    const second = await service.answer(superadmin, id, { body: 'Segunda respuesta a tu caso.' });
    expect(second.pqr.answeredAt).toBe(first.pqr.answeredAt);
  });

  it('la bandeja: abiertas por vencimiento, búsqueda por radicado y conteo de vencidas', async () => {
    const before = await service.counts(superadmin);
    const tarde = await service.file(dto('tarde'));
    const pronto = await service.file(dto('pronto', { kind: 'data_query' }));
    await pool.query(`UPDATE pqr_requests SET due_on = '2020-01-02' WHERE radicado = $1`, [
      tarde.radicado,
    ]);
    const { items } = await service.list(superadmin, { view: 'open' });
    const order = items.map((i) => i.radicado);
    expect(order).toContain(tarde.radicado);
    expect(order.indexOf(tarde.radicado)).toBeLessThan(
      order.includes(pronto.radicado) ? order.indexOf(pronto.radicado) : Infinity,
    );
    await expect(
      service.list(superadmin, { view: 'open', radicado: pronto.radicado }),
    ).resolves.toMatchObject({ total: 1, items: [{ dueOn: pronto.dueOn }] });
    const after = await service.counts(superadmin);
    expect(after.open).toBeGreaterThanOrEqual(before.open + 2);
    expect(after.overdue).toBeGreaterThanOrEqual(before.overdue + 1);
  });

  it('el administrador de una agencia no lee ni responde nada', async () => {
    const { radicado } = await service.file(dto('ajena'));
    const id = await idOf(radicado);
    await expect(service.list(agencyAdmin, { view: 'open' })).rejects.toThrow(
      SuperadminRequiredError,
    );
    await expect(service.detail(agencyAdmin, id)).rejects.toThrow(SuperadminRequiredError);
    await expect(service.counts(agencyAdmin)).rejects.toThrow(SuperadminRequiredError);
    // Y sin la comprobación de la app, la RLS tampoco le muestra filas.
    for (const table of ['pqr_requests', 'pqr_events']) {
      const { rows } = await database.withRequestContext({ userId: agencyAdmin }, (trx) =>
        sql`SELECT 1 FROM ${sql.table(table)}`.execute(trx),
      );
      expect(rows).toEqual([]);
    }
  });

  it('lo radicado no se reescribe, ni siquiera el superadmin; tampoco se borra', async () => {
    const { radicado } = await service.file(dto('fija'));
    const intentos = [
      sql`UPDATE pqr_requests SET description = 'Otra cosa distinta' WHERE radicado = ${radicado}`,
      sql`UPDATE pqr_requests SET due_on = due_on + 30 WHERE radicado = ${radicado}`,
      sql`DELETE FROM pqr_requests WHERE radicado = ${radicado}`,
      sql`UPDATE pqr_events SET created_at = now()`,
      sql`DELETE FROM pqr_events`,
    ];
    for (const intento of intentos) {
      await expect(
        database.withRequestContext({ userId: superadmin }, (trx) => intento.execute(trx)),
      ).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('el mismo correo no radica más de 10 en un día, aunque lleguen a la vez', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => service.file(dto('muchas'))),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(10);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(PqrTooManyError);
    }
  });
});

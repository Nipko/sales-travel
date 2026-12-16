import { randomBytes, randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '../audit/audit.service.js';
import { DatabaseService } from '../database/database.service.js';
import type { DB } from '../database/database.types.js';
import { platformRootId } from '../__fixtures__/platform-root.js';
import {
  CREATE_ABANDONED_MARKER,
  LIFECYCLE_RECHECK_MS,
  PENDING_ABANDON_AFTER_MS,
} from './flight-order-lifecycle.plan.js';
import { FlightOrderLifecycleStore } from './flight-order-lifecycle.store.js';

/**
 * La conciliación de reservas de vuelo vencidas o atascadas (CAMP-08, 0105) contra Postgres real.
 *
 * Lo que sólo significa algo con la base: qué órdenes elige cada consulta bajo la RLS del tenant
 * (confirmadas vencidas sin tiquete ni operación en curso; pendientes sin cancelación detrás), el
 * candado de la relectura (`lifecycle_checked_at`) con su CAS, y que las transiciones sean CAS que
 * una persona o una segunda corrida no pisan. Todo lo que la API ejecuta corre como `app_user`
 * (NOBYPASSRLS); el superusuario sólo siembra y mira. Requiere las migraciones hasta la 0105. Se
 * SALTA sin PGHOST.
 */
const hasDb = Boolean(process.env['PGHOST'] && process.env['PGUSER'] && process.env['PGPASSWORD']);
const d = hasDb ? describe : describe.skip;

/** `DatabaseService` que entra como `app_user`, el rol de la API. */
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

const HORA = 60 * 60_000;
const DIA = 24 * HORA;
const PROVEEDORES = ['sabre'];

d('conciliación de reservas vencidas o atascadas (0105) contra Postgres', () => {
  const pool = new pg.Pool();
  const database = new ComoAppUser();
  const store = new FlightOrderLifecycleStore(database);
  const audit = new AuditService(database);
  const sfx = randomBytes(4).toString('hex');
  // El reloj de los casos: las consultas reciben `now`, la base guarda instantes absolutos.
  const AHORA = Date.now();
  const ahora = new Date(AHORA);
  const fecha = (ms: number) => new Date(ms).toISOString().slice(0, 10);

  let agenciaA: string;
  let agenciaB: string;
  let vendedor: string;
  let numero = 0;

  async function crearTenant(slug: string): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO tenants (slug, name, country_code, default_currency, tenant_type, parent_tenant_id)
       VALUES ($1::text, $1::text, 'CO', 'COP', 'agency', $2) RETURNING id`,
      [slug, await platformRootId(pool)],
    );
    return rows[0]!.id;
  }

  /** Ejecuta `text` como `app_user` con el tenant fijado. */
  async function comoApp(tenantId: string, text: string, values: unknown[] = []) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE app_user');
      await c.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
      const r = await c.query(text, values);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }

  /** Una orden de vuelo, insertada como `app_user`. */
  async function orden(
    tenantId: string,
    opts: {
      status: string;
      locator?: string | null;
      salida: number;
      creada?: number;
      provider?: string;
      requestKey?: string;
    },
  ): Promise<string> {
    numero += 1;
    const locator =
      opts.locator === undefined ? `L${sfx}${numero}`.toUpperCase().slice(0, 12) : opts.locator;
    const salida = new Date(opts.salida).toISOString();
    const { rows } = await comoApp(
      tenantId,
      `INSERT INTO orders (tenant_id, user_id, provider, provider_order_id, search_criteria,
                           selected_offer, passengers, contact_info, total_amount, order_number,
                           status, provider_raw, created_at, create_request_key)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, '[]'::jsonb, '{}'::jsonb, 1000, $7, $8,
               $9::jsonb, $10, $11)
       RETURNING id`,
      [
        tenantId,
        vendedor,
        opts.provider ?? 'sabre',
        locator,
        JSON.stringify({ origin: 'BOG', destination: 'MIA', departureDate: salida.slice(0, 10) }),
        JSON.stringify({ itineraries: [{ segments: [{ departureAt: salida }] }] }),
        numero,
        opts.status,
        locator === null ? null : '{}',
        new Date(opts.creada ?? AHORA - 40 * DIA),
        opts.requestKey ?? null,
      ],
    );
    return (rows[0] as { id: string }).id;
  }

  async function operacion(tenantId: string, orderId: string, type: string, status: string) {
    await comoApp(
      tenantId,
      `INSERT INTO order_operations (tenant_id, order_id, type, status) VALUES ($1, $2, $3, $4)`,
      [tenantId, orderId, type, status],
    );
  }

  async function estado(orderId: string) {
    const { rows } = await pool.query<{
      status: string;
      error_message: string | null;
      create_request_key: string | null;
      provider_raw: unknown;
    }>(`SELECT status, error_message, create_request_key, provider_raw FROM orders WHERE id = $1`, [
      orderId,
    ]);
    return rows[0];
  }

  async function eventos(orderId: string) {
    const { rows } = await pool.query<{ event_type: string; payload: Record<string, unknown> }>(
      `SELECT event_type, payload FROM domain_events WHERE aggregate_id = $1 ORDER BY occurred_at`,
      [orderId],
    );
    return rows;
  }

  const emitir = (tenantId: string, orderId: string, current: string) => (trx: Transaction<DB>) =>
    audit.emitWithin(trx, {
      eventType: 'OrderLifecycleReconciled',
      tenantId,
      actorUserId: null,
      aggregateType: 'order',
      aggregateId: orderId,
      payload: { source: 'lifecycle-sweep', current },
    });

  beforeAll(async () => {
    database.onModuleInit();
    agenciaA = await crearTenant(`fl-a-${sfx}`);
    agenciaB = await crearTenant(`fl-b-${sfx}`);
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO users (email, status) VALUES ($1, 'active') RETURNING id`,
      [`vendedor-fl-${sfx}@test.local`],
    );
    vendedor = rows[0]!.id;
  });

  afterAll(async () => {
    for (const id of [agenciaA, agenciaB].filter(Boolean)) {
      await pool.query('DELETE FROM tenants WHERE id = $1', [id]);
    }
    if (vendedor) await pool.query('DELETE FROM users WHERE id = $1', [vendedor]);
    await database.onModuleDestroy();
    await pool.end();
  });

  it('listConfirmed elige las vencidas sin tiquete ni operación en curso, sólo del tenant', async () => {
    const salida = await orden(agenciaA, { status: 'confirmed', salida: AHORA - 5 * DIA });
    const futura = await orden(agenciaA, { status: 'confirmed', salida: AHORA + 10 * DIA });
    const plazoVencido = await orden(agenciaA, { status: 'confirmed', salida: AHORA + 10 * DIA });
    await comoApp(
      agenciaA,
      `INSERT INTO flight_order_tracking (order_id, tenant_id, ticketing_deadline_date,
                                          ticketing_deadline_zone, ticketing_deadline_at)
       VALUES ($1, $2, $3, 'UTC', $4)`,
      [plazoVencido, agenciaA, fecha(AHORA - 3 * HORA), new Date(AHORA - 3 * HORA)],
    );
    const conTiquete = await orden(agenciaA, { status: 'confirmed', salida: AHORA - 5 * DIA });
    await comoApp(
      agenciaA,
      `INSERT INTO order_flight_documents (tenant_id, order_id, number, kind, status)
       VALUES ($1, $2, '0451234567890', 'TICKET', 'ISSUED')`,
      [agenciaA, conTiquete],
    );
    const cancelando = await orden(agenciaA, { status: 'confirmed', salida: AHORA - 5 * DIA });
    await operacion(agenciaA, cancelando, 'cancel', 'pending');
    const emitida = await orden(agenciaA, { status: 'ticketed', salida: AHORA - 5 * DIA });
    const otroProveedor = await orden(agenciaA, {
      status: 'confirmed',
      salida: AHORA - 5 * DIA,
      provider: `hotel-${sfx}`,
    });
    const vieja = await orden(agenciaA, { status: 'confirmed', salida: AHORA - 60 * DIA });
    const deOtro = await orden(agenciaB, { status: 'confirmed', salida: AHORA - 5 * DIA });

    const ids = (await store.listConfirmed(agenciaA, PROVEEDORES, ahora, 100)).map(
      (c) => c.orderId,
    );
    expect(ids).toContain(salida);
    expect(ids).toContain(plazoVencido);
    for (const fuera of [futura, conTiquete, cancelando, emitida, otroProveedor, vieja, deOtro]) {
      expect(ids).not.toContain(fuera);
    }
    const elegida = (await store.listConfirmed(agenciaA, PROVEEDORES, ahora, 100)).find(
      (c) => c.orderId === plazoVencido,
    );
    expect(elegida?.deadlineAt).toEqual(new Date(AHORA - 3 * HORA));
  });

  it('el candado de la relectura es un CAS: una vez por intervalo, aunque no exista el seguimiento', async () => {
    const o = await orden(agenciaA, { status: 'confirmed', salida: AHORA - 3 * DIA });
    expect(await store.claim(agenciaA, o, ahora)).toBe(true);
    expect(await store.claim(agenciaA, o, new Date(AHORA + HORA))).toBe(false);
    // Tomada, ya no sale en la lista hasta el próximo intervalo.
    const ids = (await store.listConfirmed(agenciaA, PROVEEDORES, ahora, 100)).map(
      (c) => c.orderId,
    );
    expect(ids).not.toContain(o);
    expect(await store.claim(agenciaA, o, new Date(AHORA + LIFECYCLE_RECHECK_MS))).toBe(true);
  });

  it('markCancelled es un CAS: una sola vez, con su evento, y no pisa una operación en curso', async () => {
    const o = await orden(agenciaA, { status: 'confirmed', salida: AHORA - 3 * DIA });
    expect(
      await store.markCancelled(agenciaA, o, 'confirmed', emitir(agenciaA, o, 'cancelled')),
    ).toBe(true);
    expect(
      await store.markCancelled(agenciaA, o, 'confirmed', emitir(agenciaA, o, 'cancelled')),
    ).toBe(false);
    expect((await estado(o))?.status).toBe('cancelled');
    expect((await eventos(o)).map((e) => e.event_type)).toEqual(['OrderLifecycleReconciled']);

    const ocupada = await orden(agenciaA, { status: 'confirmed', salida: AHORA - 3 * DIA });
    await operacion(agenciaA, ocupada, 'issue', 'pending');
    expect(
      await store.markCancelled(agenciaA, ocupada, 'confirmed', emitir(agenciaA, ocupada, 'x')),
    ).toBe(false);
    expect((await estado(ocupada))?.status).toBe('confirmed');
    expect(await eventos(ocupada)).toEqual([]);

    const deOtro = await orden(agenciaB, { status: 'confirmed', salida: AHORA - 3 * DIA });
    expect(
      await store.markCancelled(agenciaA, deOtro, 'confirmed', emitir(agenciaA, deOtro, 'x')),
    ).toBe(false);
  });

  it('una pendiente con una cancelación detrás no es una creación atascada', async () => {
    const atascada = await orden(agenciaA, {
      status: 'pending',
      locator: null,
      salida: AHORA + 20 * DIA,
      creada: AHORA - PENDING_ABANDON_AFTER_MS - HORA,
    });
    const conLocalizador = await orden(agenciaA, {
      status: 'pending',
      salida: AHORA + 20 * DIA,
      creada: AHORA - 2 * HORA,
    });
    const cancelacionSinVerificar = await orden(agenciaA, {
      status: 'pending',
      salida: AHORA + 20 * DIA,
      creada: AHORA - 2 * HORA,
    });
    await operacion(agenciaA, cancelacionSinVerificar, 'cancel', 'failed');
    const reciente = await orden(agenciaA, {
      status: 'pending',
      locator: null,
      salida: AHORA + 20 * DIA,
      creada: AHORA - 10 * 60_000,
    });
    const enDuda = await orden(agenciaA, {
      status: 'pending',
      locator: null,
      salida: AHORA + 20 * DIA,
      creada: AHORA - 5 * HORA,
    });

    const ids = (await store.listPending(agenciaA, PROVEEDORES, ahora, 100)).map((c) => c.orderId);
    expect(ids).toContain(atascada);
    expect(ids).toContain(conLocalizador);
    for (const fuera of [cancelacionSinVerificar, reciente, enDuda]) {
      expect(ids).not.toContain(fuera);
    }
  });

  it('markAbandoned cierra failed con el marcador, conserva la clave y no se repite', async () => {
    const clave = `c:${randomUUID()}`;
    const o = await orden(agenciaA, {
      status: 'pending',
      locator: null,
      salida: AHORA + 20 * DIA,
      creada: AHORA - 36 * DIA,
      requestKey: clave,
    });
    const corte = new Date(AHORA - PENDING_ABANDON_AFTER_MS);

    expect(await store.markAbandoned(agenciaA, o, corte, emitir(agenciaA, o, 'failed'))).toBe(true);
    expect(await store.markAbandoned(agenciaA, o, corte, emitir(agenciaA, o, 'failed'))).toBe(
      false,
    );

    expect(await estado(o)).toEqual({
      status: 'failed',
      error_message: CREATE_ABANDONED_MARKER,
      create_request_key: clave,
      provider_raw: { phase: 'create', outcome: 'UNRESOLVED', closedBy: 'lifecycle-sweep' },
    });
    expect((await eventos(o)).map((e) => e.event_type)).toEqual(['OrderLifecycleReconciled']);

    // Una más nueva que el corte, o con localizador, no se toca.
    const nueva = await orden(agenciaA, {
      status: 'pending',
      locator: null,
      salida: AHORA + 20 * DIA,
      creada: AHORA - HORA,
    });
    expect(await store.markAbandoned(agenciaA, nueva, corte, emitir(agenciaA, nueva, 'x'))).toBe(
      false,
    );
    const conLocalizador = await orden(agenciaA, {
      status: 'pending',
      salida: AHORA + 20 * DIA,
      creada: AHORA - 36 * DIA,
    });
    expect(
      await store.markAbandoned(
        agenciaA,
        conLocalizador,
        corte,
        emitir(agenciaA, conLocalizador, 'x'),
      ),
    ).toBe(false);
  });
});

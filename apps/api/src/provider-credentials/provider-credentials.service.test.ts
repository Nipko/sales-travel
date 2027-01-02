import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type QueryResult,
} from 'kysely';
import type { DatabaseService } from '../database/database.service.js';
import type { DB } from '../database/database.types.js';
import { encryptCredentials } from './credentials-cipher.js';
import {
  KeptCredentialsRetargetError,
  ProviderAccountInUseError,
  ProviderCredentialsService,
} from './provider-credentials.service.js';
import { secretTargetChanges } from './provider-specs.js';

/**
 * `listSafe` por su puerta pública, con la base sustituida por las filas que devolvería.
 *
 * La avería de MEDIA 2 vive en el mapeo fila → respuesta, no en el SQL: `config` salía verbatim.
 * Sustituir `withTenant` deja ese mapeo intacto y ejercitado — incluido el descifrado real del
 * blob, que es lo que permite contestar si la cuenta está completa.
 */
const EPR = 'EPR-DE-LA-OFICINA';
const PASSWORD = 'p4ssw0rd-de-la-oficina';

interface FilaCuenta {
  provider_code: string;
  config: Record<string, unknown>;
  credentials: Record<string, unknown> | 'ilegible';
  status?: string;
}

function servicioCon(filas: readonly FilaCuenta[]): ProviderCredentialsService {
  const rows = filas.map((f, i) => ({
    id: `acc-${i}`,
    provider_code: f.provider_code,
    label: 'default',
    config: f.config,
    credentials_enc:
      f.credentials === 'ilegible'
        ? Buffer.alloc(40)
        : encryptCredentials(JSON.stringify(f.credentials)),
    is_inheritable: true,
    status: f.status ?? 'active',
    created_at: new Date('2026-01-01T00:00:00Z'),
    updated_at: new Date('2026-01-01T00:00:00Z'),
  }));

  const db = { withTenant: () => Promise.resolve(rows) } as unknown as DatabaseService;
  return new ProviderCredentialsService(db);
}

describe('listSafe — `config` no sale verbatim', () => {
  beforeAll(() => {
    process.env['PROVIDER_CREDENTIALS_KEY'] ??= randomBytes(32).toString('base64');
  });

  it('un `epr` o una contraseña metidos en `config` por API NO viajan al navegador', async () => {
    // Por el formulario no puede pasar; por API sí, y por API es como se carga Sabre hoy.
    const service = servicioCon([
      {
        provider_code: 'sabre',
        config: { environment: 'cert', epr: EPR, password: PASSWORD },
        credentials: { epr: EPR, password: PASSWORD, homePcc: 'AB1C' },
      },
    ]);

    const [cuenta] = await service.listSafe('t1');
    const serializado = JSON.stringify(cuenta);
    expect(serializado).not.toContain(EPR);
    expect(serializado).not.toContain(PASSWORD);
  });

  it('lo que se oculta se DICE por nombre: la pantalla no cree que la config está limpia', async () => {
    const service = servicioCon([
      {
        provider_code: 'sabre',
        config: { environment: 'cert', epr: EPR, password: PASSWORD },
        credentials: { epr: EPR, password: PASSWORD, homePcc: 'AB1C' },
      },
    ]);

    const [cuenta] = await service.listSafe('t1');
    expect(cuenta?.redactedConfigKeys).toEqual(['epr', 'password']);
    expect(cuenta?.configVerified).toBe(true);
  });

  it('las claves declaradas siguen saliendo, y con su tipo original', async () => {
    const service = servicioCon([
      {
        provider_code: 'sabre',
        config: { environment: 'cert', mock: true, agencyIata: '12345678' },
        credentials: { epr: EPR, password: PASSWORD, homePcc: 'AB1C' },
      },
    ]);

    const [cuenta] = await service.listSafe('t1');
    expect(cuenta?.config).toEqual({ environment: 'cert', agencyIata: '12345678' });
    // `mock` dejó de estar en la lista blanca de Sabre con el modo simulado: se nombra como clave
    // no mostrada en vez de devolverse como si todavía significara algo.
    expect(cuenta?.redactedConfigKeys).toEqual(['mock']);
  });

  it('la lista blanca devuelve las opciones de shop Sabre y no las marca como pérdidas', async () => {
    const service = servicioCon([
      {
        provider_code: 'sabre',
        config: {
          brandedFares: 'single',
          brandLadderRounds: '2',
          upsellLimit: '3',
          multipleFares: 'off',
          ndcContent: 'false',
        },
        credentials: { epr: EPR, password: PASSWORD, homePcc: 'AB1C' },
      },
    ]);

    const [cuenta] = await service.listSafe('t1');
    expect(cuenta?.config).toEqual({
      brandedFares: 'single',
      brandLadderRounds: '2',
      upsellLimit: '3',
      multipleFares: 'off',
      // Sin estar en la lista blanca, el panel no podría precargarlo al editar y lo perdería.
      ndcContent: 'false',
    });
    expect(cuenta?.redactedConfigKeys).toEqual([]);
    expect(cuenta?.configVerified).toBe(true);
  });

  it('la lista blanca devuelve la política de emisión de Sabre para poder editarla', async () => {
    const politica = {
      ticketingPolicy: 'FUTURE_TICKETING',
      ticketingLeadHours: '6',
      ticketingFormOfPayment: 'ON_ACCOUNT',
      ticketingAccountCode: 'CA/NOREF',
      pccTimeZone: 'America/Lima',
    };
    const service = servicioCon([
      {
        provider_code: 'sabre',
        config: politica,
        credentials: { epr: EPR, password: PASSWORD, homePcc: 'AB1C' },
      },
    ]);

    const [cuenta] = await service.listSafe('t1');
    expect(cuenta?.config).toEqual(politica);
    expect(cuenta?.redactedConfigKeys).toEqual([]);
  });

  it('un proveedor SIN lista blanca no afirma que su config esté vacía: la marca sin verificar', async () => {
    const service = servicioCon([
      {
        provider_code: 'proveedor-nuevo',
        config: { loQueSea: 'valor-que-podria-ser-secreto' },
        credentials: { token: 'x' },
      },
    ]);

    const [cuenta] = await service.listSafe('t1');
    expect(cuenta?.config).toEqual({});
    expect(cuenta?.redactedConfigKeys).toEqual(['loQueSea']);
    expect(cuenta?.configVerified).toBe(false);
    expect(JSON.stringify(cuenta)).not.toContain('valor-que-podria-ser-secreto');
  });

  it('los proveedores que ya guardaban cuentas siguen mostrando su config', async () => {
    const service = servicioCon([
      { provider_code: 'latam-ndc', config: { apiUrl: 'https://x.test' }, credentials: { a: '1' } },
      {
        provider_code: 'email',
        config: { host: 'smtp.x.test', port: 587 },
        credentials: { a: '1' },
      },
    ]);

    const cuentas = await service.listSafe('t1');
    expect(cuentas[0]?.config).toEqual({ apiUrl: 'https://x.test' });
    expect(cuentas[1]?.config).toEqual({ host: 'smtp.x.test', port: 587 });
  });
});

describe('listSafe — completitud: nombres de campo, nunca valores', () => {
  it('una cuenta de Sabre a la que le falta un obligatorio se declara INCOMPLETA', async () => {
    const service = servicioCon([
      {
        provider_code: 'sabre',
        config: {},
        credentials: { epr: EPR, password: PASSWORD },
      },
    ]);

    const [cuenta] = await service.listSafe('t1');
    expect(cuenta?.readiness).toBe('incomplete');
    expect(cuenta?.missingRequiredFields).toEqual(['homePcc']);
  });

  it('con las tres credenciales se declara completa', async () => {
    const service = servicioCon([
      {
        provider_code: 'sabre',
        config: {},
        credentials: { epr: EPR, password: PASSWORD, homePcc: 'AB1C' },
      },
    ]);

    expect((await service.listSafe('t1'))[0]?.readiness).toBe('complete');
  });

  it('cuenta un obligatorio que vive en `config`, porque el factory lo lee de ahí', async () => {
    const service = servicioCon([
      {
        provider_code: 'sabre',
        config: { homePcc: 'AB1C' },
        credentials: { epr: EPR, password: PASSWORD },
      },
    ]);

    expect((await service.listSafe('t1'))[0]?.readiness).toBe('complete');
  });

  it('una cuenta de Sabre declarada mock es lo que es: incompleta, no simulada', async () => {
    // El modo simulado de Sabre ya no existe —el factory no construye el ACL sin credenciales—, así
    // que `simulated` prometía fixtures que nadie sirve. Lo cierto es que le faltan las tres.
    const service = servicioCon([
      { provider_code: 'sabre', config: { mock: true }, credentials: { placeholder: 'x' } },
    ]);

    const [cuenta] = await service.listSafe('t1');
    expect(cuenta?.readiness).toBe('incomplete');
    expect(cuenta?.missingRequiredFields).toEqual(['epr', 'password', 'homePcc']);
  });

  it('un proveedor sin reglas declaradas responde `unknown`, no `complete`', async () => {
    const service = servicioCon([
      { provider_code: 'latam-ndc', config: {}, credentials: { apiKey: 'k' } },
    ]);

    const [cuenta] = await service.listSafe('t1');
    expect(cuenta?.readiness).toBe('unknown');
    expect(cuenta?.missingRequiredFields).toEqual([]);
  });

  it('un blob ilegible es `unknown` y no tumba el listado ni escupe el blob al log', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = servicioCon([
      { provider_code: 'sabre', config: {}, credentials: 'ilegible' },
      {
        provider_code: 'sabre',
        config: {},
        credentials: { epr: EPR, password: PASSWORD, homePcc: 'AB1C' },
      },
    ]);

    const cuentas = await service.listSafe('t1');
    const logueado = warn.mock.calls.map((c) => JSON.stringify(c)).join(' ');
    warn.mockRestore();

    expect(cuentas[0]?.readiness).toBe('unknown');
    // La segunda cuenta se sigue listando: una credencial rota no puede cerrar la pantalla
    // desde la que se arregla.
    expect(cuentas[1]?.readiness).toBe('complete');
    expect(logueado).toContain('sabre');
    expect(logueado).not.toContain(PASSWORD);
  });

  it('el listado nunca contiene el valor de una credencial, ni siquiera para calcular esto', async () => {
    const service = servicioCon([
      {
        provider_code: 'sabre',
        config: {},
        credentials: { epr: EPR, password: PASSWORD, homePcc: 'AB1C' },
      },
    ]);

    expect(JSON.stringify(await service.listSafe('t1'))).not.toContain(PASSWORD);
  });
});

describe('ownerTenantType — de qué tipo de nodo es el dueño de una cuenta', () => {
  /**
   * Con el compilador REAL de Postgres de Kysely: el test afirma sobre el SQL que recibiría la
   * base, no sobre una cadena de métodos.
   */
  function servicioConTenants(filas: readonly { tenant_type: string }[]): {
    service: ProviderCredentialsService;
    consultas: CompiledQuery[];
  } {
    const consultas: CompiledQuery[] = [];
    class Driver extends DummyDriver {
      override async acquireConnection(): Promise<DatabaseConnection> {
        const base = await super.acquireConnection();
        return {
          executeQuery: <R>(q: CompiledQuery): Promise<QueryResult<R>> => {
            consultas.push(q);
            return Promise.resolve({ rows: filas as unknown as R[] });
          },
          streamQuery: (q, chunkSize) => base.streamQuery(q, chunkSize),
        };
      }
    }
    const db = new Kysely<DB>({
      dialect: {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => new Driver(),
        createIntrospector: (k) => new PostgresIntrospector(k),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
    return {
      service: new ProviderCredentialsService({ db } as unknown as DatabaseService),
      consultas,
    };
  }

  it('lee `tenants.tenant_type` del dueño, por su id y nada más', async () => {
    const { service, consultas } = servicioConTenants([{ tenant_type: 'consolidator' }]);

    await expect(service.ownerTenantType('owner-1')).resolves.toBe('consolidator');
    expect(consultas.map((q) => [q.sql, q.parameters])).toEqual([
      ['select "tenant_type" from "tenants" where "id" = $1', ['owner-1']],
    ]);
  });

  it('un dueño que no existe es `undefined`: quien pregunta decide que no se admite', async () => {
    const { service } = servicioConTenants([]);
    await expect(service.ownerTenantType('owner-x')).resolves.toBeUndefined();
  });
});

afterAll(() => {
  vi.restoreAllMocks();
});

describe('RF-29 CA 2 — una cuenta con reservas activas no se desactiva ni deja de heredarse', () => {
  const CUENTA = 'acc-tbo';
  const DUENO = '33333333-3333-4333-8333-333333333333';

  interface Existente {
    readonly status: 'active' | 'sandbox' | 'disabled';
    readonly is_inheritable: boolean;
    /** La configuración guardada. Por defecto, la misma que manda `upsert`. */
    readonly config?: Record<string, unknown>;
    /** Lo que guarda el blob cifrado, o uno que no se puede leer. Por defecto, el usuario `u`. */
    readonly credentials?: Record<string, unknown> | 'ilegible';
  }

  /**
   * La base contesta por el SQL que recibe: la cuenta existente, los conteos de
   * `provider_account_active_orders` (0045) o `undefined` si no contesta por ella. Todo corre en
   * UNA transacción, como `withTenant`.
   */
  function servicioConCuenta(
    existente: Existente,
    activas: { own_orders: number; inherited_orders: number } | undefined,
  ): { service: ProviderCredentialsService; consultas: string[] } {
    const consultas: string[] = [];
    class Driver extends DummyDriver {
      override async acquireConnection(): Promise<DatabaseConnection> {
        const base = await super.acquireConnection();
        return {
          executeQuery: <R>(q: CompiledQuery): Promise<QueryResult<R>> => {
            consultas.push(q.sql);
            if (q.sql.includes('provider_account_active_orders')) {
              return Promise.resolve({ rows: (activas === undefined ? [] : [activas]) as R[] });
            }
            if (q.sql.startsWith('select') && q.sql.includes('"provider_accounts"')) {
              const { credentials = { username: 'u', password: 'vieja' }, ...fila } = existente;
              return Promise.resolve({
                rows: [
                  {
                    id: CUENTA,
                    config: { environment: 'test' },
                    credentials_enc:
                      credentials === 'ilegible'
                        ? Buffer.from('no-es-un-blob')
                        : encryptCredentials(JSON.stringify(credentials)),
                    ...fila,
                  },
                ] as R[],
              });
            }
            return Promise.resolve({ rows: [] as R[], numAffectedRows: 1n });
          },
          streamQuery: (q, chunkSize) => base.streamQuery(q, chunkSize),
        };
      }
    }
    const db = new Kysely<DB>({
      dialect: {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => new Driver(),
        createIntrospector: (k) => new PostgresIntrospector(k),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
    const database = {
      db,
      withTenant: <T>(_tenantId: string, fn: (trx: unknown) => Promise<T>) =>
        db.transaction().execute((trx) => fn(trx)),
    } as unknown as DatabaseService;
    return { service: new ProviderCredentialsService(database), consultas };
  }

  function upsert(
    service: ProviderCredentialsService,
    cambio: {
      status?: 'active' | 'sandbox' | 'disabled';
      isInheritable?: boolean;
      providerCode?: string;
      credentials?: Record<string, unknown>;
      config?: Record<string, unknown>;
    },
  ) {
    return service.upsert({
      tenantId: DUENO,
      providerCode: 'tbo-hotels',
      credentials: { username: 'u', password: 'nueva' },
      config: { environment: 'test' },
      ...cambio,
    });
  }

  const actualizo = (consultas: string[]) =>
    consultas.some((sql) => sql.startsWith('update "provider_accounts"'));

  beforeAll(() => {
    process.env['PROVIDER_CREDENTIALS_KEY'] ??= randomBytes(32).toString('base64');
  });

  it.each(['disabled', 'sandbox'] as const)(
    'pasarla de active a %s con reservas activas se rechaza con mensaje y no escribe',
    async (status) => {
      const { service, consultas } = servicioConCuenta(
        { status: 'active', is_inheritable: true },
        { own_orders: 1, inherited_orders: 2 },
      );

      const error = await upsert(service, { status }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ProviderAccountInUseError);
      expect(error).toBeInstanceOf(ConflictException);
      expect(error).toMatchObject({
        reason: 'PROVIDER_ACCOUNT_IN_USE',
        publicDetails: { activeOrders: 3 },
      });
      expect((error as Error).message).toContain('3 reserva(s) activa(s)');
      expect(actualizo(consultas)).toBe(false);
    },
  );

  it('un upsert sin `status` también desactiva (el default es sandbox): se rechaza igual', async () => {
    const { service } = servicioConCuenta(
      { status: 'active', is_inheritable: true },
      { own_orders: 1, inherited_orders: 0 },
    );
    await expect(upsert(service, {})).rejects.toBeInstanceOf(ProviderAccountInUseError);
  });

  it('rotar la contraseña de una cuenta que sigue activa y heredable no consulta nada', async () => {
    const { service, consultas } = servicioConCuenta(
      { status: 'active', is_inheritable: true },
      { own_orders: 5, inherited_orders: 5 },
    );

    await expect(upsert(service, { status: 'active', isInheritable: true })).resolves.toMatchObject(
      {
        id: CUENTA,
      },
    );
    expect(consultas.some((sql) => sql.includes('provider_account_active_orders'))).toBe(false);
    expect(actualizo(consultas)).toBe(true);
  });

  it('dejar de heredar se rechaza si hay reservas de la red, no por las del propio dueño', async () => {
    const conRed = servicioConCuenta(
      { status: 'active', is_inheritable: true },
      { own_orders: 0, inherited_orders: 2 },
    );
    const soloPropias = servicioConCuenta(
      { status: 'active', is_inheritable: true },
      { own_orders: 4, inherited_orders: 0 },
    );

    const error = await upsert(conRed.service, { status: 'active', isInheritable: false }).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ publicDetails: { activeOrders: 2 } });
    expect((error as Error).message).toContain('agencias de tu red');
    await expect(
      upsert(soloPropias.service, { status: 'active', isInheritable: false }),
    ).resolves.toMatchObject({ id: CUENTA });
  });

  it('sin reservas activas se desactiva', async () => {
    const { service, consultas } = servicioConCuenta(
      { status: 'active', is_inheritable: true },
      { own_orders: 0, inherited_orders: 0 },
    );
    await expect(upsert(service, { status: 'disabled' })).resolves.toMatchObject({ id: CUENTA });
    expect(actualizo(consultas)).toBe(true);
  });

  it('si la base no contesta por la cuenta, no se suelta: "no se pudo comprobar" no es "no hay"', async () => {
    const { service, consultas } = servicioConCuenta(
      { status: 'active', is_inheritable: true },
      undefined,
    );
    await expect(upsert(service, { status: 'disabled' })).rejects.toMatchObject({
      publicDetails: { activeOrders: null },
    });
    expect(actualizo(consultas)).toBe(false);
  });

  it('la cuenta se lee con FOR UPDATE antes del conteo y del UPDATE, en la misma transacción', async () => {
    const { service, consultas } = servicioConCuenta(
      { status: 'active', is_inheritable: true },
      { own_orders: 0, inherited_orders: 0 },
    );

    await upsert(service, { status: 'disabled' });

    const lectura = consultas.findIndex(
      (sql) => sql.startsWith('select') && sql.includes('"provider_accounts"'),
    );
    const conteo = consultas.findIndex((sql) => sql.includes('provider_account_active_orders'));
    const escritura = consultas.findIndex((sql) => sql.startsWith('update "provider_accounts"'));
    expect(consultas[lectura]).toMatch(/ for update$/);
    expect(lectura).toBeGreaterThanOrEqual(0);
    expect(conteo).toBeGreaterThan(lectura);
    expect(escritura).toBeGreaterThan(conteo);
  });

  describe('editar sin volver a cargar las credenciales (keepCredentials)', () => {
    it('conserva las guardadas, cambia la config y no cuenta como cambio de secreto', async () => {
      const { service, consultas } = servicioConCuenta(
        { status: 'active', is_inheritable: true },
        { own_orders: 3, inherited_orders: 0 },
      );
      const res = await service.upsert({
        tenantId: DUENO,
        providerCode: 'tbo-hotels',
        credentials: 'keep',
        config: { environment: 'test', otraCosa: 'x' },
        status: 'active',
        isInheritable: true,
      });
      expect(res.id).toBe(CUENTA);
      expect(res.change.credentialsChanged).toBe(false);
      // La auditoría registra lo mismo que muestra el listado: lo no declarado, sólo por nombre.
      expect(res.change.after.config).toEqual({ environment: 'test' });
      expect(res.change.after.redactedConfigKeys).toEqual(['otraCosa']);
      expect(actualizo(consultas)).toBe(true);
      // Mismo usuario y mismo entorno: no cambia la identidad, no hace falta contar reservas.
      expect(consultas.some((q) => q.includes('provider_account_active_orders'))).toBe(false);
    });

    it('si a las guardadas les falta algo obligatorio, 400 con el motivo y no escribe', async () => {
      const { service, consultas } = servicioConCuenta(
        { status: 'active', is_inheritable: true, credentials: { username: 'u' } },
        { own_orders: 0, inherited_orders: 0 },
      );
      const error = await service
        .upsert({
          tenantId: DUENO,
          providerCode: 'tbo-hotels',
          credentials: 'keep',
          config: { environment: 'test' },
          status: 'active',
        })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(actualizo(consultas)).toBe(false);
    });

    it('si las guardadas no se pueden leer, pide cargarlas', async () => {
      const { service } = servicioConCuenta(
        { status: 'active', is_inheritable: true, credentials: 'ilegible' },
        { own_orders: 0, inherited_orders: 0 },
      );
      await expect(
        service.upsert({
          tenantId: DUENO,
          providerCode: 'tbo-hotels',
          credentials: 'keep',
          config: { environment: 'test' },
          status: 'active',
        }),
      ).rejects.toThrow(/Vuelve a cargarlas/);
    });

    it('con campos cambiados, sólo esos reemplazan a los guardados y el resto se conserva', async () => {
      const { service, consultas } = servicioConCuenta(
        { status: 'active', is_inheritable: true },
        { own_orders: 3, inherited_orders: 0 },
      );
      const res = await service.upsert({
        tenantId: DUENO,
        providerCode: 'tbo-hotels',
        credentials: 'keep',
        credentialChanges: { password: 'rotada' },
        config: { environment: 'test' },
        status: 'active',
      });
      expect(res.change.credentialsChanged).toBe(true);
      expect(actualizo(consultas)).toBe(true);
      // Mismo usuario: rotar la contraseña no cambia la identidad, no cuenta reservas.
      expect(consultas.some((q) => q.includes('provider_account_active_orders'))).toBe(false);
    });

    it('un campo cambiado que apunta a otra cuenta sigue bloqueado con reservas activas', async () => {
      const { service, consultas } = servicioConCuenta(
        { status: 'active', is_inheritable: true },
        { own_orders: 1, inherited_orders: 0 },
      );
      const error = await service
        .upsert({
          tenantId: DUENO,
          providerCode: 'tbo-hotels',
          credentials: 'keep',
          credentialChanges: { username: 'otro' },
          config: { environment: 'test' },
          status: 'active',
        })
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ publicDetails: { activeOrders: 1 } });
      expect(actualizo(consultas)).toBe(false);
    });

    it('guardadas ilegibles: con todos los obligatorios cambiados se recupera la cuenta', async () => {
      const { service, consultas } = servicioConCuenta(
        { status: 'sandbox', is_inheritable: true, credentials: 'ilegible' },
        { own_orders: 0, inherited_orders: 0 },
      );
      await expect(
        service.upsert({
          tenantId: DUENO,
          providerCode: 'tbo-hotels',
          credentials: 'keep',
          credentialChanges: { username: 'u', password: 'p' },
          config: { environment: 'test' },
          status: 'sandbox',
        }),
      ).resolves.toMatchObject({ id: CUENTA });
      expect(actualizo(consultas)).toBe(true);
    });

    it('cambiar el destino con credenciales completas usa sólo las nuevas', async () => {
      const { service, consultas } = servicioConCuenta(
        { status: 'sandbox', is_inheritable: true },
        { own_orders: 0, inherited_orders: 0 },
      );
      await service.upsert({
        tenantId: DUENO,
        providerCode: 'tbo-hotels',
        credentials: 'keep',
        credentialChanges: { username: 'u', password: 'nueva' },
        config: { environment: 'test', baseUrl: 'https://otro.example/HotelAPI' },
        status: 'sandbox',
      });
      expect(actualizo(consultas)).toBe(true);
    });

    it('cambiar el destino con credenciales a medias no reutiliza las guardadas: 400', async () => {
      const { service, consultas } = servicioConCuenta(
        { status: 'sandbox', is_inheritable: true },
        { own_orders: 0, inherited_orders: 0 },
      );
      const error = await service
        .upsert({
          tenantId: DUENO,
          providerCode: 'tbo-hotels',
          credentials: 'keep',
          credentialChanges: { username: 'u' },
          config: { environment: 'test', baseUrl: 'https://atacante.example/HotelAPI' },
          status: 'sandbox',
        })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(KeptCredentialsRetargetError);
      expect(actualizo(consultas)).toBe(false);
    });

    it.each([
      ['otra baseUrl', { environment: 'test', baseUrl: 'https://atacante.example/HotelAPI' }],
      ['otro entorno', { environment: 'live', baseUrl: 'https://tbo.example/HotelAPI' }],
    ])(
      '%s conservando el secreto → 400, pide volver a ingresarlo y no escribe',
      async (_caso, config) => {
        const { service, consultas } = servicioConCuenta(
          { status: 'sandbox', is_inheritable: true },
          { own_orders: 0, inherited_orders: 0 },
        );
        const error = await service
          .upsert({
            tenantId: DUENO,
            providerCode: 'tbo-hotels',
            credentials: 'keep',
            config,
            status: 'sandbox',
          })
          .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(KeptCredentialsRetargetError);
        expect((error as Error).message).toMatch(/volver a ingresar las credenciales/);
        expect((error as Error).message).not.toContain('atacante');
        expect(actualizo(consultas)).toBe(false);
      },
    );

    it('con credenciales nuevas sí se puede cambiar la baseUrl', async () => {
      const { service, consultas } = servicioConCuenta(
        { status: 'sandbox', is_inheritable: true },
        { own_orders: 0, inherited_orders: 0 },
      );
      await service.upsert({
        tenantId: DUENO,
        providerCode: 'tbo-hotels',
        credentials: { username: 'u', password: 'nueva' },
        config: { environment: 'test', baseUrl: 'https://otro.example/HotelAPI' },
        status: 'sandbox',
      });
      expect(actualizo(consultas)).toBe(true);
    });
  });

  describe('auditoría: el antes y el después pasan por la misma vista que el listado', () => {
    it('no registra valores de claves que el listado esconde, sólo sus nombres', async () => {
      const { service } = servicioConCuenta(
        {
          status: 'sandbox',
          is_inheritable: true,
          config: { environment: 'test', epr: 'usuario-oficina', notas: 'x' },
        },
        { own_orders: 0, inherited_orders: 0 },
      );
      const res = await service.upsert({
        tenantId: DUENO,
        providerCode: 'tbo-hotels',
        credentials: { username: 'u', password: 'nueva' },
        config: { environment: 'test', epr: 'otro-usuario' },
        status: 'sandbox',
      });
      expect(res.change.before).toEqual({
        status: 'sandbox',
        isInheritable: true,
        config: { environment: 'test' },
        redactedConfigKeys: ['epr', 'notas'],
      });
      expect(res.change.after.config).toEqual({ environment: 'test' });
      expect(res.change.after.redactedConfigKeys).toEqual(['epr']);
      expect(JSON.stringify(res.change)).not.toContain('usuario-oficina');
      expect(JSON.stringify(res.change)).not.toContain('otro-usuario');
    });
  });

  describe('pendiente b: apuntarla a otra cuenta del proveedor también la saca de servicio', () => {
    it.each([
      ['otro usuario', { credentials: { username: 'otro-usuario', password: 'nueva' } }],
      [
        'el mismo usuario con un espacio de más',
        { credentials: { username: 'u ', password: 'x' } },
      ],
      [
        'otro entorno',
        { config: { environment: 'live', baseUrl: 'https://tbo.example/HotelAPI' } },
      ],
      ['otra URL', { config: { environment: 'test', baseUrl: 'https://otro.example/HotelAPI' } }],
    ])(
      '%s con reservas activas → 409 PROVIDER_ACCOUNT_IN_USE y no escribe',
      async (_caso, cambio) => {
        const { service, consultas } = servicioConCuenta(
          { status: 'active', is_inheritable: true },
          { own_orders: 1, inherited_orders: 2 },
        );

        const error = await upsert(service, { status: 'active', ...cambio }).catch(
          (e: unknown) => e,
        );

        expect(error).toBeInstanceOf(ProviderAccountInUseError);
        expect(error).toMatchObject({
          reason: 'PROVIDER_ACCOUNT_IN_USE',
          publicDetails: { activeOrders: 3 },
        });
        expect((error as Error).message).toContain(
          'No se puede apuntar a otra cuenta, oficina o entorno del proveedor',
        );
        expect(actualizo(consultas)).toBe(false);
      },
    );

    it('otra contraseña del mismo usuario, en el mismo entorno, se guarda sin consultar', async () => {
      const { service, consultas } = servicioConCuenta(
        { status: 'active', is_inheritable: true, config: { environment: 'test', baseUrl: '' } },
        { own_orders: 5, inherited_orders: 5 },
      );

      // `baseUrl` vacía y ausente son lo mismo: el factory lee las dos como "no vino".
      await expect(upsert(service, { status: 'active' })).resolves.toMatchObject({ id: CUENTA });
      expect(consultas.some((sql) => sql.includes('provider_account_active_orders'))).toBe(false);
      expect(actualizo(consultas)).toBe(true);
    });

    it('sin reservas activas se puede apuntar a otra cuenta', async () => {
      const { service, consultas } = servicioConCuenta(
        { status: 'active', is_inheritable: true },
        { own_orders: 0, inherited_orders: 0 },
      );
      await expect(
        upsert(service, { status: 'active', credentials: { username: 'otro', password: 'p' } }),
      ).resolves.toMatchObject({ id: CUENTA });
      expect(actualizo(consultas)).toBe(true);
    });

    it('si el conteo no contesta, no se cambia: "no se pudo comprobar" no es "no hay"', async () => {
      const { service } = servicioConCuenta({ status: 'active', is_inheritable: true }, undefined);
      const error = await upsert(service, {
        status: 'active',
        credentials: { username: 'otro', password: 'p' },
      }).catch((e: unknown) => e);
      expect(error).toMatchObject({ publicDetails: { activeOrders: null } });
      expect((error as Error).message).toContain('no se apunta a otra cuenta');
    });

    it('con el blob guardado ilegible sólo cuenta la configuración: reescribir la credencial es como se arregla', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        const ilegible = servicioConCuenta(
          { status: 'active', is_inheritable: true, credentials: 'ilegible' },
          { own_orders: 1, inherited_orders: 0 },
        );
        await expect(
          upsert(ilegible.service, {
            status: 'active',
            credentials: { username: 'usuario-nuevo', password: 'p' },
          }),
        ).resolves.toMatchObject({ id: CUENTA });
        // El aviso nombra la cuenta; ni el blob ni la credencial nueva.
        expect(JSON.stringify(warn.mock.calls)).toContain(CUENTA);
        expect(JSON.stringify(warn.mock.calls)).not.toContain('usuario-nuevo');

        const otroEntorno = servicioConCuenta(
          { status: 'active', is_inheritable: true, credentials: 'ilegible' },
          { own_orders: 1, inherited_orders: 0 },
        );
        await expect(
          upsert(otroEntorno.service, {
            status: 'active',
            config: { environment: 'live', baseUrl: 'https://tbo.example/HotelAPI' },
          }),
        ).rejects.toBeInstanceOf(ProviderAccountInUseError);
      } finally {
        warn.mockRestore();
      }
    });

    it('un proveedor que no declara identidad, o una cuenta que no está activa, se editan como hasta hoy', async () => {
      const otro = servicioConCuenta(
        { status: 'active', is_inheritable: true },
        { own_orders: 9, inherited_orders: 9 },
      );
      await expect(
        upsert(otro.service, {
          status: 'active',
          // AgentCars no declara qué campos son la cuenta (Despegar sí: su URL de entorno).
          providerCode: 'agent-cars',
          credentials: { accessToken: 'otro' },
          config: { baseUrl: 'https://otra.example' },
        }),
      ).resolves.toMatchObject({ id: CUENTA });
      expect(otro.consultas.some((sql) => sql.includes('provider_account_active_orders'))).toBe(
        false,
      );

      const sandbox = servicioConCuenta(
        { status: 'sandbox', is_inheritable: true },
        { own_orders: 9, inherited_orders: 9 },
      );
      await expect(
        upsert(sandbox.service, {
          status: 'active',
          credentials: { username: 'otro', password: 'p' },
        }),
      ).resolves.toMatchObject({ id: CUENTA });
    });
  });

  describe('Sabre: la oficina y el entorno de un PNR son la cuenta (sus órdenes la guardan)', () => {
    const SABRE_GUARDADA = { epr: 'EPR-1', password: 'vieja', homePcc: 'A1B2' };
    const conReservas = (existente: Partial<Existente> = {}) =>
      servicioConCuenta(
        {
          status: 'active',
          is_inheritable: true,
          credentials: SABRE_GUARDADA,
          config: { environment: 'cert' },
          ...existente,
        },
        { own_orders: 1, inherited_orders: 1 },
      );
    const sabre = (
      service: ProviderCredentialsService,
      cambio: { credentials?: Record<string, unknown>; config?: Record<string, unknown> } = {},
    ) =>
      upsert(service, {
        status: 'active',
        providerCode: 'sabre',
        credentials: { ...SABRE_GUARDADA, password: 'nueva' },
        config: { environment: 'cert' },
        ...cambio,
      });

    it.each([
      ['otro PCC', { credentials: { ...SABRE_GUARDADA, homePcc: 'Z9Y8' } }],
      ['de CERT a producción', { config: { environment: 'prod' } }],
      ['otro host REST', { config: { environment: 'cert', host: 'https://otro.example' } }],
      ['otro host SOAP', { config: { environment: 'cert', soapHost: 'https://otro.example' } }],
    ])('%s con reservas activas → 409 y no escribe', async (_caso, cambio) => {
      const { service, consultas } = conReservas();

      const error = await sabre(service, cambio).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ProviderAccountInUseError);
      expect(error).toMatchObject({ publicDetails: { activeOrders: 2 } });
      expect((error as Error).message).toContain('oficina');
      expect(actualizo(consultas)).toBe(false);
    });

    it.each([
      ['otra contraseña', {}],
      ['otro EPR de la misma oficina', { credentials: { ...SABRE_GUARDADA, epr: 'EPR-2' } }],
    ])('%s se guarda sin consultar: sigue siendo la misma oficina', async (_caso, cambio) => {
      const { service, consultas } = conReservas();

      await expect(sabre(service, cambio)).resolves.toMatchObject({ id: CUENTA });
      expect(consultas.some((sql) => sql.includes('provider_account_active_orders'))).toBe(false);
      expect(actualizo(consultas)).toBe(true);
    });

    it('el PCC se compara como lo lee el factory: mudarlo de `config` al blob con el mismo valor no es otra oficina', async () => {
      const mudado = conReservas({
        credentials: { epr: 'EPR-1', password: 'vieja' },
        config: { environment: 'cert', homePcc: 'A1B2' },
      });
      await expect(sabre(mudado.service)).resolves.toMatchObject({ id: CUENTA });

      const otro = conReservas({
        credentials: { epr: 'EPR-1', password: 'vieja' },
        config: { environment: 'cert', homePcc: 'A1B2' },
      });
      await expect(
        sabre(otro.service, { credentials: { ...SABRE_GUARDADA, homePcc: 'Z9Y8' } }),
      ).rejects.toBeInstanceOf(ProviderAccountInUseError);
    });

    it('sin entorno guardado el factory lee CERT: guardarla desde la pantalla, con CERT, no cambia nada', async () => {
      const cargadaPorApi = conReservas({ config: {} });
      await expect(sabre(cargadaPorApi.service)).resolves.toMatchObject({ id: CUENTA });

      const aProduccion = conReservas({ config: {} });
      await expect(
        sabre(aProduccion.service, { config: { environment: 'prod' } }),
      ).rejects.toBeInstanceOf(ProviderAccountInUseError);
    });

    it('con el blob guardado ilegible sólo cuenta la configuración', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        const ilegible = conReservas({ credentials: 'ilegible' });
        await expect(
          sabre(ilegible.service, { credentials: { ...SABRE_GUARDADA, homePcc: 'Z9Y8' } }),
        ).resolves.toMatchObject({ id: CUENTA });

        const otroEntorno = conReservas({ credentials: 'ilegible' });
        await expect(
          sabre(otroEntorno.service, { config: { environment: 'prod' } }),
        ).rejects.toBeInstanceOf(ProviderAccountInUseError);
      } finally {
        warn.mockRestore();
      }
    });
  });

  it('una cuenta que ya no estaba activa se puede seguir editando sin consultar', async () => {
    const { service, consultas } = servicioConCuenta(
      { status: 'sandbox', is_inheritable: true },
      { own_orders: 9, inherited_orders: 9 },
    );
    await expect(upsert(service, { status: 'disabled' })).resolves.toMatchObject({ id: CUENTA });
    expect(consultas.some((sql) => sql.includes('provider_account_active_orders'))).toBe(false);
  });
});

describe('secretTargetChanges — qué cambio de config no admite conservar el secreto', () => {
  it.each([
    ['sabre', { host: 'api.cert.platform.sabre.com' }, { host: 'atacante.example' }, ['host']],
    ['sabre', { epr: 'A' }, { epr: 'B' }, ['epr']],
    ['sabre', { homePcc: 'AB12' }, { homePcc: 'ZZ99' }, ['homePcc']],
    ['tbo-hotels', {}, { baseUrl: 'https://atacante.example/HotelAPI' }, ['baseUrl']],
    ['despegar-hotels', {}, { baseUrl: 'https://atacante.example/v3' }, ['baseUrl']],
    ['agent-cars', {}, { suggestUrl: 'https://atacante.example' }, ['suggestUrl']],
    ['latam-ndc', { apiUrl: 'https://sandbox.api.latam.com' }, { apiUrl: 'https://x' }, ['apiUrl']],
    ['travelport', {}, { authUrl: 'https://atacante.example/token' }, ['authUrl']],
    ['email', { host: 'smtp.a', port: 465 }, { host: 'smtp.a', port: 25 }, ['port']],
    ['email', { host: 'smtp.a', secure: true }, { host: 'smtp.a', secure: false }, ['secure']],
    ['proveedor-sin-spec', { url: 'https://a' }, { url: 'https://b' }, ['url']],
  ])('%s: %j → %j cambia %j', (code, before, after, expected) => {
    expect(secretTargetChanges(code, before, after)).toEqual(expected);
  });

  it('lo que no decide adónde va el secreto sí se edita conservándolo', () => {
    expect(
      secretTargetChanges(
        'sabre',
        { environment: 'cert', callPolicy: 'a' },
        { environment: 'cert', callPolicy: 'b', ticketingPolicy: 'x' },
      ),
    ).toEqual([]);
    expect(secretTargetChanges('email', { host: 'h' }, { host: 'h', fromName: 'Otra' })).toEqual(
      [],
    );
  });

  it('ausente y el valor por defecto del factory son el mismo destino', () => {
    expect(secretTargetChanges('sabre', {}, { environment: 'cert' })).toEqual([]);
    expect(secretTargetChanges('tbo-hotels', { baseUrl: '' }, {})).toEqual([]);
  });

  it('quitar la clave vuelve al destino por defecto del proveedor: se admite', () => {
    expect(secretTargetChanges('sabre', { epr: 'A', host: 'h' }, {})).toEqual([]);
    expect(secretTargetChanges('tbo-hotels', { baseUrl: 'https://a' }, { baseUrl: '' })).toEqual(
      [],
    );
  });
});

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger, NotFoundException } from '@nestjs/common';
import type { Offer } from '@sales-travel/canonical';
import { OrderCreateNotSentError, type OrderCreateRequest } from '@sales-travel/domain';
import {
  REDACTED,
  SABRE_HOSTS,
  SabreApiError,
  SabreCancelBookingBuildError,
  SabreFlightCheckRequestError,
  SabreGetBookingBuildError,
  SabreOrderCreateInputError,
  SabreOrderManageAdapter,
  SabrePriceRequestError,
} from '@sales-travel/sabre';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { encryptCredentials } from '../provider-credentials/credentials-cipher.js';
import { ProviderCredentialsService } from '../provider-credentials/provider-credentials.service.js';
import { providerSpecFor } from '../provider-credentials/provider-specs.js';
import type { ResolvedProviderAccount } from '../provider-credentials/provider-credentials.service.js';
import { FlightProviderRegistry } from '../providers/flight-provider.registry.js';
import {
  ProviderAccountNotAllowedError,
  ProviderNotAvailableError,
  ProviderOrderAccountUnavailableError,
  TICKET_VOID_NOT_AVAILABLE_MESSAGE,
  TicketVoidNotAvailableError,
  supportsAuditedCancel,
  supportsAncillaries,
  supportsAuditedCreate,
  supportsOrderModify,
  supportsSeatMap,
  supportsTicketing,
  type ProviderFlagsPort,
} from '../providers/provider.types.js';
import { ENCENDIDO } from '../providers/__fixtures__/provider-flags.js';
import { SabreOperationNotSupportedError, humanizeSabreError } from './sabre-errors.js';
import {
  SABRE_ENVIRONMENT_MISMATCH_DETAIL,
  SABRE_OPERATIONS,
  SABRE_PROVIDER_CODE,
  SABRE_RECEIVED_FROM,
  SabreOfferRevalidationRouter,
  SabreOperationsConfigError,
  SabreProviderFactory,
  parseSabreOperations,
  sabreShopOptionsFromAccountConfig,
  sabreTicketingSettingsFromAccountConfig,
  withOfficeTimeZone,
} from './sabre.factory.js';
import { platformRootId } from '../__fixtures__/platform-root.js';

/** Valores que NUNCA pueden aparecer en un mensaje de error ni en un log. */
const EPR = 'EPR-DE-LA-OFICINA';
const PASSWORD = 'p4ssw0rd-de-la-oficina';
const HOME_PCC = 'A1B2';

function resolved(overrides: Partial<ResolvedProviderAccount> = {}): ResolvedProviderAccount {
  return {
    id: 'acc-sabre-1',
    ownerTenantId: 'owner-1',
    providerCode: SABRE_PROVIDER_CODE,
    label: 'default',
    config: {},
    credentials: { epr: EPR, password: PASSWORD, homePcc: HOME_PCC },
    inherited: false,
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function factoryWith(resolve: ProviderCredentialsService['resolve']): SabreProviderFactory {
  return new SabreProviderFactory({ resolve } as unknown as ProviderCredentialsService);
}

describe('SabreProviderFactory — resolución BYOC', () => {
  it('reutiliza la instancia para las mismas credenciales (cache del ATK)', async () => {
    const factory = factoryWith(() => Promise.resolve(resolved()));
    expect(await factory.forTenant('t1')).toBe(await factory.forTenant('t1'));
  });

  it('reconstruye el adapter cuando rotan las credenciales (cambia updatedAt)', async () => {
    let updatedAt = new Date('2026-01-01T00:00:00Z');
    const factory = factoryWith(() => Promise.resolve(resolved({ updatedAt })));
    const antes = await factory.forTenant('t1');
    updatedAt = new Date('2026-02-01T00:00:00Z');
    expect(await factory.forTenant('t1')).not.toBe(antes);
  });

  it('reconstruye el adapter cuando cambia el homePcc con el mismo updatedAt', async () => {
    // El PCC entra en el `clientId` del que se deriva el ATK: dos PCC no pueden compartir token.
    let homePcc = 'A1B2';
    const factory = factoryWith(() =>
      Promise.resolve(resolved({ credentials: { epr: EPR, password: PASSWORD, homePcc } })),
    );
    const antes = await factory.forTenant('t1');
    homePcc = 'C3D4';
    expect(await factory.forTenant('t1')).not.toBe(antes);
  });

  it('marca la credencial como propia o heredada según el ancestro que la resolvió', async () => {
    const propia = factoryWith(() => Promise.resolve(resolved({ inherited: false })));
    const heredada = factoryWith(() => Promise.resolve(resolved({ inherited: true })));
    expect((await propia.resolveForTenant('t1')).credentialSource).toBe('own');
    expect((await heredada.resolveForTenant('t1')).credentialSource).toBe('inherited');
  });

  it('propaga los errores que NO son NotFound (bóveda caída, credencial corrupta)', async () => {
    const factory = factoryWith(() => Promise.reject(new Error('db down')));
    await expect(factory.forTenant('t1')).rejects.toThrow('db down');
  });

  it('declara la cuenta de la bóveda con que sale y su versión: la orden la guarda', async () => {
    const updatedAt = new Date('2026-04-01T10:00:00Z');
    const factory = factoryWith(() => Promise.resolve(resolved({ id: 'acc-vigente', updatedAt })));

    expect(await factory.resolveForTenant('t1')).toMatchObject({
      accountId: 'acc-vigente',
      accountUpdatedAt: updatedAt,
    });
  });
});

/**
 * La post-venta sale con la cuenta (y el PCC) con que se hizo la reserva, no con la vigente del
 * tenant (RF-29): un PNR sólo existe para la oficina que lo creó.
 */
describe('SabreProviderFactory — la cuenta de una orden ya hecha', () => {
  const ORDEN = 'order-1';

  function factoryWithOrder(
    resolve: ProviderCredentialsService['resolve'],
    resolveForOrder: ProviderCredentialsService['resolveForOrder'],
  ) {
    const creds = { resolve: vi.fn(resolve), resolveForOrder: vi.fn(resolveForOrder) };
    const factory = new SabreProviderFactory(creds as unknown as ProviderCredentialsService);
    return { factory, creds };
  }

  it('resuelve la cuenta DESDE la orden, con el tenant, y nunca pide la vigente', async () => {
    const updatedAt = new Date('2026-02-01T00:00:00Z');
    const { factory, creds } = factoryWithOrder(
      () => Promise.reject(new Error('la post-venta no puede pedir la cuenta vigente')),
      () => Promise.resolve(resolved({ id: 'acc-heredada', inherited: true, updatedAt })),
    );

    const deLaOrden = await factory.resolveForOrder('t1', ORDEN);

    expect(creds.resolveForOrder).toHaveBeenCalledWith('t1', ORDEN);
    expect(creds.resolve).not.toHaveBeenCalled();
    expect(deLaOrden).toMatchObject({
      credentialSource: 'inherited',
      providerEnvironment: 'test',
      accountId: 'acc-heredada',
      accountUpdatedAt: updatedAt,
    });
  });

  it('la misma cuenta por la venta y por la orden comparte instancia: mismo token y mismo cupo', async () => {
    const { factory } = factoryWithOrder(
      () => Promise.resolve(resolved()),
      () => Promise.resolve(resolved()),
    );

    const venta = await factory.resolveForTenant('t1');
    const postVenta = await factory.resolveForOrder('t1', ORDEN);

    expect(postVenta.adapter).toBe(venta.adapter);
  });

  it('dos cuentas del mismo dueño, mismo PCC y misma versión: un adapter cada una, sin desalojarse', async () => {
    // La agencia vende con su cuenta nueva y opera reservas viejas con la anterior. Con el dueño y
    // el PCC solos en la clave, las dos compartían instancia (credenciales de una, reservas de la
    // otra); con el desalojo por dueño, cada llamada reconstruía el adapter y pedía otro token.
    const { factory } = factoryWithOrder(
      () => Promise.resolve(resolved({ id: 'acc-nueva' })),
      () =>
        Promise.resolve(
          resolved({
            id: 'acc-anterior',
            credentials: { epr: 'OTRO-EPR', password: 'otra-clave', homePcc: HOME_PCC },
          }),
        ),
    );

    const venta = await factory.resolveForTenant('t1');
    const postVenta = await factory.resolveForOrder('t1', ORDEN);
    const ventaOtraVez = await factory.resolveForTenant('t1');

    expect(postVenta.adapter).not.toBe(venta.adapter);
    expect(ventaOtraVez.adapter).toBe(venta.adapter);
    expect((await factory.resolveForOrder('t1', ORDEN)).adapter).toBe(postVenta.adapter);
  });

  it('al rotar la credencial de la cuenta de la orden, el adapter se reconstruye', async () => {
    let updatedAt = new Date('2026-01-01T00:00:00Z');
    const { factory } = factoryWithOrder(
      () => Promise.resolve(resolved()),
      () => Promise.resolve(resolved({ updatedAt })),
    );

    const antes = await factory.resolveForOrder('t1', ORDEN);
    updatedAt = new Date('2026-03-01T00:00:00Z');

    expect((await factory.resolveForOrder('t1', ORDEN)).adapter).not.toBe(antes.adapter);
  });

  it('pasa por la misma puerta de credenciales: incompleta, sin adapter y sin eco del secreto', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { factory } = factoryWithOrder(
      () => Promise.resolve(resolved()),
      () => Promise.resolve(resolved({ credentials: { epr: EPR, homePcc: HOME_PCC } })),
    );

    const err = await factory.resolveForOrder('t1', ORDEN).catch((e: unknown) => e);
    warn.mockRestore();

    // Incompleta es `NotFoundException`: para el registry, "la cuenta de la reserva no está".
    expect(err).toBeInstanceOf(NotFoundException);
    expect((err as Error).message).toContain('password');
    expect((err as Error).message).not.toContain(EPR);
  });

  it('una cuenta de otro proveedor no se usa, y el motivo no nombra ni la orden ni el tenant', async () => {
    const { factory } = factoryWithOrder(
      () => Promise.resolve(resolved()),
      () => Promise.resolve(resolved({ providerCode: 'otro-proveedor' })),
    );

    const err = await factory.resolveForOrder('t1', ORDEN).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(NotFoundException);
    expect((err as Error).message).not.toContain(ORDEN);
    expect((err as Error).message).not.toContain('t1');
  });

  it('propaga la `NotFoundException` de la bóveda y cualquier otro fallo, sin caer a la vigente', async () => {
    const fuera = factoryWithOrder(
      () => Promise.resolve(resolved()),
      () => Promise.reject(new NotFoundException('fuera de la red')),
    );
    const caida = factoryWithOrder(
      () => Promise.resolve(resolved()),
      () => Promise.reject(new Error('db down')),
    );

    await expect(fuera.factory.resolveForOrder('t1', ORDEN)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(caida.factory.resolveForOrder('t1', ORDEN)).rejects.toThrow('db down');
    expect(fuera.creds.resolve).not.toHaveBeenCalled();
    expect(caida.creds.resolve).not.toHaveBeenCalled();
  });
});

describe('SabreProviderFactory — Sabre NO tiene fallback a credenciales de plataforma (D5)', () => {
  it('sin cuenta resoluble, el proveedor no se construye: lanza NotFound, no cae a env', async () => {
    const factory = factoryWith(() => Promise.reject(new NotFoundException('none')));
    await expect(factory.forTenant('t1')).rejects.toThrow(NotFoundException);
  });

  it('con la cuenta incompleta el proveedor queda AUSENTE en vez de servir fixtures', async () => {
    // Éste es el fallo caro: `SabreFlightSearchAdapter` cae a mock en cuanto falta una de las
    // tres credenciales, y sus fixtures tienen la misma forma canónica que las tarifas reales.
    const factory = factoryWith(() =>
      Promise.resolve(resolved({ credentials: { epr: EPR, homePcc: HOME_PCC } })),
    );
    await expect(factory.forTenant('t1')).rejects.toThrow(NotFoundException);
  });

  it('el motivo nombra el CAMPO que falta y jamás el valor de ninguna credencial', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const factory = factoryWith(() =>
      Promise.resolve(resolved({ credentials: { epr: EPR, homePcc: HOME_PCC } })),
    );

    const err = await factory.forTenant('t1').catch((e: unknown) => e);
    const texto = err instanceof Error ? err.message : String(err);
    const logueado = warn.mock.calls.map((c) => JSON.stringify(c)).join(' ');
    warn.mockRestore();

    expect(texto).toContain('password');
    for (const secreto of [EPR, PASSWORD, HOME_PCC]) {
      expect(texto).not.toContain(secreto);
      expect(logueado).not.toContain(secreto);
    }
  });

  it('`config.mock` ya no habilita nada: sin credenciales la cuenta no resuelve', async () => {
    // El modo simulado se retiro entero (decision del founder, 2026-08-27): fabricar precios con
    // forma de tarifa real y ponerlos delante de un vendedor que los va a cotizar es el peor fallo
    // que puede tener este producto. Una cuenta sin credenciales queda AUSENTE, no simulada.
    const factory = factoryWith(() =>
      Promise.resolve(resolved({ credentials: {}, config: { mock: true } })),
    );
    await expect(factory.forTenant('t1')).rejects.toThrow();
  });

  it('con las tres credenciales completas el adapter se construye', async () => {
    const factory = factoryWith(() => Promise.resolve(resolved()));
    await expect(factory.forTenant('t1')).resolves.toBeDefined();
  });
});

/**
 * La contraseña se lee SÓLO del blob cifrado.
 *
 * `toConfig` lo promete en un comentario y hasta ahora nada lo sujetaba: añadirle
 * `?? str(g['password'])` —igual que ya tienen `epr` y `homePcc`— dejaba la suite entera en
 * verde. Con eso, una cuenta cargada por API podía guardar la contraseña de la oficina en un
 * JSONB en claro y encima funcionar, que es lo que convierte el atajo en permanente.
 *
 * Estos dos tests son el mutante: con la lectura desde `config` añadida, el primero deja de
 * lanzar y el segundo deja de nombrar `password`.
 */
describe('SabreProviderFactory — la contraseña no se lee de `config`', () => {
  const soloEnConfig = () =>
    factoryWith(() =>
      Promise.resolve(
        resolved({ credentials: { epr: EPR, homePcc: HOME_PCC }, config: { password: PASSWORD } }),
      ),
    );

  it('una contraseña puesta en `config` NO completa la cuenta: el proveedor sigue ausente', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(soloEnConfig().forTenant('t1')).rejects.toThrow(NotFoundException);
    warn.mockRestore();
  });

  it('y el motivo sigue siendo que falta `password`, sin hacer eco de su valor', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const err = await soloEnConfig()
      .forTenant('t1')
      .catch((e: unknown) => e);
    warn.mockRestore();

    const texto = err instanceof Error ? err.message : String(err);
    expect(texto).toContain('password');
    expect(texto).not.toContain(PASSWORD);
  });
});

describe('SabreProviderFactory — entorno', () => {
  const llamadas: string[] = [];

  beforeEach(() => {
    llamadas.length = 0;
    vi.stubGlobal('fetch', (input: unknown) => {
      llamadas.push(String(input));
      // 400 => CLIENT_BUG => NO_RETRY: una sola llamada, sin backoff, test instantáneo.
      return Promise.resolve(new Response('{"error":"invalid_request"}', { status: 400 }));
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  async function primeraUrl(config: Record<string, unknown>): Promise<string> {
    const factory = factoryWith(() => Promise.resolve(resolved({ config })));
    const adapter = await factory.forTenant('t1');
    await adapter
      .search(
        {
          origin: 'BOG',
          destination: 'LIM',
          departureDate: '2026-12-01',
          paxCount: { adults: 1, children: 0, infants: 0 },
          currency: 'USD',
        },
        { tenantId: 't1' },
      )
      .catch(() => undefined);
    return llamadas[0] ?? '';
  }

  it('una cuenta sin `environment` sale a CERT, nunca a producción', async () => {
    expect(await primeraUrl({})).toContain('https://api.cert.platform.sabre.com');
  });

  it('sólo `environment: "prod"` explícito sale a producción', async () => {
    expect(await primeraUrl({ environment: 'prod' })).toContain('https://api.platform.sabre.com/');
  });

  it('un `environment` desconocido cae a CERT en vez de a producción', async () => {
    expect(await primeraUrl({ environment: 'produccion' })).toContain('api.cert.platform.sabre');
  });
});

describe('SabreProviderFactory — la cuenta declara si es de pruebas', () => {
  async function entornoDe(config: Record<string, unknown>): Promise<string | undefined> {
    const factory = factoryWith(() => Promise.resolve(resolved({ config })));
    return (await factory.resolveForTenant('t1')).providerEnvironment;
  }

  it('CERT (sin `environment`) es una cuenta de pruebas: sus tarifas salen marcadas', async () => {
    expect(await entornoDe({})).toBe('test');
  });

  it('un `environment` desconocido, igual que CERT: de pruebas, nunca real', async () => {
    expect(await entornoDe({ environment: 'produccion' })).toBe('test');
    expect(await entornoDe({ environment: 'cert' })).toBe('test');
  });

  it('sólo `prod` explícito es una cuenta real', async () => {
    expect(await entornoDe({ environment: 'prod' })).toBe('live');
  });

  it('el adapter cacheado sale con el mismo entorno que el recién construido', async () => {
    const factory = factoryWith(() => Promise.resolve(resolved()));

    const primera = await factory.resolveForTenant('t1');
    const segunda = await factory.resolveForTenant('t1');

    expect(segunda.adapter).toBe(primera.adapter);
    expect([primera.providerEnvironment, segunda.providerEnvironment]).toEqual(['test', 'test']);
  });

  it('el registry lo entrega a la búsqueda y a la venta', async () => {
    const registry = new FlightProviderRegistry([factoryWith(() => Promise.resolve(resolved()))], {
      decisionFor: () => Promise.resolve(ENCENDIDO),
    });

    const { active } = await registry.forTenant('t1');
    expect(active.map((p) => p.environment)).toEqual(['test']);
    expect((await registry.byCodeForOffer('t1', SABRE_PROVIDER_CODE)).environment).toBe('test');
  });
});

/**
 * Revisión de SAB-10: «de pruebas» apaga la retención de cartera de la red, y lo declaraba
 * `config.environment` aunque el host se sobrescribiera aparte. Un dueño de cuenta podía marcar
 * CERT un host de producción y vender sin retener. El entorno sale de los hosts resueltos, y una
 * cuenta que se declara CERT con hosts que no lo son NO vende: ni como de pruebas (no retendría) ni
 * como real (una cuenta CERT con un host que no reconocemos perdería la marca de prueba, retendría
 * cartera por reservas que no se facturan y avisaría a pasajeros de un PNR falso).
 */
describe('SabreProviderFactory — el entorno sale de los hosts, no de lo que declara la cuenta', () => {
  afterEach(() => vi.restoreAllMocks());

  function factoryDe(config: Record<string, unknown>): SabreProviderFactory {
    return factoryWith(() => Promise.resolve(resolved({ config })));
  }

  async function entornoDe(config: Record<string, unknown>): Promise<string | undefined> {
    return (await factoryDe(config).resolveForTenant('t1')).providerEnvironment;
  }

  it.each([
    [
      'marcada CERT con el host REST de producción',
      { environment: 'cert', host: SABRE_HOSTS.prod.rest },
    ],
    [
      'sin entorno declarado (CERT) y con el SOAP de producción',
      { soapHost: SABRE_HOSTS.prod.soap },
    ],
    [
      'marcada CERT con un host que no es de Sabre',
      { environment: 'cert', host: 'https://proxy.agencia.test' },
    ],
    [
      'con un entorno ilegible y el host de producción',
      { environment: 'PROD', host: SABRE_HOSTS.prod.rest },
    ],
  ])('%s: no vende, ni de pruebas ni de producción', async (_caso, config) => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const err = await factoryDe(config)
      .resolveForTenant('t1')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderAccountNotAllowedError);
    expect((err as ProviderAccountNotAllowedError).detail).toBe(SABRE_ENVIRONMENT_MISMATCH_DETAIL);
  });

  it('marcada CERT con el host histórico de CERT (*.cert.havail.sabre.com): vende de pruebas', async () => {
    expect(
      await entornoDe({
        environment: 'cert',
        host: 'https://api-crt.cert.havail.sabre.com',
        soapHost: 'https://sws-crt.cert.havail.sabre.com',
      }),
    ).toBe('test');
  });

  it('lo dice en `error`, con la cuenta y el dueño, sin hosts ni credenciales', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await factoryDe({ environment: 'cert', host: SABRE_HOSTS.prod.rest })
      .resolveForTenant('t1')
      .catch(() => undefined);
    const texto = error.mock.calls.map((call) => String(call[0])).join('\n');
    expect(texto).toContain("la cuenta de Sabre acc-sabre-1 de owner-1 declara 'cert'");
    expect(texto).toContain('NO se vende');
    expect(texto).not.toContain(PASSWORD);
    expect(texto).not.toContain(EPR);
    expect(texto).not.toContain('api.platform');
  });

  it('el registry la deja fuera de la búsqueda con el motivo, y la venta no la usa', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const registry = new FlightProviderRegistry(
      [factoryDe({ environment: 'cert', host: SABRE_HOSTS.prod.rest })],
      { decisionFor: () => Promise.resolve(ENCENDIDO) },
    );
    const { active, unavailable } = await registry.forTenant('t1');
    expect(active).toEqual([]);
    expect(unavailable).toEqual([
      {
        code: SABRE_PROVIDER_CODE,
        reason: 'no-credentials',
        detail: SABRE_ENVIRONMENT_MISMATCH_DETAIL,
      },
    ]);
    await expect(registry.byCodeForOffer('t1', SABRE_PROVIDER_CODE)).rejects.toBeInstanceOf(
      ProviderNotAvailableError,
    );
  });

  it('la post-venta de lo ya reservado con esa cuenta sigue: cancelar no depende del entorno', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const creds = {
      resolve: () => Promise.reject(new Error('la post-venta no pide la vigente')),
      resolveForOrder: () =>
        Promise.resolve(resolved({ config: { environment: 'cert', host: SABRE_HOSTS.prod.rest } })),
    };
    const factory = new SabreProviderFactory(creds as unknown as ProviderCredentialsService);
    const account = await factory.resolveForOrder('t1', 'orden-1');
    expect(account.accountId).toBe('acc-sabre-1');
    expect(warn.mock.calls.map((call) => String(call[0])).join('\n')).toContain('sólo post-venta');
  });

  it('declarada producción con los hosts de CERT es de pruebas: ahí no se emite ni se factura', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    expect(
      await entornoDe({
        environment: 'prod',
        host: SABRE_HOSTS.cert.rest,
        soapHost: SABRE_HOSTS.cert.soap,
      }),
    ).toBe('test');
  });

  it('la cuenta CERT de siempre sigue siendo de pruebas, sin aviso ni error', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    expect(await entornoDe({ environment: 'cert', host: SABRE_HOSTS.cert.rest })).toBe('test');
    expect(await entornoDe({ environment: 'cert' })).toBe('test');
    expect(await entornoDe({})).toBe('test');
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('producción con sus hosts, o con un host propio, es real', async () => {
    expect(await entornoDe({ environment: 'prod' })).toBe('live');
    expect(await entornoDe({ environment: 'prod', host: 'https://proxy.agencia.test' })).toBe(
      'live',
    );
  });

  it('la config del ACL lleva el entorno derivado: es lo que mira el arnés de certificación', () => {
    const factory = factoryWith(() => Promise.reject(new Error('no se usa')));
    const cfg = factory.configFor(
      resolved({ config: { environment: 'cert', host: SABRE_HOSTS.prod.rest } }),
    );
    expect(cfg).toMatchObject({ environment: 'prod', host: SABRE_HOSTS.prod.rest });
  });
});

describe('SabreProviderFactory — shopOptions por cuenta', () => {
  it('sin configuración aplica single, dos rondas de escalera, MFPI apagado y sin NDC', () => {
    const parsed = sabreShopOptionsFromAccountConfig({});
    expect(parsed.invalidFields).toEqual([]);
    expect(parsed.options).toMatchObject({
      brandedFares: 'single',
      brandLadderRounds: 2,
      upsellLimit: 3,
      multipleFares: 'off',
      ndcContent: false,
    });
  });

  it('convierte los valores del formulario y conserva las cinco palancas', () => {
    const parsed = sabreShopOptionsFromAccountConfig({
      brandedFares: 'upsell',
      brandLadderRounds: '2',
      upsellLimit: '5',
      multipleFares: 'with-baggage',
      ndcContent: 'true',
    });
    expect(parsed.invalidFields).toEqual([]);
    expect(parsed.options).toMatchObject({
      brandedFares: 'upsell',
      brandLadderRounds: 2,
      upsellLimit: 5,
      multipleFares: 'with-baggage',
      ndcContent: true,
    });
  });

  it.each([
    ['el texto "true" del select', 'true', true],
    ['el texto "false" del select', 'false', false],
    ['el texto con espacios del borde', ' true ', true],
    ['un booleano de un POST directo', true, true],
    ['un false de un POST directo', false, false],
  ] as const)('ndcContent acepta %s', (_caso, valor, esperado) => {
    const parsed = sabreShopOptionsFromAccountConfig({ ndcContent: valor });
    expect(parsed.invalidFields).toEqual([]);
    expect(parsed.options.ndcContent).toBe(esperado);
  });

  it.each([['TRUE'], ['1'], ['on'], ['sí'], [1], ['']])(
    'ndcContent=%j no se adivina: cae al conjunto conservador, con NDC apagado',
    (valor) => {
      const parsed = sabreShopOptionsFromAccountConfig({ ndcContent: valor, brandedFares: 'off' });
      expect(parsed.invalidFields).toEqual(['ndcContent']);
      // Conservador ENTERO, no sólo NDC: también vuelve `brandedFares` a su default.
      expect(parsed.options).toMatchObject({ ndcContent: false, brandedFares: 'single' });
    },
  );

  it('una entrada manipulada cae al conjunto conservador y sólo revela nombres de campo', () => {
    const parsed = sabreShopOptionsFromAccountConfig({
      brandedFares: 'todas-siempre',
      brandLadderRounds: '2.5',
      upsellLimit: '-1',
      multipleFares: 'todo',
      ndcContent: 'encendidisimo',
    });
    expect(parsed.invalidFields).toEqual([
      'brandLadderRounds',
      'brandedFares',
      'multipleFares',
      'ndcContent',
      'upsellLimit',
    ]);
    expect(parsed.options).toMatchObject({
      brandedFares: 'single',
      brandLadderRounds: 2,
      upsellLimit: 3,
      multipleFares: 'off',
      ndcContent: false,
    });
    expect(JSON.stringify(parsed)).not.toContain('todas-siempre');
    expect(JSON.stringify(parsed)).not.toContain('encendidisimo');
  });

  /** Busca con la cuenta indicada y devuelve los cuerpos de shop que salieron por `fetch`. */
  async function shopBodiesFor(config: Record<string, unknown>): Promise<string[]> {
    const shopBodies: string[] = [];
    vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => {
      if (String(input).includes('/v2/auth/token')) {
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: 'ATK-DE-PRUEBA', expires_in: 3600 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      if (typeof init?.body === 'string') shopBodies.push(init.body);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            groupedItineraryResponse: { version: '5', messages: [], itineraryGroups: [] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    });

    try {
      const factory = factoryWith(() => Promise.resolve(resolved({ config })));
      const adapter = await factory.forTenant('t1');
      await adapter.search(
        {
          origin: 'BOG',
          destination: 'LIM',
          departureDate: '2026-12-01',
          paxCount: { adults: 1, children: 0, infants: 0 },
          currency: 'USD',
        },
        { tenantId: 't1' },
      );
    } finally {
      vi.unstubAllGlobals();
    }
    return shopBodies;
  }

  it('pasa las opciones parseadas al adapter que construye el request BFM', async () => {
    const [firstRequest = ''] = await shopBodiesFor({
      brandedFares: 'upsell',
      brandLadderRounds: '2',
      upsellLimit: '5',
      multipleFares: 'with-baggage',
      ndcContent: 'true',
    });

    expect(firstRequest).toContain('"SingleBrandedFare":true');
    expect(firstRequest).toContain('"MultipleBrandedFares":true');
    expect(firstRequest).toContain('"UpsellLimit":5');
    expect(firstRequest).toContain('"FlexibleFares"');
    expect(firstRequest).toContain(
      '"DataSources":{"NDC":"Enable","ATPCO":"Enable","LCC":"Disable"}',
    );
  });

  it('una cuenta que no dice nada de NDC no lo pide a Sabre', async () => {
    const bodies = await shopBodiesFor({});

    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      expect(body).toContain('"DataSources":{"NDC":"Disable","ATPCO":"Enable","LCC":"Disable"}');
    }
  });

  it('el "false" del formulario apaga NDC: no lo enciende por ser una cadena no vacía', async () => {
    const bodies = await shopBodiesFor({ ndcContent: 'false' });

    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) expect(body).toContain('"NDC":"Disable"');
  });
});

describe('SabreProviderFactory — alcance real de Sabre', () => {
  it('declara `retrieve` y `cancel`, que son las que sabe hacer', () => {
    const factory = factoryWith(() => Promise.resolve(resolved()));
    expect(factory.capabilities).toEqual({
      retrieve: true,
      cancel: true,
      // `pay` y `reshop` NO son operaciones de este contrato: no es un cableado pendiente.
      // `OrdersController.assertSupports` las rechaza con un mensaje claro.
      pay: false,
      reshop: false,
      // Las maletas y servicios (SAB-20) están cableados y nacen apagados hasta certificarlos.
      services: false,
      addServices: false,
      // La emisión está cableada, pero nace apagada: sin `SABRE_OPERATIONS` no se ofrece.
      issue: false,
      // Igual la anulación y la consulta de condiciones que la acompaña (SAB-09).
      ticketCheck: false,
      void: false,
      // Y la elección de asiento al reservar (SAB-16), hasta certificarla en CERT (SAB-21).
      seatMap: false,
      // Y corregir los datos de los pasajeros (SAB-25), hasta certificar modifyBooking en CERT.
      modify: false,
    });
  });

  it('`retrieve` en true no es cosmético: es lo que permite CERRAR una creación verificándola', () => {
    // El saga de creación consulta esta capacidad antes de gastar la lectura de cierre. Con
    // `retrieve: false`, `planVerification` escala TODA creación de Sabre en vez de cerrarla.
    const factory = factoryWith(() => Promise.resolve(resolved()));
    expect(factory.capabilities.retrieve).toBe(true);
  });

  it('arranca en `always`: cotiza por defecto cuando la cuenta está activa', () => {
    const factory = factoryWith(() => Promise.resolve(resolved()));
    expect(factory.defaultCallPolicy).toBe('always');
  });

  it.each([
    [
      'cancelBnplOrder',
      (a: Awaited<ReturnType<SabreProviderFactory['forTenant']>>) =>
        a.cancelBnplOrder('X', { tenantId: 't1' }),
    ],
    [
      'payOrder',
      (a: Awaited<ReturnType<SabreProviderFactory['forTenant']>>) =>
        a.payOrder({} as never, { tenantId: 't1' }),
    ],
    [
      'listServices',
      (a: Awaited<ReturnType<SabreProviderFactory['forTenant']>>) =>
        a.listServices({} as never, { tenantId: 't1' }),
    ],
    [
      'reshopWithTickets',
      (a: Awaited<ReturnType<SabreProviderFactory['forTenant']>>) =>
        a.reshopWithTickets({} as never, { tenantId: 't1' }),
    ],
  ])(
    '%s sigue fallando ruidosamente: no es una operación de este contrato',
    async (_nombre, invocar) => {
      const factory = factoryWith(() => Promise.resolve(resolved()));
      const adapter = await factory.forTenant('t1');
      await expect(invocar(adapter)).rejects.toThrow(SabreOperationNotSupportedError);
    },
  );
});

/**
 * El CABLEADO de price/create/get/cancel, probado por la puerta pública del factory.
 *
 * Ninguno de estos tests toca la red, y no por comodidad: cada operación del ACL VALIDA su
 * entrada antes de armar la petición, así que una entrada inválida produce el error tipado del
 * módulo correspondiente **antes** de que exista una llamada HTTP. Eso es justo lo que hace de
 * estos tests una sonda del cableado y no una tautología: un adapter que siguiera rechazando con
 * `SabreOperationNotSupportedError` —el estado anterior a esta tanda— no podría producir un
 * `SabrePriceRequestError` ni un `SabreGetBookingBuildError` ni de casualidad.
 *
 * Es la sonda de comportamiento que exige la regla 2: si alguien revierte el cableado, estos
 * cuatro se ponen rojos; si no lo revierte, ninguno lo hace.
 */
describe('SabreProviderFactory — price/create/get/cancel están CABLEADOS al ACL', () => {
  const ctx = { tenantId: 't1' };

  async function adapterReal(): Promise<Awaited<ReturnType<SabreProviderFactory['forTenant']>>> {
    return factoryWith(() => Promise.resolve(resolved())).forTenant('t1');
  }

  it('priceOffer llega al builder de price: una oferta sin ids de offerItem lo dice', async () => {
    const adapter = await adapterReal();
    const offer = { provider: { name: 'sabre', source: 'NDC', raw: {} } } as never;

    await expect(adapter.priceOffer(offer, {} as never, ctx)).rejects.toBeInstanceOf(
      SabrePriceRequestError,
    );
  });

  it('ATPCO llega a Flight Check: una oferta sin itinerario falla en su builder local', async () => {
    const adapter = await adapterReal();
    const offer = {
      tenantId: 't1',
      provider: { name: 'sabre', source: 'ATPCO', raw: {} },
    } as never;

    await expect(adapter.priceOffer(offer, {} as never, ctx)).rejects.toBeInstanceOf(
      SabreFlightCheckRequestError,
    );
  });

  it('createOrder llega al builder de createBooking: una oferta sin nada reservable lo dice', async () => {
    const adapter = await adapterReal();
    const request = {
      offer: { provider: { name: 'sabre', raw: {} }, itineraries: [] },
      criteria: {},
      passengers: [],
      contactInfo: { email: 'a@b.test', phone: '+573000000000' },
    } as never;

    // «No salió a la red» es un contrato del PUERTO, no de Sabre: el saga lo lee para liberar la
    // cotización en vez de bloquearla como resultado incierto. La causa de Sabre viaja dentro.
    const thrown = await adapter.createOrder(request, ctx).catch((err: unknown) => err);
    expect(thrown).toBeInstanceOf(OrderCreateNotSentError);
    expect((thrown as Error).cause).toBeInstanceOf(SabreOrderCreateInputError);
  });

  it('retrieveForDisplay llega al builder de getBooking: un localizador inválido lo dice', async () => {
    const adapter = await adapterReal();
    // `X` no cumple `^[A-Z0-9]{6,}$`: el builder lo rechaza sin salir a la red.
    await expect(adapter.retrieveForDisplay('X', ctx)).rejects.toBeInstanceOf(
      SabreGetBookingBuildError,
    );
  });

  it('cancelOrder empieza por la LECTURA, y por eso rechaza igual el localizador inválido', async () => {
    const adapter = await adapterReal();
    await expect(adapter.cancelOrder('X', ctx)).rejects.toBeInstanceOf(SabreGetBookingBuildError);
  });

  it('expone los puertos auditados que el saga necesita para el `domain_event`', async () => {
    const adapter = await adapterReal();
    expect(supportsAuditedCreate(adapter)).toBe(true);
    expect(supportsAuditedCancel(adapter)).toBe(true);
  });
});

/**
 * El plazo de emisión de una lectura lleva la zona de la oficina de la cuenta (SAB-14): Sabre da la
 * fecha y la hora del PCC sin zona, y sin ella la post-venta no puede avisar antes de que venza.
 */
describe('SabreFlightProviderAdapter — la zona de la oficina en el plazo de la lectura', () => {
  const ctx = { tenantId: 't1' };
  const lectura = (ticketingDeadline?: {
    date: string;
    time?: string;
    zone: 'UTC' | 'PROVIDER_LOCAL';
  }) => ({
    found: true,
    airlineLocators: [],
    warnings: [],
    ...(ticketingDeadline === undefined ? {} : { ticketingDeadline }),
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('withOfficeTimeZone pega la zona sólo a un plazo en la hora de la oficina', () => {
    expect(
      withOfficeTimeZone(
        lectura({ date: '2026-10-20', time: '18:00', zone: 'PROVIDER_LOCAL' }),
        'America/Lima',
      ).ticketingDeadline,
    ).toEqual({
      date: '2026-10-20',
      time: '18:00',
      zone: 'PROVIDER_LOCAL',
      timeZone: 'America/Lima',
    });
    // Un plazo UTC ya tiene instante; una lectura sin plazo no gana uno.
    const utc = lectura({ date: '2026-10-20', time: '18:00', zone: 'UTC' });
    expect(withOfficeTimeZone(utc, 'America/Lima')).toBe(utc);
    const sinPlazo = lectura();
    expect(withOfficeTimeZone(sinPlazo, 'America/Lima')).toBe(sinPlazo);
    // Una zona que el motor no conoce no se pega.
    const local = lectura({ date: '2026-10-20', zone: 'PROVIDER_LOCAL' });
    expect(withOfficeTimeZone(local, 'Marte/Olympus')).toBe(local);
  });

  it('la lectura sale con la zona que declara la cuenta, o con la de por defecto', async () => {
    vi.spyOn(SabreOrderManageAdapter.prototype, 'retrieveForDisplay').mockResolvedValue(
      lectura({ date: '2026-10-20', time: '18:00', zone: 'PROVIDER_LOCAL' }),
    );

    const lima = await factoryWith(() =>
      Promise.resolve(resolved({ config: { pccTimeZone: 'America/Lima' } })),
    ).forTenant('t1');
    expect((await lima.retrieveForDisplay('ABC123', ctx)).ticketingDeadline).toEqual({
      date: '2026-10-20',
      time: '18:00',
      zone: 'PROVIDER_LOCAL',
      timeZone: 'America/Lima',
    });

    // Sin zona declarada, la de la cuenta por defecto: la misma con que se pidió el plazo.
    const porDefecto = await factoryWith(() => Promise.resolve(resolved())).forTenant('t1');
    expect((await porDefecto.retrieveForDisplay('ABC123', ctx)).ticketingDeadline?.timeZone).toBe(
      'America/Bogota',
    );
  });
});

describe('SabreOfferRevalidationRouter — carril por fuente', () => {
  const result = { offer: {} as never, priceChanged: false, warnings: [] };
  const criteria = {} as never;
  const ctx = { tenantId: 't1' };

  it('NDC conserva Offer Price', async () => {
    const ndc = { priceOffer: vi.fn(() => Promise.resolve(result)) };
    const atpco = { priceOffer: vi.fn(() => Promise.resolve(result)) };
    const router = new SabreOfferRevalidationRouter(ndc, atpco);
    const offer = { provider: { source: 'NDC' } } as never;

    await router.priceOffer(offer, criteria, ctx);

    expect(ndc.priceOffer).toHaveBeenCalledOnce();
    expect(atpco.priceOffer).not.toHaveBeenCalled();
  });

  it.each(['ATPCO', undefined])('%s usa Flight Check payload-based', async (source) => {
    const ndc = { priceOffer: vi.fn(() => Promise.resolve(result)) };
    const atpco = { priceOffer: vi.fn(() => Promise.resolve(result)) };
    const router = new SabreOfferRevalidationRouter(ndc, atpco);
    const offer = { provider: { source } } as never;

    await router.priceOffer(offer, criteria, ctx);

    expect(atpco.priceOffer).toHaveBeenCalledOnce();
    expect(ndc.priceOffer).not.toHaveBeenCalled();
  });

  it('LCC falla de forma soportada y nunca se envía al contrato ATPCO de Flight Check', async () => {
    const ndc = { priceOffer: vi.fn(() => Promise.resolve(result)) };
    const atpco = { priceOffer: vi.fn(() => Promise.resolve(result)) };
    const router = new SabreOfferRevalidationRouter(ndc, atpco);
    const offer = { provider: { source: 'LCC' } } as never;

    await expect(router.priceOffer(offer, criteria, ctx)).rejects.toMatchObject({
      name: 'SabreOperationNotSupportedError',
      operation: 'revalidar una oferta LCC con Flight Check',
    });
    expect(ndc.priceOffer).not.toHaveBeenCalled();
    expect(atpco.priceOffer).not.toHaveBeenCalled();
  });
});

/**
 * Una cuenta en mock DECLARADO busca, pero NO reserva.
 *
 * Las fixtures tienen la misma forma canónica que las tarifas reales —ése es el punto— así que
 * nada en la pantalla del vendedor distingue un precio inventado de uno de verdad. Reservar
 * contra uno de esos precios produce un PNR que no existe.
 */
describe('SabreProviderFactory — mock declarado no reserva', () => {
  const ctx = { tenantId: 't1' };

  /** Cuenta con `mock: true` y SIN credenciales: es la única forma declarada de correr en mock. */
  function mockResolved(): ResolvedProviderAccount {
    return resolved({ credentials: {}, config: { mock: true } });
  }

  it.each([
    [
      'priceOffer',
      (a: Awaited<ReturnType<SabreProviderFactory['forTenant']>>) =>
        a.priceOffer({} as never, {} as never, ctx),
    ],
    [
      'createOrder',
      (a: Awaited<ReturnType<SabreProviderFactory['forTenant']>>) =>
        a.createOrder({} as never, ctx),
    ],
    [
      'retrieveForDisplay',
      (a: Awaited<ReturnType<SabreProviderFactory['forTenant']>>) =>
        a.retrieveForDisplay('ABC123', ctx),
    ],
    [
      'cancelOrder',
      (a: Awaited<ReturnType<SabreProviderFactory['forTenant']>>) => a.cancelOrder('ABC123', ctx),
    ],
  ])(
    '%s ya no puede ejecutarse contra fixtures: la cuenta sin credenciales no resuelve',
    async (_n, invocar) => {
      void invocar;
      const factory = factoryWith(() => Promise.resolve(mockResolved()));
      await expect(factory.forTenant('t1')).rejects.toThrow();
    },
  );
});

describe('SabreProviderFactory — humanizeError no hace eco del proveedor', () => {
  it('un cuerpo con datos del pasajero no aparece en el mensaje del vendedor', () => {
    const factory = factoryWith(() => Promise.resolve(resolved()));
    const err = new SabreApiError(
      403,
      JSON.stringify({ message: 'passport AB1234567 rejected for CARDOSO/MARIA' }),
      '/v5/offers/shop',
    );
    const mensaje = factory.humanizeError(err);
    expect(mensaje).not.toContain('AB1234567');
    expect(mensaje).not.toContain('CARDOSO');
    expect(mensaje).toContain('PCC');
  });
});

/*
 * ─────────────────────────────────────────────────────────────────────────────
 * Lo que el factory INYECTA: logger, cliente compartido y las dos mitades de la cuenta
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Por el adapter que devuelve el factory y con `fetch` global interceptado: es exactamente lo que
 * corre en producción. Sabre no se llama — cada ruta tiene su respuesta escrita en el test, con la
 * forma del contrato.
 */

const PNR = 'QWERTY';
const PII = {
  givenName: 'MARIA',
  surname: 'QUISPE',
  birthdate: '1990-05-14',
  document: 'AB1234567',
  email: 'maria.quispe@example.com',
  phone: '+51 (1) 555-0142',
} as const;

const RUTA_TOKEN = '/v2/auth/token';
const RUTA_SHOP = '/v5/offers/shop';
const RUTA_CREATE = '/v1/trip/orders/createBooking';
const RUTA_GET = '/v1/trip/orders/getBooking';
const RUTA_CANCEL = '/v1/trip/orders/cancelBooking';

function respuesta(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );
}

function tokenOk(): Promise<Response> {
  return respuesta({ access_token: 'ATK-DE-PRUEBA', expires_in: 3600 });
}

/** Oferta ATPCO con itinerario: el carril que `createBooking` reconstruye como `flightDetails`. */
function ofertaAtpco(): Offer {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    tenantId: 't1',
    products: ['flight'],
    provider: { name: 'sabre', offerRef: 'shop-ref', source: 'ATPCO', raw: {} },
    total: { amountMinor: 23780, currency: 'USD' },
    baseFare: { amountMinor: 19348, currency: 'USD' },
    taxes: { amountMinor: 4432, currency: 'USD' },
    itineraries: [
      {
        segments: [
          {
            carrier: 'AA',
            flightNumber: '76',
            origin: 'JFK',
            destination: 'SFO',
            departureAt: '2026-12-11T06:00:00-05:00',
            arrivalAt: '2026-12-11T09:43:00-08:00',
            durationMinutes: 403,
            cabin: 'economy',
            bookingClass: 'B',
          },
        ],
        totalDurationMinutes: 403,
        stops: 0,
      },
    ],
    fetchedAt: '2026-10-11T11:30:00.000Z',
    expiresAt: '2026-10-11T11:31:30.000Z',
    expiresAtSource: 'platform-policy',
  };
}

function pedidoDeReserva(): OrderCreateRequest {
  return {
    offer: ofertaAtpco(),
    criteria: {
      origin: 'JFK',
      destination: 'SFO',
      departureDate: '2026-12-11',
      paxCount: { adults: 1, children: 0, infants: 0 },
      currency: 'USD',
    },
    passengers: [
      {
        paxId: 'PAX-1',
        requestedTravelerIndex: 0,
        paxType: 'ADT',
        title: 'Mrs',
        givenName: PII.givenName,
        surname: PII.surname,
        birthdate: PII.birthdate,
        gender: 'F',
        citizenshipCountryCode: 'PE',
        identityDoc: {
          type: 'P',
          number: PII.document,
          issuingCountryCode: 'PE',
          expiryDate: '2030-01-31',
        },
      },
    ],
    contactInfo: { email: PII.email, phone: PII.phone },
  };
}

/**
 * Las líneas que llegan al `Logger` de Nest, en el formato `mensaje {meta}` de `loggerPort`, en los
 * niveles que PRODUCCIÓN conserva: `main.ts` arranca Nest con `['log', 'warn', 'error']`. `debug`
 * se silencia sin capturarse, porque contarlo daba por emitida una traza que en producción se
 * descarta (así pasó con el éxito de createBooking, getBooking y cancelBooking).
 */
function capturarLog(): string[] {
  const lineas: string[] = [];
  const capturar = (...args: unknown[]): void => {
    lineas.push(String(args[0]));
  };
  vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'log').mockImplementation(capturar);
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(capturar);
  vi.spyOn(Logger.prototype, 'error').mockImplementation(capturar);
  return lineas;
}

function metaDe(lineas: readonly string[], mensaje: string): Record<string, unknown> {
  const linea = lineas.find((l) => l.startsWith(`${mensaje} `));
  if (linea === undefined) throw new Error(`no se emitió ${mensaje}: [${lineas.join(' | ')}]`);
  return JSON.parse(linea.slice(mensaje.length + 1)) as Record<string, unknown>;
}

/**
 * «Sólo códigos y conteos», como propiedad y no como lista de claves: números, booleanos y
 * cadenas de vocabulario cerrado (sin espacios, sin `@`, sin `+`), a cualquier profundidad. Un
 * nombre, un correo o un teléfono no caben en esa forma. La marca de redacción se admite: es lo que
 * `redactMeta` deja donde una clave lo manda tapar (`withTargetPcc` cae por el fragmento `pcc`).
 */
function soloCodigosYConteos(valor: unknown, ruta = 'meta'): string[] {
  if (valor === null || valor === undefined) return [];
  if (typeof valor === 'number' || typeof valor === 'boolean') return [];
  if (typeof valor === 'string') {
    return valor === REDACTED || /^[A-Za-z0-9_.:/-]{0,80}$/.test(valor) ? [] : [`${ruta}=${valor}`];
  }
  if (Array.isArray(valor)) return valor.flatMap((v, i) => soloCodigosYConteos(v, `${ruta}.${i}`));
  if (typeof valor === 'object') {
    return Object.entries(valor as Record<string, unknown>).flatMap(([k, v]) =>
      soloCodigosYConteos(v, `${ruta}.${k}`),
    );
  }
  return [`${ruta}: tipo ${typeof valor}`];
}

describe('SabreProviderFactory — las trazas de una reserva llegan al log de producción', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function rutasDeReserva(): void {
    vi.stubGlobal('fetch', (input: unknown) => {
      const ruta = new URL(String(input)).pathname;
      switch (ruta) {
        case RUTA_TOKEN:
          return tokenOk();
        case RUTA_CREATE:
          return respuesta({
            timestamp: '2026-10-11T12:00:00',
            confirmationId: PNR,
            booking: {
              bookingId: PNR,
              flights: [{ itemId: '1', flightStatusCode: 'HK', flightStatusName: 'Confirmed' }],
            },
          });
        case RUTA_GET:
          return respuesta({
            bookingId: PNR,
            isCancelable: true,
            isTicketed: false,
            flights: [
              {
                itemId: '1',
                confirmationId: 'AB123',
                airlineCode: 'AA',
                sourceType: 'ATPCO',
                flightStatusCode: 'HK',
                flightStatusName: 'Confirmed',
              },
            ],
            travelers: [{ givenName: PII.givenName, surname: PII.surname }],
          });
        case RUTA_CANCEL:
          return respuesta({ timestamp: '2026-10-11T12:00:02' });
        default:
          throw new Error(`el ACL llamó a ${ruta}, que este test no preparó`);
      }
    });
  }

  it('createBooking, getBooking y cancelBooking se emiten, y sólo con códigos y conteos', async () => {
    rutasDeReserva();
    const lineas = capturarLog();
    const adapter = await factoryWith(() => Promise.resolve(resolved())).forTenant('t1');
    if (!supportsAuditedCreate(adapter) || !supportsAuditedCancel(adapter)) {
      throw new Error('el adapter de Sabre perdió los puertos auditados');
    }
    const ctx = { tenantId: 't1', requestId: 'req-traza' };

    await adapter.createOrderAudited(pedidoDeReserva(), ctx);
    await adapter.cancelOrderAudited(PNR, ctx);

    const creacion = metaDe(lineas, 'sabre.createBooking');
    expect(creacion).toMatchObject({
      provider: 'sabre',
      outcome: 'CONFIRMED',
      items: 1,
      issues: 0,
    });
    const lectura = metaDe(lineas, 'sabre.getBooking');
    expect(lectura).toMatchObject({ provider: 'sabre', withSurnameCheck: false, items: 1 });
    const cancelacion = metaDe(lineas, 'sabre.cancelBooking');
    expect(cancelacion).toMatchObject({
      provider: 'sabre',
      cancelAll: true,
      ticketCheckPerformed: false,
      outcome: expect.any(String) as unknown,
    });

    for (const meta of [creacion, lectura, cancelacion]) {
      expect(soloCodigosYConteos(meta)).toEqual([]);
    }
    // Y barrido sobre TODO lo que llegó al log, no sólo esas tres líneas.
    const volcado = lineas.join('\n');
    for (const prohibido of [
      PNR,
      ...Object.values(PII),
      EPR,
      PASSWORD,
      HOME_PCC,
      'ATK-DE-PRUEBA',
    ]) {
      expect(volcado, `el log publicó ${prohibido}`).not.toContain(prohibido);
    }
  });
});

describe('SabreProviderFactory — política de emisión por cuenta', () => {
  it('sin configuración: con plazo, 2 h de margen, CASH y la hora de Bogotá', () => {
    const parsed = sabreTicketingSettingsFromAccountConfig({});
    expect(parsed.invalidFields).toEqual([]);
    expect(parsed.settings).toEqual({
      policy: 'TICKETING_TIME_LIMIT',
      leadHours: 2,
      formOfPayment: 'CASH',
      pccTimeZone: 'America/Bogota',
    });
  });

  it('convierte los valores del formulario a la configuración del ACL', () => {
    const parsed = sabreTicketingSettingsFromAccountConfig({
      ticketingPolicy: 'FUTURE_TICKETING',
      ticketingLeadHours: '6',
      ticketingFormOfPayment: 'ON_ACCOUNT',
      pccTimeZone: 'America/Lima',
    });
    expect(parsed.invalidFields).toEqual([]);
    expect(parsed.settings).toEqual({
      policy: 'FUTURE_TICKETING',
      leadHours: 6,
      formOfPayment: 'ON_ACCOUNT',
      pccTimeZone: 'America/Lima',
    });
  });

  it('el código de ON_ACCOUNT se lee, y uno con forma de tarjeta se descarta', () => {
    const read = (ticketingAccountCode: string) =>
      sabreTicketingSettingsFromAccountConfig({
        ticketingFormOfPayment: 'ON_ACCOUNT',
        ticketingAccountCode,
      });
    expect(read('CA/NOREF').settings.customPaymentCode).toBe('CA/NOREF');
    const card = read('4111111111111111');
    expect(card.invalidFields).toEqual(['ticketingAccountCode']);
    expect(card.settings).toMatchObject({ formOfPayment: 'ON_ACCOUNT' });
    expect(card.settings.customPaymentCode).toBeUndefined();
  });

  it('no se guarda una cuenta ON_ACCOUNT sin su código', () => {
    const issues = (config: Record<string, unknown>) =>
      providerSpecFor('sabre')!.accountIssues!({ credentials: {}, config }).map((i) => i.path[1]);
    expect(issues({ ticketingFormOfPayment: 'ON_ACCOUNT' })).toEqual(['ticketingAccountCode']);
    expect(issues({ ticketingAccountCode: '4111111111111111' })).toEqual(['ticketingAccountCode']);
    expect(
      issues({ ticketingFormOfPayment: 'ON_ACCOUNT', ticketingAccountCode: 'CA/NOREF' }),
    ).toEqual([]);
  });

  it('cada valor inválido vuelve a SU default y sólo se nombra el campo', () => {
    const parsed = sabreTicketingSettingsFromAccountConfig({
      ticketingPolicy: 'FUTURE_TICKETING',
      ticketingLeadHours: '2.5',
      ticketingFormOfPayment: 'PAYMENTCARD',
      pccTimeZone: 'Marte/Base_Alfa',
    });
    expect(parsed.invalidFields).toEqual([
      'pccTimeZone',
      'ticketingFormOfPayment',
      'ticketingLeadHours',
    ]);
    // La política válida se conserva: un margen mal escrito no devuelve la cuenta a «con plazo».
    expect(parsed.settings).toEqual({
      policy: 'FUTURE_TICKETING',
      leadHours: 2,
      formOfPayment: 'CASH',
      pccTimeZone: 'America/Bogota',
    });
    expect(JSON.stringify(parsed)).not.toContain('PAYMENTCARD');
    expect(JSON.stringify(parsed)).not.toContain('Marte');
  });

  it.each([['-1'], ['73'], ['dos'], [''], [2.5], [true]])(
    'ticketingLeadHours=%j no se adivina: vuelve a 2 h',
    (valor) => {
      const parsed = sabreTicketingSettingsFromAccountConfig({ ticketingLeadHours: valor });
      expect(parsed.invalidFields).toEqual(['ticketingLeadHours']);
      expect(parsed.settings.leadHours).toBe(2);
    },
  );

  it.each([['TODAY'], ['ALREADY_TICKETED'], ['future_ticketing']])(
    'ticketingPolicy=%j no es una política que la cuenta pueda elegir',
    (valor) => {
      const parsed = sabreTicketingSettingsFromAccountConfig({ ticketingPolicy: valor });
      expect(parsed.invalidFields).toEqual(['ticketingPolicy']);
      expect(parsed.settings.policy).toBe('TICKETING_TIME_LIMIT');
    },
  );

  /** Reserva por el adapter del factory y devuelve el body de `createBooking` que salió. */
  async function bookingBodyFor(
    account: Partial<ResolvedProviderAccount>,
    audited: boolean,
  ): Promise<{ body: Record<string, unknown>; audit?: Readonly<Record<string, unknown>> }> {
    const bodies: string[] = [];
    vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => {
      const ruta = new URL(String(input)).pathname;
      if (ruta === RUTA_TOKEN) return tokenOk();
      if (ruta !== RUTA_CREATE) throw new Error(`el ACL llamó a ${ruta}, que este test no preparó`);
      if (typeof init?.body === 'string') bodies.push(init.body);
      return respuesta({
        confirmationId: PNR,
        booking: {
          bookingId: PNR,
          flights: [{ itemId: '1', flightStatusCode: 'HK', flightStatusName: 'Confirmed' }],
        },
      });
    });

    const pedido = pedidoDeReserva();
    // Un plazo de Flight Check lejano, para que el cálculo no dependa del día en que corre el test.
    const conPlazo: OrderCreateRequest = {
      ...pedido,
      offer: {
        ...pedido.offer,
        provider: {
          ...pedido.offer.provider,
          raw: { flightCheckPaymentTimeLimit: '2030-01-01T05:00:00.000Z' },
        },
      },
    };
    try {
      const adapter = await factoryWith(() => Promise.resolve(resolved(account))).forTenant('t1');
      const ctx = { tenantId: 't1', requestId: 'req-emision' };
      let audit: Readonly<Record<string, unknown>> | undefined;
      if (audited) {
        if (!supportsAuditedCreate(adapter)) throw new Error('sin creación auditada');
        audit = (await adapter.createOrderAudited(conPlazo, ctx)).audit;
      } else {
        await adapter.createOrder(conPlazo, ctx);
      }
      const [body] = bodies;
      if (body === undefined) throw new Error('createBooking no salió');
      return {
        body: JSON.parse(body) as Record<string, unknown>,
        ...(audit === undefined ? {} : { audit }),
      };
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it.each([
    ['la creación auditada', true],
    ['la creación del puerto', false],
  ] as const)(
    '%s sale con la política de la cuenta y firmada por la plataforma',
    async (_c, auditada) => {
      const { body } = await bookingBodyFor({}, auditada);

      expect(body['receivedFrom']).toBe(SABRE_RECEIVED_FROM);
      expect(body['agency']).toEqual({
        ticketingPolicy: 'TICKETING_TIME_LIMIT',
        // 05:00 UTC menos 2 h = 03:00 UTC = 22:00 del 31 de diciembre en Bogotá.
        ticketingTimeLimitPolicy: {
          airlineCode: 'AA',
          ticketingDate: '2029-12-31',
          ticketingTime: '22:00',
        },
      });
      // D1: la reserva sigue con CASH, nunca con tarjeta.
      expect(body['payment']).toEqual({ formsOfPayment: [{ type: 'CASH' }] });
    },
  );

  describe('rodeo temporal de H-07: reservar a nombre del PCC de emisión', () => {
    const conEmision = { epr: EPR, password: PASSWORD, homePcc: HOME_PCC, ticketingPcc: 'Z9Y8' };

    it.each([
      ['encendido como texto del panel', 'true'],
      ['encendido como booleano', true],
    ] as const)('%s, la reserva sale con targetPcc = oficina de emisión', async (_c, flag) => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { body } = await bookingBodyFor(
        { credentials: conEmision, config: { bookOnTicketingPcc: flag } },
        true,
      );
      expect(body['targetPcc']).toBe('Z9Y8');
    });

    it('apagado, o sin un PCC de emisión distinto, reserva la oficina propia', async () => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      expect((await bookingBodyFor({ credentials: conEmision }, false)).body).not.toHaveProperty(
        'targetPcc',
      );
      expect(
        (await bookingBodyFor({ config: { bookOnTicketingPcc: 'true' } }, false)).body,
      ).not.toHaveProperty('targetPcc');
      expect(
        (
          await bookingBodyFor(
            {
              credentials: { ...conEmision, ticketingPcc: HOME_PCC },
              config: { bookOnTicketingPcc: 'true' },
            },
            false,
          )
        ).body,
      ).not.toHaveProperty('targetPcc');
    });
  });

  it('el margen y la zona de la cuenta llegan al plazo, y el evento cita la política', async () => {
    const { body, audit } = await bookingBodyFor(
      { config: { ticketingLeadHours: '0', pccTimeZone: 'America/Sao_Paulo' } },
      true,
    );

    expect(body['agency']).toMatchObject({
      ticketingTimeLimitPolicy: { ticketingDate: '2030-01-01', ticketingTime: '02:00' },
    });
    expect(audit).toMatchObject({
      ticketingPolicy: 'TICKETING_TIME_LIMIT',
      ticketingDeadlineSource: 'PROVIDER',
    });
  });

  it('emisión futura con PCC de emisión en la cuenta: la reserva queda para esa oficina', async () => {
    const { body, audit } = await bookingBodyFor(
      {
        config: { ticketingPolicy: 'FUTURE_TICKETING' },
        credentials: { epr: EPR, password: PASSWORD, homePcc: HOME_PCC, ticketingPcc: 'T1CK' },
      },
      true,
    );

    expect(body['agency']).toEqual({
      ticketingPolicy: 'FUTURE_TICKETING',
      futureTicketingPolicy: { ticketingPcc: 'T1CK' },
    });
    expect(audit).toMatchObject({ ticketingPolicy: 'FUTURE_TICKETING' });
    // El evento no nombra oficinas.
    expect(JSON.stringify(audit)).not.toContain('T1CK');
  });

  it('una configuración inválida reserva con los defaults y lo avisa sin el valor', async () => {
    const lineas = capturarLog();
    try {
      const { body } = await bookingBodyFor(
        { config: { ticketingLeadHours: '999', ticketingFormOfPayment: 'PAYMENTCARD' } },
        false,
      );
      expect(body['agency']).toMatchObject({ ticketingPolicy: 'TICKETING_TIME_LIMIT' });
      expect(body['payment']).toEqual({ formsOfPayment: [{ type: 'CASH' }] });

      const aviso = lineas.find((l) => l.startsWith('configuración de emisión de Sabre inválida'));
      expect(aviso).toContain('ticketingFormOfPayment');
      expect(aviso).toContain('ticketingLeadHours');
      expect(aviso).not.toContain('999');
      expect(aviso).not.toContain('PAYMENTCARD');
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('SabreProviderFactory — el cupo de concurrencia es de la CUENTA, búsqueda incluida', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** `fetch` global que deja colgadas shop y createBooking hasta que el test las suelta. */
  function colgarRutas(): {
    abiertas: (pcc?: string) => string[];
    soltar: (ruta: string) => void;
    soltarTodo: () => void;
  } {
    const pendientes: Array<{ ruta: string; pcc: string; soltar: () => void }> = [];
    vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => {
      const ruta = new URL(String(input)).pathname;
      if (ruta === RUTA_TOKEN) return tokenOk();
      const pcc = (init?.body as string | undefined)?.includes('"B2C3"') ? 'B2C3' : HOME_PCC;
      return new Promise<Response>((resolve) => {
        pendientes.push({
          ruta,
          pcc,
          // Un 400 cierra la llamada sin reintentos ni segunda búsqueda: lo único que se mide
          // aquí es cuántas hay abiertas a la vez.
          soltar: () => resolve(new Response('{"error":"invalid_request"}', { status: 400 })),
        });
      });
    });
    return {
      abiertas: (pcc) =>
        pendientes.filter((p) => pcc === undefined || p.pcc === pcc).map((p) => p.ruta),
      soltar: (ruta) => {
        const i = pendientes.findIndex((p) => p.ruta === ruta);
        const [p] = pendientes.splice(i, 1);
        p?.soltar();
      },
      soltarTodo: () => {
        for (const p of pendientes.splice(0)) p.soltar();
      },
    };
  }

  async function asentar(): Promise<void> {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  }

  const criterios = {
    origin: 'BOG',
    destination: 'LIM',
    departureDate: '2026-12-01',
    paxCount: { adults: 1, children: 0, infants: 0 },
    currency: 'USD',
  };

  it('cuatro búsquedas salen a la vez, la reserva espera su hueco y otra cuenta no espera', async () => {
    capturarLog();
    const cable = colgarRutas();
    const factory = factoryWith((tenantId) =>
      Promise.resolve(
        tenantId === 't2'
          ? resolved({
              id: 'acc-sabre-2',
              ownerTenantId: 'owner-2',
              credentials: { epr: EPR, password: PASSWORD, homePcc: 'B2C3' },
            })
          : resolved(),
      ),
    );
    const cuenta = await factory.forTenant('t1');
    const otraCuenta = await factory.forTenant('t2');
    const ctx = { tenantId: 't1' };

    const busquedas = [1, 2, 3, 4].map(() => cuenta.search(criterios, ctx).catch(() => undefined));
    await asentar();
    // El fan-out no se serializa: las cuatro del cupo por defecto están en el cable.
    expect(cable.abiertas(HOME_PCC)).toEqual([RUTA_SHOP, RUTA_SHOP, RUTA_SHOP, RUTA_SHOP]);

    // La reserva usa el MISMO cliente: con un cliente propio de la búsqueda saldría ya.
    const reserva = cuenta.createOrder(pedidoDeReserva(), ctx).catch(() => undefined);
    await asentar();
    expect(cable.abiertas(HOME_PCC)).not.toContain(RUTA_CREATE);

    // Otra cuenta tiene su propio cupo.
    const ajena = otraCuenta.search(criterios, { tenantId: 't2' }).catch(() => undefined);
    await asentar();
    expect(cable.abiertas('B2C3')).toEqual([RUTA_SHOP]);

    cable.soltar(RUTA_SHOP);
    await asentar();
    expect(cable.abiertas(HOME_PCC)).toContain(RUTA_CREATE);
    expect(cable.abiertas(HOME_PCC)).toHaveLength(4);

    cable.soltarTodo();
    await Promise.all([...busquedas, reserva, ajena]);
  });

  it('el cupo CONTRACTUAL de la cuenta sale de `config.maxConcurrentRequests`, también como texto', async () => {
    capturarLog();
    const cable = colgarRutas();
    const cuenta = await factoryWith(() =>
      Promise.resolve(resolved({ config: { maxConcurrentRequests: '2' } })),
    ).forTenant('t1');

    const busquedas = [1, 2, 3].map(() =>
      cuenta.search(criterios, { tenantId: 't1' }).catch(() => undefined),
    );
    await asentar();
    // Dos, no el default de cuatro: el número del contrato manda.
    expect(cable.abiertas()).toEqual([RUTA_SHOP, RUTA_SHOP]);

    cable.soltar(RUTA_SHOP);
    await asentar();
    expect(cable.abiertas()).toHaveLength(2);

    cable.soltarTodo();
    await asentar();
    cable.soltarTodo();
    await Promise.all(busquedas);
  });

  it('un `maxConcurrentRequests` inválido se avisa y deja el default, sin tumbar la cuenta', async () => {
    const lineas = capturarLog();
    const cable = colgarRutas();
    const cuenta = await factoryWith(() =>
      Promise.resolve(resolved({ config: { maxConcurrentRequests: 0 } })),
    ).forTenant('t1');

    const busquedas = [1, 2, 3, 4, 5].map(() =>
      cuenta.search(criterios, { tenantId: 't1' }).catch(() => undefined),
    );
    await asentar();
    expect(cable.abiertas()).toHaveLength(4);
    expect(lineas.some((l) => l.includes('config.maxConcurrentRequests inválida'))).toBe(true);

    cable.soltarTodo();
    await asentar();
    cable.soltarTodo();
    await Promise.all(busquedas);
  });
});

describe('SabreProviderFactory — cabeceras de grupo desde las dos mitades de la cuenta', () => {
  afterEach(() => vi.unstubAllGlobals());

  async function cabecerasDeShop(
    credentials: Record<string, unknown>,
    config: Record<string, unknown>,
  ): Promise<Record<string, string>> {
    let cabeceras: Record<string, string> = {};
    vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => {
      if (new URL(String(input)).pathname === RUTA_TOKEN) return tokenOk();
      cabeceras = (init?.headers ?? {}) as Record<string, string>;
      return respuesta({ error: 'invalid_request' }, 400);
    });
    const adapter = await factoryWith(() =>
      Promise.resolve(resolved({ credentials, config })),
    ).forTenant('t1');
    await adapter
      .search(
        {
          origin: 'BOG',
          destination: 'LIM',
          departureDate: '2026-12-01',
          paxCount: { adults: 1, children: 0, infants: 0 },
          currency: 'USD',
        },
        { tenantId: 't1' },
      )
      .catch(() => undefined);
    return cabeceras;
  }

  it('guardadas en el blob CIFRADO también salen: la spec las declara `encrypted-or-config`', async () => {
    const cabeceras = await cabecerasDeShop(
      {
        epr: EPR,
        password: PASSWORD,
        homePcc: HOME_PCC,
        sabreGroup: 'W0H3',
        sabreCurrentCity: 'BOG',
      },
      {},
    );
    expect(cabeceras['X-Sabre-Group']).toBe('W0H3');
    expect(cabeceras['X-Sabre-Current-City']).toBe('BOG');
  });

  it('desde `config` siguen saliendo como hasta hoy', async () => {
    const cabeceras = await cabecerasDeShop(
      { epr: EPR, password: PASSWORD, homePcc: HOME_PCC },
      { sabreGroup: 'W0H3', sabreCurrentCity: 'LIM' },
    );
    expect(cabeceras['X-Sabre-Group']).toBe('W0H3');
    expect(cabeceras['X-Sabre-Current-City']).toBe('LIM');
  });
});

/**
 * Puerta pública: el registry es quien decide si Sabre entra en una búsqueda. Probar el factory
 * aislado no demuestra que un tenant sin cuenta no vea ofertas de Sabre.
 */
describe('FlightProviderRegistry + Sabre', () => {
  const envPrevio = {
    defaults: process.env['PLATFORM_DEFAULT_FLIGHT_PROVIDERS'],
    policies: process.env['FLIGHT_PROVIDER_CALL_POLICIES'],
  };

  beforeEach(() => {
    delete process.env['PLATFORM_DEFAULT_FLIGHT_PROVIDERS'];
    delete process.env['FLIGHT_PROVIDER_CALL_POLICIES'];
  });

  afterEach(() => {
    if (envPrevio.defaults === undefined) delete process.env['PLATFORM_DEFAULT_FLIGHT_PROVIDERS'];
    else process.env['PLATFORM_DEFAULT_FLIGHT_PROVIDERS'] = envPrevio.defaults;
    if (envPrevio.policies === undefined) delete process.env['FLIGHT_PROVIDER_CALL_POLICIES'];
    else process.env['FLIGHT_PROVIDER_CALL_POLICIES'] = envPrevio.policies;
  });

  function registryWith(
    resolve: ProviderCredentialsService['resolve'],
    enabled = true,
  ): FlightProviderRegistry {
    const flags: ProviderFlagsPort = {
      decisionFor: () => Promise.resolve(enabled ? ENCENDIDO : undefined),
    };
    return new FlightProviderRegistry([factoryWith(resolve)], flags);
  }

  it('un tenant SIN cuenta de Sabre no ve a Sabre entre los proveedores activos', async () => {
    const registry = registryWith(() => Promise.reject(new NotFoundException('none')));
    const { active } = await registry.forTenant('t1');
    expect(active.map((p) => p.code)).not.toContain(SABRE_PROVIDER_CODE);
  });

  it('un tenant con cuenta de Sabre lo ve activo y sin simular', async () => {
    const registry = registryWith(() => Promise.resolve(resolved()));
    const { active } = await registry.forTenant('t1');
    expect(active.map((p) => p.code)).toEqual([SABRE_PROVIDER_CODE]);
  });

  it('una cuenta sin credenciales NO llega al fan-out — antes llegaba simulada', async () => {
    const registry = registryWith(() =>
      Promise.resolve(resolved({ credentials: {}, config: { mock: true } })),
    );
    const { active } = await registry.forTenant('t1');
    expect(active.map((p) => p.code)).not.toContain(SABRE_PROVIDER_CODE);
  });

  it('con callPolicy opt-in y sin el flag del tenant, Sabre queda salteado por `opt-in-disabled`', async () => {
    process.env['FLIGHT_PROVIDER_CALL_POLICIES'] = `${SABRE_PROVIDER_CODE}:opt-in`;
    const registry = registryWith(() => Promise.resolve(resolved()), false);
    const { active, skipped } = await registry.forTenant('t1');
    expect(active).toHaveLength(0);
    expect(skipped).toEqual([{ code: SABRE_PROVIDER_CODE, reason: 'opt-in-disabled' }]);
  });

  it('la cuenta del tenant puede declarar su propia callPolicy', async () => {
    const registry = registryWith(() =>
      Promise.resolve(resolved({ config: { callPolicy: 'fallback' } })),
    );
    const { active } = await registry.forTenant('t1');
    expect(active[0]?.callPolicy).toBe('fallback');
  });

  it('una callPolicy inválida en la cuenta se ignora y manda el default del factory', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const registry = registryWith(() =>
      Promise.resolve(resolved({ config: { callPolicy: 'siempre-todo' } })),
    );
    const { active } = await registry.forTenant('t1');
    warn.mockRestore();
    expect(active[0]?.callPolicy).toBe('always');
  });

  it('el override de entorno gana sobre lo que declare la cuenta (kill-switch de ops)', async () => {
    process.env['FLIGHT_PROVIDER_CALL_POLICIES'] = `${SABRE_PROVIDER_CODE}:fallback`;
    const registry = registryWith(() =>
      Promise.resolve(resolved({ config: { callPolicy: 'always' } })),
    );
    const { active } = await registry.forTenant('t1');
    expect(active[0]?.callPolicy).toBe('fallback');
  });

  it('Sabre no está en los proveedores a los que la plataforma presta sus credenciales', async () => {
    // `PLATFORM_DEFAULT_FLIGHT_PROVIDERS` sin valor => sólo el proveedor legacy. Aunque el
    // factory devolviera un adapter de plataforma, el registry lo dejaría fuera.
    const registry = registryWith(() => Promise.reject(new NotFoundException('none')));
    expect(await registry.codesForTenant('t1')).toEqual([]);
  });

  describe('post-venta con la cuenta de la reserva', () => {
    function registryConOrden(resolveForOrder: ProviderCredentialsService['resolveForOrder']) {
      const creds = {
        resolve: vi.fn(() => Promise.resolve(resolved({ id: 'acc-vigente' }))),
        resolveForOrder: vi.fn(resolveForOrder),
      };
      const registry = new FlightProviderRegistry(
        [new SabreProviderFactory(creds as unknown as ProviderCredentialsService)],
        { decisionFor: () => Promise.resolve(ENCENDIDO) },
      );
      return { registry, creds };
    }

    it('las órdenes de Sabre guardan la cuenta: su factory sabe volver a operar con ella', () => {
      const { registry } = registryConOrden(() => Promise.resolve(resolved()));
      expect(registry.recordsOrderAccount(SABRE_PROVIDER_CODE)).toBe(true);
    });

    it('lo que se reserva con Sabre lo liquida la red: retiene la cartera como un hotel (SAB-10)', () => {
      const { registry } = registryConOrden(() => Promise.resolve(resolved()));
      expect(registry.settlementOf(SABRE_PROVIDER_CODE)).toBe('network-wallet');
    });

    it('una orden con cuenta sale con ESA cuenta aunque el tenant tenga otra vigente', async () => {
      const { registry, creds } = registryConOrden(() =>
        Promise.resolve(resolved({ id: 'acc-de-la-orden', inherited: true })),
      );

      const p = await registry.forOrder('t1', {
        orderId: 'order-1',
        provider: SABRE_PROVIDER_CODE,
        providerAccountId: 'acc-de-la-orden',
      });

      expect(creds.resolveForOrder).toHaveBeenCalledWith('t1', 'order-1');
      expect(creds.resolve).not.toHaveBeenCalled();
      expect(p).toMatchObject({
        code: SABRE_PROVIDER_CODE,
        accountId: 'acc-de-la-orden',
        credentialSource: 'inherited',
        environment: 'test',
      });
    });

    it('si la cuenta de la orden ya no está en la red, 409 y nunca la vigente', async () => {
      const { registry, creds } = registryConOrden(() =>
        Promise.reject(new NotFoundException('fuera de la red')),
      );

      await expect(
        registry.forOrder('t1', {
          orderId: 'order-1',
          provider: SABRE_PROVIDER_CODE,
          providerAccountId: 'acc-de-la-orden',
        }),
      ).rejects.toBeInstanceOf(ProviderOrderAccountUnavailableError);
      expect(creds.resolve).not.toHaveBeenCalled();
    });

    it('una orden vieja, sin cuenta guardada, sigue con la vigente como antes', async () => {
      const { registry, creds } = registryConOrden(() => Promise.resolve(resolved()));

      const p = await registry.forOrder('t1', {
        orderId: 'order-1',
        provider: SABRE_PROVIDER_CODE,
        providerAccountId: null,
      });

      expect(creds.resolveForOrder).not.toHaveBeenCalled();
      expect(p.accountId).toBe('acc-vigente');
    });
  });
});

/**
 * Resolución BYOC contra Postgres real (patrón `hasDb` del repo). Se SALTA sin PGHOST.
 * Requiere las migraciones 0011 y 0012.
 */
const hasDb = Boolean(
  process.env['PGHOST'] &&
    process.env['PGUSER'] &&
    process.env['PGPASSWORD'] &&
    process.env['PROVIDER_CREDENTIALS_KEY'],
);
const d = hasDb ? describe : describe.skip;

d('SabreProviderFactory — jerarquía consolidador → agencia → sub-agencia', () => {
  const pool = new pg.Pool();
  const db = new DatabaseService();
  const sfx = randomBytes(4).toString('hex');
  let creds: ProviderCredentialsService;
  let consolidador: string;
  let agencia: string;
  let subagencia: string;

  async function tenant(slug: string, type: string, parent: string | null): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO tenants (slug, name, country_code, default_currency, tenant_type, parent_tenant_id)
       VALUES ($1::text,$1::text,'CO','COP',$2,$3) RETURNING id`,
      [slug, type, parent ?? (await platformRootId(pool))],
    );
    return rows[0]!.id;
  }

  async function cuenta(
    tenantId: string,
    providerCode: string,
    opts: { inheritable: boolean; status: string; label?: string },
  ): Promise<void> {
    await pool.query(
      `INSERT INTO provider_accounts (tenant_id, provider_code, label, credentials_enc, config, is_inheritable, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        tenantId,
        providerCode,
        opts.label ?? 'default',
        encryptCredentials(JSON.stringify({ epr: EPR, password: PASSWORD, homePcc: HOME_PCC })),
        JSON.stringify({}),
        opts.inheritable,
        opts.status,
      ],
    );
  }

  /** El owner de la cuenta que resolvería Sabre, o `null` si no resuelve ninguna. */
  async function ownerDeSabre(tenantId: string): Promise<string | null> {
    try {
      return (await creds.resolve(tenantId, SABRE_PROVIDER_CODE)).ownerTenantId;
    } catch (err) {
      if (err instanceof NotFoundException) return null;
      throw err;
    }
  }

  it('monta la jerarquía y resuelve por herencia', async () => {
    db.onModuleInit();
    creds = new ProviderCredentialsService(db);

    consolidador = await tenant(`sb-cons-${sfx}`, 'consolidator', null);
    agencia = await tenant(`sb-ag-${sfx}`, 'agency', consolidador);
    subagencia = await tenant(`sb-sub-${sfx}`, 'subagency', agencia);

    // La sub-agencia sólo tiene LATAM: no puede resolver Sabre por tener OTRO proveedor.
    await cuenta(subagencia, 'latam-ndc', { inheritable: false, status: 'active' });
    expect(await ownerDeSabre(subagencia)).toBeNull();

    // Una cuenta de Sabre recién creada nace en `sandbox` y NO habilita nada.
    await cuenta(consolidador, SABRE_PROVIDER_CODE, { inheritable: true, status: 'sandbox' });
    expect(await ownerDeSabre(subagencia)).toBeNull();

    // Promoverla a `active` es lo que la enciende, y la hereda toda la red.
    await pool.query(
      `UPDATE provider_accounts SET status='active' WHERE tenant_id=$1 AND provider_code=$2`,
      [consolidador, SABRE_PROVIDER_CODE],
    );
    expect(await ownerDeSabre(subagencia)).toBe(consolidador);

    // Un ancestro con `is_inheritable=false` se SALTA: la sub-agencia sigue heredando del
    // consolidador, no de la agencia intermedia.
    await cuenta(agencia, SABRE_PROVIDER_CODE, { inheritable: false, status: 'active' });
    expect(await ownerDeSabre(subagencia)).toBe(consolidador);
    expect(await ownerDeSabre(agencia)).toBe(agencia);

    // Y la cuenta PROPIA gana sobre cualquier heredada.
    await cuenta(subagencia, SABRE_PROVIDER_CODE, { inheritable: false, status: 'active' });
    expect(await ownerDeSabre(subagencia)).toBe(subagencia);

    // Cierre: de hoja a raíz por el ON DELETE RESTRICT de parent_tenant_id.
    for (const id of [subagencia, agencia, consolidador]) {
      await pool.query('DELETE FROM provider_accounts WHERE tenant_id = $1', [id]);
      await pool.query('DELETE FROM tenants WHERE id = $1', [id]);
    }
    await db.onModuleDestroy();
    await pool.end();
  });
});

/**
 * La emisión de tiquetes (SAB-08) y `SABRE_OPERATIONS`. Por la puerta pública del factory, con
 * `fetch` interceptado: lo que sale es lo que saldría en producción. Sabre no se llama.
 */
describe('SabreProviderFactory — SABRE_OPERATIONS', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('vacía o sin definir no enciende nada', () => {
    expect([...parseSabreOperations(undefined)]).toEqual([]);
    expect([...parseSabreOperations('')]).toEqual([]);
    expect([...parseSabreOperations(' , ')]).toEqual([]);
  });

  it('lee la lista separada por comas, sin importar espacios ni repetidos', () => {
    expect([...parseSabreOperations(' issue, void ,issue')].sort()).toEqual(['issue', 'void']);
    expect([...parseSabreOperations(SABRE_OPERATIONS.join(','))].sort()).toEqual(
      [...SABRE_OPERATIONS].sort(),
    );
  });

  it.each([['isue'], ['Issue'], ['issue,refound'], ['todo']])(
    '%j no se adivina: lanza nombrando lo que no reconoce',
    (raw) => {
      let error: unknown;
      try {
        parseSabreOperations(raw);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(SabreOperationsConfigError);
      const invalid = (error as SabreOperationsConfigError).invalid;
      expect(invalid.length).toBeGreaterThan(0);
      expect(invalid).not.toContain('issue');
    },
  );

  it('un valor inválido tumba la construcción del factory: el arranque falla ruidoso', () => {
    vi.stubEnv('SABRE_OPERATIONS', 'issue,anular');
    expect(() => factoryWith(() => Promise.resolve(resolved()))).toThrow(
      SabreOperationsConfigError,
    );
  });

  it('con `issue` encendida, la capacidad `issue` sale en true y el adapter sabe emitir', async () => {
    vi.stubEnv('SABRE_OPERATIONS', 'issue');
    const factory = factoryWith(() => Promise.resolve(resolved()));
    expect(factory.capabilities.issue).toBe(true);
    expect(supportsTicketing(await factory.forTenant('t1'))).toBe(true);
  });

  it('`void` sola no enciende la emisión', () => {
    vi.stubEnv('SABRE_OPERATIONS', 'void');
    expect(factoryWith(() => Promise.resolve(resolved())).capabilities.issue).toBe(false);
  });

  it('SAB-02: `refund` se acepta, pero el arranque dice que no enciende nada (QA-H-17)', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('SABRE_OPERATIONS', 'refund,void');
    const factory = factoryWith(() => Promise.resolve(resolved()));
    expect(factory.capabilities).toMatchObject({ void: true, issue: false });
    const lineas = warn.mock.calls.map((c) => String(c[0]));
    expect(lineas).toContain('operaciones de Sabre encendidas por SABRE_OPERATIONS: [void]');
    expect(lineas).toContain(
      'SABRE_OPERATIONS nombra operaciones que todavía no existen y no encienden nada: [refund]',
    );
    warn.mockRestore();
  });

  it('`refund` sola no anuncia nada encendido', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('SABRE_OPERATIONS', 'refund');
    factoryWith(() => Promise.resolve(resolved()));
    expect(warn.mock.calls.map((c) => String(c[0])).some((l) => l.includes('encendidas'))).toBe(
      false,
    );
    warn.mockRestore();
  });
});

describe('SabreProviderFactory — la emisión está CABLEADA al ACL, sin tarjeta', () => {
  const RUTA_FULFILL = '/v1/trip/orders/fulfillFlightTickets';
  const EMISION = JSON.parse(
    readFileSync(
      join(
        __dirname,
        '..',
        '..',
        '..',
        '..',
        'providers',
        'sabre',
        'src',
        '__fixtures__',
        'fulfill-atpco-cash-200.json',
      ),
      'utf8',
    ),
  ) as Record<string, unknown>;

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  /** Emite por el adapter del factory y devuelve lo que salió al cable. */
  async function emitir(account: Partial<ResolvedProviderAccount> = {}, operations = 'issue') {
    vi.stubEnv('SABRE_OPERATIONS', operations);
    const rutas: string[] = [];
    const emisiones: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => {
      const ruta = new URL(String(input)).pathname;
      rutas.push(ruta);
      if (ruta === RUTA_TOKEN) return tokenOk();
      if (ruta === RUTA_GET) {
        return respuesta({
          bookingId: PNR,
          isCancelable: true,
          flights: [
            {
              itemId: '1',
              confirmationId: 'AB123',
              airlineCode: 'AV',
              sourceType: 'ATPCO',
              flightStatusCode: 'HK',
              flightStatusName: 'Confirmed',
            },
          ],
        });
      }
      if (ruta === RUTA_FULFILL) {
        if (typeof init?.body === 'string') {
          emisiones.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        return respuesta(EMISION);
      }
      throw new Error(`el ACL llamó a ${ruta}, que este test no preparó`);
    });
    const adapter = await factoryWith(() => Promise.resolve(resolved(account))).forTenant('t1');
    if (!supportsTicketing(adapter)) throw new Error('el adapter de Sabre no sabe emitir');
    const result = await adapter
      .issueTickets(PNR, { tenantId: 't1', requestId: 'req-emision' }, { travelerCount: 1 })
      .catch((error: unknown) => error);
    return { result, rutas, emisiones };
  }

  it('lee la reserva, emite UNA vez con CASH y devuelve el desenlace del puerto', async () => {
    const { result, rutas, emisiones } = await emitir();

    expect(rutas).toEqual([RUTA_TOKEN, RUTA_GET, RUTA_FULFILL]);
    expect(emisiones).toHaveLength(1);
    const cuerpo = emisiones[0]!;
    expect(cuerpo).toMatchObject({
      confirmationId: PNR,
      formsOfPayment: [{ type: 'CASH' }],
      acceptPriceChanges: false,
    });
    expect(cuerpo).not.toHaveProperty('targetPcc');
    // D1: ninguna forma de tarjeta sale por la emisión.
    expect(JSON.stringify(cuerpo)).not.toMatch(/card|PAYMENTCARD|cvv|payer/i);
    expect(result).toMatchObject({ formOfPaymentType: 'CASH' });
    expect((result as { idempotencyKey?: unknown }).idempotencyKey).toMatch(/^[0-9a-f]{64}$/);
  });

  it('la forma de pago es la de la cuenta (ON_ACCOUNT), nunca la del llamador', async () => {
    const { emisiones, result } = await emitir({
      config: { ticketingFormOfPayment: 'ON_ACCOUNT', ticketingAccountCode: 'CA/NOREF' },
    });

    expect(emisiones[0]).toMatchObject({
      formsOfPayment: [{ type: 'ON_ACCOUNT', customPaymentCode: 'CA/NOREF' }],
    });
    expect(result).toMatchObject({ formOfPaymentType: 'ON_ACCOUNT' });
  });

  it('una forma de pago con tarjeta en la cuenta no llega: cae a CASH', async () => {
    const { emisiones } = await emitir({ config: { ticketingFormOfPayment: 'PAYMENTCARD' } });
    expect(emisiones[0]).toMatchObject({ formsOfPayment: [{ type: 'CASH' }] });
  });

  it('la oficina de emisión sólo con la emisión futura: entonces emite el PCC de emisión', async () => {
    const credenciales = {
      epr: EPR,
      password: PASSWORD,
      homePcc: HOME_PCC,
      ticketingPcc: 't1ck',
      sabreGroup: 'GRP1',
    };

    const conPlazo = await emitir({ credentials: credenciales });
    expect(conPlazo.emisiones[0]).not.toHaveProperty('targetPcc');

    const futura = await emitir({
      credentials: credenciales,
      config: { ticketingPolicy: 'FUTURE_TICKETING' },
    });
    expect(futura.emisiones[0]).toMatchObject({ targetPcc: 'T1CK' });
  });

  it('con `issue` fuera de SABRE_OPERATIONS rechaza antes de tocar la red', async () => {
    const { result, rutas } = await emitir({}, 'void');

    expect(result).toBeInstanceOf(SabreOperationNotSupportedError);
    expect(rutas).toEqual([]);
  });

  it('las condiciones de los tiquetes salen por checkFlightTickets aun con la emisión apagada', async () => {
    const rutas: string[] = [];
    vi.stubGlobal('fetch', (input: unknown) => {
      const ruta = new URL(String(input)).pathname;
      rutas.push(ruta);
      if (ruta === RUTA_TOKEN) return tokenOk();
      return respuesta({ timestamp: '2026-10-13T12:00:00', tickets: [] });
    });
    const adapter = await factoryWith(() => Promise.resolve(resolved())).forTenant('t1');
    if (!supportsTicketing(adapter)) throw new Error('el adapter de Sabre no sabe emitir');

    const condiciones = await adapter.checkTickets(PNR, { tenantId: 't1' });

    expect(rutas).toEqual([RUTA_TOKEN, '/v1/trip/orders/checkFlightTickets']);
    expect(condiciones).toMatchObject({ tickets: [], cancelOffers: [] });
  });
});

/**
 * La anulación (VOID) de una reserva emitida (SAB-09), por la puerta pública del factory: el ámbito
 * neutral `ticketOperation: 'VOID'` se traduce al VOID del ACL, sólo con `void` encendida, y lo que
 * el ACL rechaza antes del cable sale como el error neutral de la API. Sabre no se llama.
 */
describe('SabreProviderFactory — anular tiquetes (VOID)', () => {
  const RUTA_CHECK = '/v1/trip/orders/checkFlightTickets';

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function reservaEmitida(): unknown {
    return {
      bookingId: PNR,
      isCancelable: true,
      isTicketed: true,
      flights: [
        {
          itemId: '1',
          confirmationId: 'AB123',
          airlineCode: 'AV',
          sourceType: 'ATPCO',
          flightStatusCode: 'HK',
          flightStatusName: 'Confirmed',
        },
      ],
      flightTickets: [{ number: '0016802004060', travelerIndex: 1, ticketStatusCode: 'TE' }],
    };
  }

  /** Anula por el adapter del factory y devuelve lo que salió al cable. */
  async function anular(
    o: {
      operations?: string;
      isVoidable?: boolean;
      cancel?: unknown;
      scope?: { itemIds?: readonly string[] };
    } = {},
  ) {
    vi.stubEnv('SABRE_OPERATIONS', o.operations ?? 'void');
    const rutas: string[] = [];
    const cancelaciones: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => {
      const ruta = new URL(String(input)).pathname;
      rutas.push(ruta);
      if (ruta === RUTA_TOKEN) return tokenOk();
      if (ruta === RUTA_GET) return respuesta(reservaEmitida());
      if (ruta === RUTA_CHECK) {
        return respuesta({
          request: { confirmationId: PNR },
          tickets: [
            { number: '0016802004060', isVoidable: o.isVoidable ?? true, isRefundable: true },
          ],
        });
      }
      if (ruta === RUTA_CANCEL) {
        if (typeof init?.body === 'string') {
          cancelaciones.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        return respuesta(
          o.cancel ?? { timestamp: '2026-10-13T15:00:02', voidedTickets: ['0016802004060'] },
        );
      }
      throw new Error(`el ACL llamó a ${ruta}, que este test no preparó`);
    });
    const adapter = await factoryWith(() => Promise.resolve(resolved())).forTenant('t1');
    if (!supportsAuditedCancel(adapter)) throw new Error('el adapter de Sabre perdió el puerto');
    const result = await adapter
      .cancelOrderAudited(
        PNR,
        { tenantId: 't1', requestId: 'req-void' },
        { ticketOperation: 'VOID', ...o.scope },
      )
      .catch((error: unknown) => error);
    return { result, rutas, cancelaciones };
  }

  it('con `void` encendida, las capacidades `ticketCheck` y `void` salen en true; `issue` no', () => {
    vi.stubEnv('SABRE_OPERATIONS', 'void');
    expect(factoryWith(() => Promise.resolve(resolved())).capabilities).toMatchObject({
      issue: false,
      ticketCheck: true,
      void: true,
    });
  });

  it('VOID se traduce a flightTicketOperation VOID, después de leer y comprobar', async () => {
    const { result, rutas, cancelaciones } = await anular();

    expect(rutas).toEqual([RUTA_TOKEN, RUTA_GET, RUTA_CHECK, RUTA_CANCEL]);
    expect(cancelaciones).toHaveLength(1);
    expect(cancelaciones[0]).toMatchObject({
      confirmationId: PNR,
      cancelAll: true,
      flightTicketOperation: 'VOID',
      errorHandlingPolicy: 'HALT_ON_ERROR',
    });
    expect(result).toMatchObject({
      result: { success: true },
      verified: true,
      audit: {
        provider: 'sabre',
        ticketOperation: 'VOID',
        outcome: 'CANCELLED',
        voidedTickets: 1,
        ticketCheckPerformed: true,
        flightTicketOperation: 'VOID',
      },
    });
    expect(result).not.toHaveProperty('partial');
    // Conteos, nunca el número del tiquete ni el PNR en lo que va al evento.
    expect(JSON.stringify((result as { audit: unknown }).audit)).not.toMatch(
      /0016802004060|QWERTY/,
    );
  });

  it('con `void` fuera de SABRE_OPERATIONS rechaza antes de tocar la red', async () => {
    const { result, rutas } = await anular({ operations: 'issue' });

    expect(result).toBeInstanceOf(SabreOperationNotSupportedError);
    expect(rutas).toEqual([]);
  });

  it('una anulación de una parte de la reserva no existe: se rechaza sin tocar la red', async () => {
    const { result, rutas } = await anular({ scope: { itemIds: ['1'] } });

    expect(result).toBeInstanceOf(SabreOperationNotSupportedError);
    expect(rutas).toEqual([]);
  });

  it('si la comprobación dice que ya no se puede, sale el error neutral y la cancelación no sale', async () => {
    const { result, rutas, cancelaciones } = await anular({ isVoidable: false });

    expect(result).toBeInstanceOf(TicketVoidNotAvailableError);
    expect((result as Error).message).toBe(TICKET_VOID_NOT_AVAILABLE_MESSAGE);
    expect(rutas).toEqual([RUTA_TOKEN, RUTA_GET, RUTA_CHECK]);
    expect(cancelaciones).toEqual([]);
  });

  it('un rechazo con tiquetes anulados en la respuesta es una anulación a medias (`partial`)', async () => {
    const { result } = await anular({
      cancel: {
        timestamp: '2026-10-13T15:00:02',
        voidedTickets: ['0016802004060'],
        errors: [{ category: 'CANCELLATION_ERROR', type: 'UNABLE_TO_VOID_TICKET' }],
      },
    });

    expect(result).toMatchObject({
      result: { success: false },
      verified: true,
      partial: true,
      audit: { outcome: 'FAILED', voidedTickets: 1 },
    });
  });

  it('un rechazo limpio no es parcial: la API relee la reserva antes de decidir', async () => {
    const { result } = await anular({
      cancel: {
        timestamp: '2026-10-13T15:00:02',
        errors: [{ category: 'CANCELLATION_ERROR', type: 'UNABLE_TO_VOID_TICKET' }],
      },
    });

    expect(result).toMatchObject({ result: { success: false }, verified: true });
    expect(result).not.toHaveProperty('partial');
  });

  it('una reserva que ya estaba cancelada (desde otro canal) no prueba la anulación: sin verificar', async () => {
    // Para una cancelación `BOOKING_ALREADY_CANCELED` es éxito; para una anulación, no dice qué
    // pasó con los tiquetes. Darla por anulada liberaría la cartera con tiquetes quizá cobrados.
    const { result } = await anular({
      cancel: {
        timestamp: '2026-10-13T15:00:02',
        errors: [{ category: 'CANCELLATION_ERROR', type: 'BOOKING_ALREADY_CANCELED' }],
      },
    });

    expect(result).toMatchObject({
      verified: false,
      audit: { outcome: 'ALREADY_CANCELLED', voidedTickets: 0 },
    });
  });

  it('el traductor de errores dice qué hacer cuando la anulación ya no está disponible', () => {
    expect(
      humanizeSabreError(new SabreCancelBookingBuildError('VOID_NOT_AVAILABLE', 'detalle')),
    ).toBe(TICKET_VOID_NOT_AVAILABLE_MESSAGE);
    expect(
      humanizeSabreError(new SabreCancelBookingBuildError('TICKET_CHECK_MALFORMED', 'detalle')),
    ).toMatch(
      /^No pudimos leer las condiciones de los tiquetes de esta reserva \(TICKET_CHECK_MALFORMED\)/,
    );
  });
});

describe('SabreProviderFactory — asientos al reservar (SAB-16)', () => {
  const RUTA_SEATS = '/v3/offers/getseats/byReservationPayload';

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  /** El `fetch` del ACL: token, Get Seats y createBooking, con lo que salió por cada ruta. */
  function cable(): { rutas: string[]; cuerpos: Map<string, string> } {
    const rutas: string[] = [];
    const cuerpos = new Map<string, string>();
    vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => {
      const ruta = new URL(String(input)).pathname;
      rutas.push(ruta);
      if (typeof init?.body === 'string') cuerpos.set(ruta, init.body);
      if (ruta === RUTA_TOKEN) return tokenOk();
      if (ruta === RUTA_SEATS) return respuesta({ response: { segments: [], seatMaps: [] } });
      if (ruta === RUTA_CREATE) {
        return respuesta({
          confirmationId: PNR,
          booking: {
            bookingId: PNR,
            flights: [
              {
                itemId: '1',
                flightStatusCode: 'HK',
                flightStatusName: 'Confirmed',
                seats: [{ number: '12C', statusCode: 'HK', statusName: 'Confirmed' }],
              },
            ],
          },
        });
      }
      throw new Error(`el ACL llamó a ${ruta}, que este test no preparó`);
    });
    return { rutas, cuerpos };
  }

  const criterios = (): OrderCreateRequest['criteria'] => pedidoDeReserva().criteria;

  it('sin `seats` en SABRE_OPERATIONS: la capacidad apagada y el mapa no se consulta', async () => {
    const red = cable();
    const factory = factoryWith(() => Promise.resolve(resolved()));
    expect(factory.capabilities.seatMap).toBe(false);

    const adapter = await factory.forTenant('t1');
    if (!supportsSeatMap(adapter))
      throw new Error('el adapter de Sabre perdió el mapa de asientos');
    const error = await adapter
      .getSeatMap(ofertaAtpco(), criterios(), { tenantId: 't1' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SabreOperationNotSupportedError);
    // Ni siquiera el token: cada Get Seats es una llamada facturable.
    expect(red.rutas).toEqual([]);
  });

  it('con `seats` encendida: capacidad en true y Get Seats v3 por el cliente de la cuenta', async () => {
    vi.stubEnv('SABRE_OPERATIONS', 'seats');
    const red = cable();
    const factory = factoryWith(() => Promise.resolve(resolved()));
    expect(factory.capabilities).toMatchObject({ seatMap: true, issue: false, void: false });

    const adapter = await factory.forTenant('t1');
    if (!supportsSeatMap(adapter))
      throw new Error('el adapter de Sabre perdió el mapa de asientos');
    // La respuesta no trae ningún mapa: el ACL lo dice en vez de pintar «no quedan asientos».
    await expect(
      adapter.getSeatMap(ofertaAtpco(), criterios(), { tenantId: 't1' }),
    ).rejects.toThrow();
    expect(red.rutas).toEqual([RUTA_TOKEN, RUTA_SEATS]);
    // Sin nombres ni documentos en la consulta del mapa.
    expect(red.cuerpos.get(RUTA_SEATS)).not.toContain(PII.surname);
  });

  it('la reserva con asiento sale con FLIGHT_WITH_EXTRAS y el asiento en su vuelo', async () => {
    vi.stubEnv('SABRE_OPERATIONS', 'seats');
    const red = cable();
    const adapter = await factoryWith(() => Promise.resolve(resolved())).forTenant('t1');
    if (!supportsAuditedCreate(adapter)) throw new Error('el adapter de Sabre perdió el puerto');

    const creada = await adapter.createOrderAudited(
      {
        ...pedidoDeReserva(),
        seats: [{ passengerIndex: 0, segmentRef: 0, legIndex: 0, row: 12, column: 'C' }],
      },
      { tenantId: 't1', requestId: 'req-asiento' },
    );

    const body = JSON.parse(red.cuerpos.get(RUTA_CREATE) ?? '{}') as Record<string, unknown>;
    expect(body['errorHandlingPolicy']).toContain('DO_NOT_HALT_ON_SEAT_BOOKING_ERROR');
    const vuelos = (body['flightDetails'] as { flights: Array<Record<string, unknown>> }).flights;
    expect(vuelos[0]?.['seats']).toEqual([{ number: '12C', travelerIndex: 1 }]);
    expect(creada.result.outcome).toBe('CONFIRMED');
    expect(creada.result.items).toContainEqual(
      expect.objectContaining({ kind: 'seat', status: 'CONFIRMED', seatNumber: '12C' }),
    );
    expect(creada.audit['errorHandlingPolicy']).toContain('DO_NOT_HALT_ON_SEAT_BOOKING_ERROR');
  });

  it('sin `seats` encendida, una reserva con asientos no sale por ninguna de las dos entradas', async () => {
    // Hoy no llega ninguna —sin mapa no hay asiento atado—, pero la reserva es la llamada que mueve
    // dinero: no depende de que el servicio de arriba siga mirando la capacidad.
    const red = cable();
    const adapter = await factoryWith(() => Promise.resolve(resolved())).forTenant('t1');
    if (!supportsAuditedCreate(adapter)) throw new Error('el adapter de Sabre perdió el puerto');
    const conAsiento: OrderCreateRequest = {
      ...pedidoDeReserva(),
      seats: [{ passengerIndex: 0, segmentRef: 0, legIndex: 0, row: 12, column: 'C' }],
    };
    const ctx = { tenantId: 't1', requestId: 'req-asiento-apagado' };

    await expect(adapter.createOrderAudited(conAsiento, ctx)).rejects.toBeInstanceOf(
      OrderCreateNotSentError,
    );
    await expect(adapter.createOrder(conAsiento, ctx)).rejects.toBeInstanceOf(
      OrderCreateNotSentError,
    );
    expect(red.rutas).toEqual([]);
  });
});

describe('SabreProviderFactory — maletas y servicios antes de emitir (SAB-20)', () => {
  const RUTA_ANCILLARIES_SHOP = '/v1/dc/ancillaries/shop';
  const RUTA_FULFILL = '/v1/trip/orders/fulfillFlightTickets';

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  /** El `fetch` del ACL, con lo PRIMERO que salió por cada ruta (la emisión relee después). */
  function cable(): { rutas: string[]; cuerpos: Map<string, string> } {
    const rutas: string[] = [];
    const cuerpos = new Map<string, string>();
    vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => {
      const ruta = new URL(String(input)).pathname;
      rutas.push(ruta);
      if (typeof init?.body === 'string' && !cuerpos.has(ruta)) cuerpos.set(ruta, init.body);
      if (ruta === RUTA_TOKEN) return tokenOk();
      // Una respuesta fuera de contrato: alcanza para ver que el pedido salió por el ACL.
      if (ruta === RUTA_ANCILLARIES_SHOP) return respuesta({});
      if (ruta === RUTA_GET) {
        return respuesta({
          bookingId: PNR,
          isCancelable: true,
          flights: [
            {
              itemId: '1',
              confirmationId: 'AB123',
              airlineCode: 'AV',
              sourceType: 'ATPCO',
              flightStatusCode: 'HK',
              flightStatusName: 'Confirmed',
            },
          ],
        });
      }
      if (ruta === RUTA_FULFILL) return respuesta({});
      throw new Error(`el ACL llamó a ${ruta}, que este test no preparó`);
    });
    return { rutas, cuerpos };
  }

  const reserva = {
    orderId: PNR,
    contentSource: 'ATPCO',
    passengers: [{ paxType: 'ADT' as const }],
  };

  it('sin `services` en SABRE_OPERATIONS: las capacidades apagadas y ni el catálogo sale', async () => {
    const red = cable();
    const factory = factoryWith(() => Promise.resolve(resolved()));
    expect(factory.capabilities).toMatchObject({ services: false, addServices: false });

    const adapter = await factory.forTenant('t1');
    if (!supportsAncillaries(adapter)) throw new Error('el adapter de Sabre perdió los servicios');
    const ctx = { tenantId: 't1' };
    for (const llamada of [
      () => adapter.listAncillaries(reserva, ctx),
      () =>
        adapter.addAncillaries(reserva, [{ serviceOfferItemId: 'x', passengerIndexes: [0] }], ctx),
      () => adapter.removeAncillaries(reserva, ['1'], ctx),
    ]) {
      expect(await llamada().catch((e: unknown) => e)).toBeInstanceOf(
        SabreOperationNotSupportedError,
      );
    }
    // Ni siquiera el token: con la operación apagada no se toca Sabre.
    expect(red.rutas).toEqual([]);
  });

  it('con `services`: capacidades en true y el catálogo por Stateless Ancillaries, sin PII', async () => {
    vi.stubEnv('SABRE_OPERATIONS', 'services');
    const red = cable();
    const factory = factoryWith(() => Promise.resolve(resolved()));
    expect(factory.capabilities).toMatchObject({
      services: true,
      addServices: true,
      issue: false,
      void: false,
      seatMap: false,
    });

    const adapter = await factory.forTenant('t1');
    if (!supportsAncillaries(adapter)) throw new Error('el adapter de Sabre perdió los servicios');
    await expect(adapter.listAncillaries(reserva, { tenantId: 't1' })).rejects.toThrow();
    expect(red.rutas).toEqual([RUTA_TOKEN, RUTA_ANCILLARIES_SHOP]);
    expect(red.cuerpos.get(RUTA_ANCILLARIES_SHOP)).toContain(PNR);
    expect(red.cuerpos.get(RUTA_ANCILLARIES_SHOP)).not.toContain(PII.surname);
  });

  it('una reserva NDC se rechaza antes de salir, con un mensaje que no culpa al vendedor', async () => {
    vi.stubEnv('SABRE_OPERATIONS', 'services');
    const red = cable();
    const adapter = await factoryWith(() => Promise.resolve(resolved())).forTenant('t1');
    if (!supportsAncillaries(adapter)) throw new Error('el adapter de Sabre perdió los servicios');

    const error = await adapter
      .listAncillaries({ ...reserva, contentSource: 'NDC' }, { tenantId: 't1' })
      .catch((e: unknown) => e);
    expect(humanizeSabreError(error)).toContain('NDC');
    expect(red.rutas).toEqual([]);
  });

  it('con `issue` y `services`, la lectura previa a emitir pide los servicios para cobrar sus EMD', async () => {
    vi.stubEnv('SABRE_OPERATIONS', 'issue,services');
    const red = cable();
    const adapter = await factoryWith(() => Promise.resolve(resolved())).forTenant('t1');
    if (!supportsTicketing(adapter)) throw new Error('el adapter de Sabre no sabe emitir');
    await adapter
      .issueTickets(PNR, { tenantId: 't1', requestId: 'req-emd' }, { travelerCount: 1 })
      .catch(() => undefined);
    expect(red.cuerpos.get(RUTA_GET)).toContain('ANCILLARIES');
  });

  it('con `issue` sin `services`, la emisión es sólo de tiquetes, como antes', async () => {
    vi.stubEnv('SABRE_OPERATIONS', 'issue');
    const red = cable();
    const adapter = await factoryWith(() => Promise.resolve(resolved())).forTenant('t1');
    if (!supportsTicketing(adapter)) throw new Error('el adapter de Sabre no sabe emitir');
    await adapter
      .issueTickets(PNR, { tenantId: 't1', requestId: 'req-emd' }, { travelerCount: 1 })
      .catch(() => undefined);
    expect(red.cuerpos.get(RUTA_GET)).not.toContain('ANCILLARIES');
  });
});

describe('SabreProviderFactory — datos de los pasajeros por modifyBooking (SAB-25)', () => {
  const RUTA_MODIFY = '/v1/trip/orders/modifyBooking';

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  function cable(): { rutas: string[]; cuerpos: Map<string, string> } {
    const rutas: string[] = [];
    const cuerpos = new Map<string, string>();
    vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => {
      const ruta = new URL(String(input)).pathname;
      rutas.push(ruta);
      if (typeof init?.body === 'string' && !cuerpos.has(ruta)) cuerpos.set(ruta, init.body);
      if (ruta === RUTA_TOKEN) return tokenOk();
      if (ruta === RUTA_GET) {
        return respuesta({
          bookingId: PNR,
          bookingSignature: 'FIRMA-DE-LA-LECTURA',
          travelers: [
            {
              givenName: 'ANA',
              surname: 'PEREZ',
              passengerCode: 'ADT',
              birthDate: '1990-01-01',
              identityDocuments: [],
            },
          ],
          flights: [{ itemId: '1', sourceType: 'ATPCO', flightStatusName: 'Confirmed' }],
        });
      }
      if (ruta === RUTA_MODIFY) return respuesta({ timestamp: '2026-10-14T12:00:00Z' });
      throw new Error(`el ACL llamó a ${ruta}, que este test no preparó`);
    });
    return { rutas, cuerpos };
  }

  const reserva = {
    orderId: PNR,
    contentSource: 'ATPCO',
    passengers: [{ paxType: 'ADT' as const, surname: 'Pérez', gender: 'F' as const }],
  };
  const cambio = [{ index: 0, specialServices: ['WCHR' as const] }];

  it('sin `modify` en SABRE_OPERATIONS: la capacidad apagada y ni la lectura sale', async () => {
    const red = cable();
    const factory = factoryWith(() => Promise.resolve(resolved()));
    expect(factory.capabilities).toMatchObject({ modify: false });

    const adapter = await factory.forTenant('t1');
    if (!supportsOrderModify(adapter)) throw new Error('el adapter de Sabre perdió el puerto');
    expect(adapter.supportedModifications()).toEqual([
      'identityDocuments',
      'loyalty',
      'specialServices',
    ]);
    const ctx = { tenantId: 't1' };
    for (const llamada of [
      () => adapter.readTravelers(reserva, ctx),
      () => adapter.modifyTravelers(reserva, cambio, ctx),
    ]) {
      expect(await llamada().catch((e: unknown) => e)).toBeInstanceOf(
        SabreOperationNotSupportedError,
      );
    }
    expect(red.rutas).toEqual([]);
  });

  it('con `modify`: lee sin returnOnly y escribe firmado por la plataforma, con la firma leída', async () => {
    vi.stubEnv('SABRE_OPERATIONS', 'modify');
    const red = cable();
    const factory = factoryWith(() => Promise.resolve(resolved()));
    expect(factory.capabilities).toMatchObject({ modify: true, issue: false, services: false });

    const adapter = await factory.forTenant('t1');
    if (!supportsOrderModify(adapter)) throw new Error('el adapter de Sabre perdió el puerto');
    const result = await adapter.modifyTravelers(reserva, cambio, {
      tenantId: 't1',
      requestId: 'op-1',
    });
    // La respuesta no trae la reserva y la relectura tampoco muestra el SSR: no se da por hecho.
    expect(result.outcome).toBe('UNVERIFIED');
    expect(red.rutas).toEqual([RUTA_TOKEN, RUTA_GET, RUTA_MODIFY, RUTA_GET]);
    expect(red.cuerpos.get(RUTA_GET)).not.toContain('returnOnly');
    const enviado = JSON.parse(red.cuerpos.get(RUTA_MODIFY) ?? '{}') as Record<string, unknown>;
    expect(enviado['bookingSignature']).toBe('FIRMA-DE-LA-LECTURA');
    expect(enviado['receivedFrom']).toBe('PLANETOUR');
  });
});

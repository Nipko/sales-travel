import { NotFoundException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ProviderCredentialsService,
  ResolvedProviderAccount,
} from '../provider-credentials/provider-credentials.service.js';
import { DespegarHotelsProviderFactory } from '../providers-despegar/despegar-hotels.factory.js';
import { LatamNdcProviderFactory } from '../providers-latam/latam-ndc.factory.js';
import { FlightProviderRegistry } from './flight-provider.registry.js';
import { HotelProviderRegistry } from './hotel-provider.registry.js';
import type { ProviderFlagsPort } from './provider.types.js';

/**
 * Aislamiento del caché de adapters entre tenants (exigido por `CLAUDE.md`).
 *
 * El factory cachea instancias para conservar el caché de token OAuth, que vive DENTRO del
 * adapter. Si esa caché se compartiera entre tenants con credenciales distintas, una agencia
 * saldría al proveedor con el token de otra: cotizaría con el PCC ajeno y la reserva se
 * facturaría a quien no la hizo. Se prueba contra el factory real, no contra un doble.
 */

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const CONSOLIDADOR = '33333333-3333-4333-8333-333333333333';

/**
 * Las CINCO credenciales que LATAM necesita para poder llamar. Desde que el modo simulado
 * desapareció, una cuenta a la que le falte una no se sirve: el factory lanza y el proveedor
 * queda ausente. Un fixture incompleto aquí no probaría el aislamiento del caché — probaría
 * que la cuenta se rechaza.
 */
const CREDENCIALES = {
  apiKey: 'k',
  apiSecret: 's',
  agencyId: 'A',
  agencyIata: '12345678',
  country: 'CO',
} as const;

function cuenta(overrides: Partial<ResolvedProviderAccount> = {}): ResolvedProviderAccount {
  const { credentials, ...resto } = overrides;
  return {
    id: 'acc-1',
    ownerTenantId: TENANT_A,
    providerCode: 'latam-ndc',
    label: 'default',
    config: { apiUrl: 'https://example.test' },
    // Los overrides de credencial se MEZCLAN, no sustituyen: un test que sólo quiere cambiar
    // la `apiKey` para distinguir dos tenants no está diciendo que el resto no exista.
    credentials: { ...CREDENCIALES, ...(credentials ?? {}) },
    inherited: false,
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...resto,
  };
}

function factoryCon(resolve: ProviderCredentialsService['resolve']): LatamNdcProviderFactory {
  return new LatamNdcProviderFactory({ resolve } as unknown as ProviderCredentialsService);
}

/** El caché es privado a propósito; el test lo mira para poder afirmar que se purga. */
function entradasDeCache(factory: LatamNdcProviderFactory): string[] {
  return [...(factory as unknown as { cache: Map<string, unknown> }).cache.keys()];
}

const flagsApagados: ProviderFlagsPort = { decisionFor: () => Promise.resolve(undefined) };

describe('aislamiento del caché de adapters entre tenants', () => {
  beforeEach(() => {
    // El ACL avisa por consola al arrancar; acá sólo ensucia la salida del test.
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // La rama de credenciales de plataforma sólo existe si la plataforma TIENE credenciales.
    // Sin ellas el proveedor queda ausente, que es el comportamiento nuevo y correcto — pero
    // no es lo que mide este fichero.
    vi.stubEnv('LATAM_API_KEY', 'plataforma-key');
    vi.stubEnv('LATAM_API_SECRET', 'plataforma-secret');
    vi.stubEnv('LATAM_AGENCY_ID', 'PLAT');
    vi.stubEnv('LATAM_AGENCY_IATA', '87654321');
    vi.stubEnv('LATAM_COUNTRY', 'CO');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('dos tenants con credenciales propias distintas NO comparten adapter', async () => {
    const factory = factoryCon((tenantId) =>
      Promise.resolve(cuenta({ ownerTenantId: tenantId, credentials: { apiKey: tenantId } })),
    );

    const a = await factory.forTenant(TENANT_A);
    const b = await factory.forTenant(TENANT_B);

    expect(a).not.toBe(b);
  });

  it('dos tenants que HEREDAN la misma cuenta comparten adapter, y eso es lo correcto', async () => {
    const factory = factoryCon(() =>
      Promise.resolve(cuenta({ ownerTenantId: CONSOLIDADOR, inherited: true })),
    );

    const a = await factory.forTenant(TENANT_A);
    const b = await factory.forTenant(TENANT_B);

    // Son las MISMAS credenciales del consolidador: el caché de token es por credencial, no
    // por tenant. Compartirlo acá no filtra nada y evita pedir un token por cada agencia.
    expect(a).toBe(b);
  });

  it('al rotar credenciales se construye otro adapter y la entrada vieja se descarta', async () => {
    let updatedAt = new Date('2026-01-01T00:00:00Z');
    const factory = factoryCon(() => Promise.resolve(cuenta({ updatedAt })));

    const viejo = await factory.forTenant(TENANT_A);
    const antes = entradasDeCache(factory);

    updatedAt = new Date('2026-02-01T00:00:00Z');
    const nuevo = await factory.forTenant(TENANT_A);

    expect(nuevo).not.toBe(viejo);
    // Sin la purga, el adapter con las credenciales revocadas seguiría vivo y accesible.
    const despues = entradasDeCache(factory);
    expect(despues).toHaveLength(1);
    expect(despues).not.toEqual(antes);
  });

  it('el adapter de credenciales de plataforma no se mezcla con el de una agencia', async () => {
    let hayCuenta = true;
    const factory = factoryCon(() =>
      hayCuenta
        ? Promise.resolve(cuenta())
        : Promise.reject(new NotFoundException('sin cuenta activa')),
    );

    const propio = await factory.forTenant(TENANT_A);
    hayCuenta = false;
    const plataforma = await factory.forTenant(TENANT_B);

    expect(propio).not.toBe(plataforma);
  });

  it('el registry devuelve adapters distintos a tenants distintos, con su origen declarado', async () => {
    const factory = factoryCon((tenantId) =>
      tenantId === TENANT_A
        ? Promise.resolve(cuenta({ ownerTenantId: TENANT_A, credentials: { apiKey: 'a' } }))
        : Promise.resolve(
            cuenta({ ownerTenantId: CONSOLIDADOR, inherited: true, credentials: { apiKey: 'c' } }),
          ),
    );
    const registry = new FlightProviderRegistry([factory], flagsApagados);

    const a = await registry.byCode(TENANT_A, 'latam-ndc');
    const b = await registry.byCode(TENANT_B, 'latam-ndc');

    expect(a.adapter).not.toBe(b.adapter);
    expect(a.credentialSource).toBe('own');
    expect(b.credentialSource).toBe('inherited');
  });

  it('el mismo tenant reutiliza su adapter entre búsquedas (el token no se repide)', async () => {
    const factory = factoryCon(() => Promise.resolve(cuenta()));
    const registry = new FlightProviderRegistry([factory], flagsApagados);

    const primera = await registry.forTenant(TENANT_A);
    const segunda = await registry.forTenant(TENANT_A);

    expect(primera.active[0]?.adapter).toBe(segunda.active[0]?.adapter);
  });
});

/**
 * Lo mismo para hoteles, contra el factory REAL de Despegar. Con la cuenta del consolidador
 * heredada a toda su red, que el caché sea por DUEÑO de la cuenta y no por tenant es lo que
 * separa "comparten credencial, y está bien" de "una agencia reserva con la cuenta de otra".
 */
describe('aislamiento del caché de adapters de hoteles entre tenants', () => {
  function cuentaDespegar(
    overrides: Partial<ResolvedProviderAccount> = {},
  ): ResolvedProviderAccount {
    return {
      id: 'acc-h1',
      ownerTenantId: TENANT_A,
      providerCode: 'despegar-hotels',
      label: 'default',
      config: { baseUrl: 'https://example.test/v3' },
      credentials: { apiKey: 'k' },
      inherited: false,
      updatedAt: new Date('2026-01-01T00:00:00Z'),
      ...overrides,
    };
  }

  function despegarCon(
    resolve: ProviderCredentialsService['resolve'],
  ): DespegarHotelsProviderFactory {
    return new DespegarHotelsProviderFactory({
      resolve,
      ownerTenantType: () => Promise.resolve('consolidator' as const),
    } as unknown as ProviderCredentialsService);
  }

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('dos tenants con cuentas propias distintas NO comparten adapter, ni el neutral ni el ACL', async () => {
    const factory = despegarCon((tenantId) =>
      Promise.resolve(
        cuentaDespegar({ ownerTenantId: tenantId, credentials: { apiKey: tenantId } }),
      ),
    );

    const a = await factory.resolveForTenant(TENANT_A);
    const b = await factory.resolveForTenant(TENANT_B);

    expect(a.adapter).not.toBe(b.adapter);
    expect(await factory.forTenant(TENANT_A)).not.toBe(await factory.forTenant(TENANT_B));
  });

  it('dos tenants que HEREDAN la cuenta del consolidador comparten adapter, y eso es lo correcto', async () => {
    const factory = despegarCon(() =>
      Promise.resolve(cuentaDespegar({ ownerTenantId: CONSOLIDADOR, inherited: true })),
    );

    const a = await factory.resolveForTenant(TENANT_A);
    const b = await factory.resolveForTenant(TENANT_B);

    expect(a.adapter).toBe(b.adapter);
    expect([a.credentialSource, b.credentialSource]).toEqual(['inherited', 'inherited']);
  });

  it('al rotar credenciales se construye otro adapter y la entrada vieja se descarta', async () => {
    let updatedAt = new Date('2026-01-01T00:00:00Z');
    const factory = despegarCon(() => Promise.resolve(cuentaDespegar({ updatedAt })));
    const cache = (): string[] => [
      ...(factory as unknown as { cache: Map<string, unknown> }).cache.keys(),
    ];

    const viejo = await factory.resolveForTenant(TENANT_A);
    const antes = cache();
    updatedAt = new Date('2026-02-01T00:00:00Z');
    const nuevo = await factory.resolveForTenant(TENANT_A);

    expect(nuevo.adapter).not.toBe(viejo.adapter);
    expect(cache()).toHaveLength(1);
    expect(cache()).not.toEqual(antes);
  });

  it('el adapter de la cuenta de plataforma no se mezcla con el de una agencia', async () => {
    // Sin clave de plataforma no hay escalón `env`: Despegar queda ausente (su factory lo prueba).
    vi.stubEnv('DESPEGAR_API_KEY', 'plataforma-key');
    let hayCuenta = true;
    const factory = despegarCon(() =>
      hayCuenta
        ? Promise.resolve(cuentaDespegar())
        : Promise.reject(new NotFoundException('sin cuenta activa')),
    );

    const propio = await factory.resolveForTenant(TENANT_A);
    hayCuenta = false;
    const plataforma = await factory.resolveForTenant(TENANT_B);

    expect(propio.adapter).not.toBe(plataforma.adapter);
    expect(plataforma.credentialSource).toBe('env');
  });

  it('el registry de hoteles entrega adapters distintos a tenants distintos, con su origen', async () => {
    const factory = despegarCon((tenantId) =>
      tenantId === TENANT_A
        ? Promise.resolve(cuentaDespegar({ ownerTenantId: TENANT_A, credentials: { apiKey: 'a' } }))
        : Promise.resolve(
            cuentaDespegar({
              ownerTenantId: CONSOLIDADOR,
              inherited: true,
              credentials: { apiKey: 'c' },
            }),
          ),
    );
    const registry = new HotelProviderRegistry([factory], flagsApagados);

    const a = await registry.byCode(TENANT_A, 'despegar-hotels');
    const b = await registry.byCode(TENANT_B, 'despegar-hotels');

    expect(a.adapter).not.toBe(b.adapter);
    expect(a.credentialSource).toBe('own');
    expect(b.credentialSource).toBe('inherited');
  });

  it('el mismo tenant reutiliza su adapter de hoteles entre búsquedas', async () => {
    const factory = despegarCon(() => Promise.resolve(cuentaDespegar()));
    const registry = new HotelProviderRegistry([factory], flagsApagados);

    const primera = await registry.forTenant(TENANT_A);
    const segunda = await registry.forTenant(TENANT_A);

    expect(primera.active[0]?.adapter).toBe(segunda.active[0]?.adapter);
  });
});

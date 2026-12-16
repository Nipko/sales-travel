import { BadRequestException, ForbiddenException, HttpStatus, Logger } from '@nestjs/common';
import type { Offer } from '@sales-travel/canonical';
import type { FlightSearchCriteria, SearchContext } from '@sales-travel/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApplicableRule, PricingService } from '../pricing/pricing.service.js';
import { FlightProviderRegistry } from '../providers/flight-provider.registry.js';
import {
  AllFlightProvidersFailedError,
  PLATFORM_DISABLED_TEXT,
  ProviderDisabledByPlatformError,
  ProviderNotAvailableError,
  type ProviderEnablementDecision,
} from '../providers/provider.types.js';
import {
  StubProviderFactory,
  type StubFactoryOptions,
} from '../providers/__fixtures__/stub-provider.factory.js';
import { ENCENDIDO, apagadoPara } from '../providers/__fixtures__/provider-flags.js';
import { CircuitBreakerService } from './circuit-breaker.service.js';
import { MemoryCacheAdapter } from './memory-cache.adapter.js';
import type { SearchTelemetryService } from './search-telemetry.service.js';
import {
  FLIGHT_SEARCH_BUDGET_MS_DEFAULT,
  SearchService,
  circuitOptionsOf,
  flightSearchBudgetMs,
  freshFromCache,
  searchCacheTtlSeconds,
} from './search.service.js';

/**
 * Red de seguridad de `SearchService`.
 *
 * La escribió PR-1 contra el código de un solo proveedor; PR-2 la actualizó al registry
 * multi-proveedor. Lo que se fija acá sigue siendo el comportamiento REAL, no el deseado:
 * donde el comportamiento es discutible, el test lo fija igual y lo dice en el comentario.
 *
 * El segundo proveedor es un stub ANÓNIMO in-repo: nada de esto depende de qué proveedor
 * real entre segundo, ni de que entre alguno.
 */

const TENANT = '11111111-1111-4111-8111-111111111111';
const OTRO_TENANT = '22222222-2222-4222-8222-222222222222';
const PRINCIPAL = 'latam-ndc';

function criteria(overrides: Partial<FlightSearchCriteria> = {}): FlightSearchCriteria {
  return {
    origin: 'BOG',
    destination: 'LIM',
    departureDate: '2026-11-10',
    paxCount: { adults: 1, children: 0, infants: 0 },
    currency: 'USD',
    ...overrides,
  };
}

function offer(overrides: Partial<Offer> = {}): Offer {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    tenantId: TENANT,
    products: ['flight'],
    provider: { name: PRINCIPAL, offerRef: 'OFFER-1' },
    total: { amountMinor: 100_000, currency: 'USD' },
    baseFare: { amountMinor: 80_000, currency: 'USD' },
    taxes: { amountMinor: 20_000, currency: 'USD' },
    fetchedAt: '2026-08-26T12:00:00.000Z',
    expiresAt: '2099-08-26T12:30:00.000Z',
    ...overrides,
  };
}

/** Oferta atribuida a otro proveedor, para probar el enrutado por `provider.name`. */
function offerDe(code: string, overrides: Partial<Offer> = {}): Offer {
  return offer({ provider: { name: code, offerRef: `${code}-1` }, ...overrides });
}

interface Banco {
  service: SearchService;
  registry: FlightProviderRegistry;
  factories: Map<string, StubProviderFactory>;
  assertWithinQuota: ReturnType<typeof vi.fn>;
  instrument: ReturnType<typeof vi.fn>;
  getApplicableRules: ReturnType<typeof vi.fn>;
  cache: MemoryCacheAdapter;
  /** Traza de llamadas, para afirmar ORDEN y no sólo cantidad. */
  orden: string[];
  /** Búsquedas que llegaron al proveedor. */
  llamadas: (code?: string) => number;
  adapter: (code?: string, tenantId?: string) => ReturnType<StubProviderFactory['adapterFor']>;
}

function banco(
  opts: {
    /** Por defecto, un solo proveedor con el code del que se vende hoy. */
    providers?: StubFactoryOptions[];
    rules?: ApplicableRule[];
    quotaImpl?: () => Promise<void>;
    /**
     * Habilitación por tenant: `true` encendido, `false` sin decisión (manda la política) o una
     * decisión de la plataforma.
     */
    flags?: (tenantId: string, code: string) => boolean | ProviderEnablementDecision | undefined;
  } = {},
): Banco {
  const orden: string[] = [];
  const llamadas = new Map<string, number>();
  const factories = new Map<string, StubProviderFactory>();

  for (const spec of opts.providers ?? [{ code: PRINCIPAL }]) {
    const code = spec.code ?? PRINCIPAL;
    const impl = spec.searchImpl;
    const factory = new StubProviderFactory({
      ...spec,
      code,
      searchImpl: (c: FlightSearchCriteria, ctx: SearchContext) => {
        llamadas.set(code, (llamadas.get(code) ?? 0) + 1);
        orden.push('search');
        return impl ? impl(c, ctx) : Promise.resolve(spec.offers ?? [offerDe(code)]);
      },
    });

    // El registry resuelve credenciales por tenant; se traza para poder afirmar que la cuota
    // se comprueba ANTES de tocar la bóveda y el proveedor.
    const original = factory.resolveForTenant.bind(factory);
    vi.spyOn(factory, 'resolveForTenant').mockImplementation((tenantId: string) => {
      orden.push('forTenant');
      return original(tenantId);
    });

    factories.set(code, factory);
  }

  const registry = new FlightProviderRegistry([...factories.values()], {
    decisionFor: (tenantId, code) => {
      const d = opts.flags?.(tenantId, code);
      return Promise.resolve(d === true ? ENCENDIDO : d === false ? undefined : d);
    },
  });

  const assertWithinQuota = vi.fn(() => {
    orden.push('quota');
    return opts.quotaImpl ? opts.quotaImpl() : Promise.resolve();
  });

  const getApplicableRules = vi.fn(() => Promise.resolve(opts.rules ?? []));

  const instrument = vi.fn((_meta: unknown, run: () => Promise<unknown>) => run());

  const telemetry = { assertWithinQuota, instrument } as unknown as SearchTelemetryService;

  const cache = new MemoryCacheAdapter();

  const service = new SearchService(
    registry,
    { getApplicableRules } as unknown as PricingService,
    telemetry,
    new CircuitBreakerService(),
    cache,
  );

  return {
    service,
    registry,
    factories,
    assertWithinQuota,
    instrument,
    getApplicableRules,
    cache,
    orden,
    llamadas: (code = PRINCIPAL) => llamadas.get(code) ?? 0,
    adapter: (code = PRINCIPAL, tenantId = TENANT) => factories.get(code)!.adapterFor(tenantId),
  };
}

describe('SearchService.searchFlights', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  describe('caché', () => {
    it('miss: consulta al proveedor y devuelve sus ofertas', async () => {
      const b = banco();
      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(b.llamadas()).toBe(1);
      expect(res.offers).toHaveLength(1);
      expect(res.simulated).toBe(false);
    });

    it('hit: el mismo criterio y tenant no vuelve a golpear al proveedor', async () => {
      const b = banco();
      const primera = await b.service.searchFlights(criteria(), TENANT);
      const segunda = await b.service.searchFlights(criteria(), TENANT);

      expect(b.llamadas()).toBe(1);
      expect(segunda).toEqual(primera);
    });

    it('la cuota SÍ se comprueba en el hit de caché (no es un atajo gratis)', async () => {
      const b = banco();
      await b.service.searchFlights(criteria(), TENANT);
      await b.service.searchFlights(criteria(), TENANT);

      expect(b.assertWithinQuota).toHaveBeenCalledTimes(2);
    });

    it('criterios distintos son claves distintas', async () => {
      const b = banco();
      await b.service.searchFlights(criteria(), TENANT);
      await b.service.searchFlights(criteria({ destination: 'GRU' }), TENANT);

      expect(b.llamadas()).toBe(2);
    });

    it('la clave lleva el tenant: otro tenant no ve el resultado cacheado', async () => {
      const b = banco();
      await b.service.searchFlights(criteria(), TENANT);
      await b.service.searchFlights(criteria(), OTRO_TENANT);

      expect(b.llamadas()).toBe(2);
    });

    it('la clave lleva el SET de proveedores: activar uno invalida lo cacheado', async () => {
      // Sin los codes en la clave, el resultado "sin el proveedor B" se seguiría sirviendo
      // 90 s después de habilitar B, y nadie vería sus tarifas.
      let activo = false;
      const b = banco({
        providers: [{ code: PRINCIPAL }, { code: 'alfa-air', callPolicy: 'opt-in' }],
        flags: () => activo,
      });

      await b.service.searchFlights(criteria(), TENANT);
      expect(b.llamadas('alfa-air')).toBe(0);

      activo = true;
      const res = await b.service.searchFlights(criteria(), TENANT);
      expect(b.llamadas('alfa-air')).toBe(1);
      expect(res.offers).toHaveLength(2);
    });

    it('el TTL de caché de búsqueda es de 10 minutos (docs/platform/18)', async () => {
      vi.useFakeTimers();
      const b = banco();

      await b.service.searchFlights(criteria(), TENANT);
      vi.advanceTimersByTime(599_999);
      await b.service.searchFlights(criteria(), TENANT);
      expect(b.llamadas()).toBe(1);

      vi.advanceTimersByTime(1);
      await b.service.searchFlights(criteria(), TENANT);
      expect(b.llamadas()).toBe(2);
    });

    it('dos búsquedas idénticas a la vez salen UNA sola vez al proveedor', async () => {
      const b = banco();
      const [a, c] = await Promise.all([
        b.service.searchFlights(criteria(), TENANT),
        b.service.searchFlights(criteria(), TENANT),
      ]);
      expect(b.llamadas()).toBe(1);
      expect(c).toEqual(a);
    });

    it('un resultado con un proveedor AUSENTE no se cachea nunca', async () => {
      // El tenant puede estar cargando sus credenciales en este mismo momento: cachear la
      // ausencia le dejaría la pantalla sin ese proveedor minuto y medio después de guardarlas.
      const b = banco({
        providers: [{ code: PRINCIPAL }, { code: 'alfa-air', failResolve: true }],
      });

      const res = await b.service.searchFlights(criteria(), TENANT);
      expect(res.providers.find((p) => p.code === 'alfa-air')?.status).toBe('unavailable');

      await b.service.searchFlights(criteria(), TENANT);
      expect(b.llamadas()).toBe(2);
    });

    it('un resultado DEGRADADO tampoco se cachea', async () => {
      // Cachear una degradación congela 90 s la ausencia de un proveedor que quizá ya volvió.
      const b = banco({
        providers: [
          { code: PRINCIPAL },
          { code: 'alfa-air', searchImpl: () => Promise.reject(new Error('HTTP 503')) },
        ],
      });

      await b.service.searchFlights(criteria(), TENANT);
      await b.service.searchFlights(criteria(), TENANT);

      expect(b.llamadas(PRINCIPAL)).toBe(2);
    });
  });

  describe('cuota', () => {
    it('una búsqueda a N proveedores se instrumenta UNA vez, declarando los N códigos', async () => {
      // Una sola llamada = un solo `search_group_id` = una búsqueda en la cuota. Los códigos
      // van SUELTOS y no concatenados: la telemetría escribe una fila por cada uno.
      const b = banco({ providers: [{ code: PRINCIPAL }, { code: 'alfa-air' }] });
      await b.service.searchFlights(criteria(), TENANT);

      expect(b.instrument).toHaveBeenCalledTimes(1);
      expect(b.instrument.mock.calls[0]?.[0]).toMatchObject({
        vertical: 'flights',
        providerCodes: ['alfa-air', PRINCIPAL], // orden estable del registry
      });
    });

    it('el desglose por proveedor sale del parte de daños, con su latencia y sin los salteados', async () => {
      // Es lo que hace real la telemetría por proveedor: sin esto, la fila de cada uno
      // llevaría la duración y el conteo de la búsqueda entera.
      const b = banco({
        providers: [
          { code: PRINCIPAL },
          { code: 'alfa-air', searchImpl: () => Promise.reject(new Error('HTTP 503')) },
          { code: 'beta-air', callPolicy: 'opt-in' }, // no activado por el tenant => skipped
        ],
      });
      const res = await b.service.searchFlights(criteria(), TENANT);

      const breakdownOf = b.instrument.mock.calls[0]?.[4] as (r: unknown) => unknown[];
      const slices = breakdownOf(res) as {
        providerCode: string;
        durationMs: number;
        outcome: string;
        errorCode?: string;
      }[];

      expect(slices.map((s) => s.providerCode).sort()).toEqual(['alfa-air', PRINCIPAL]);
      expect(slices.find((s) => s.providerCode === PRINCIPAL)).toMatchObject({ outcome: 'ok' });
      expect(slices.find((s) => s.providerCode === 'alfa-air')).toMatchObject({
        outcome: 'error',
        errorCode: 'ProviderCallError',
      });
      // Medido por proveedor, también en el camino de error.
      for (const s of slices) expect(s.durationMs).toBeGreaterThanOrEqual(0);
    });

    it('se comprueba ANTES de resolver el adapter y de llamar al proveedor', async () => {
      const b = banco();
      await b.service.searchFlights(criteria(), TENANT);

      expect(b.orden).toEqual(['quota', 'forTenant', 'search']);
    });

    it('si la cuota se excedió no se toca al proveedor y se propaga el 403', async () => {
      const b = banco({
        quotaImpl: () => Promise.reject(new ForbiddenException('límite alcanzado')),
      });

      await expect(b.service.searchFlights(criteria(), TENANT)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(b.orden).toEqual(['quota']);
      expect(b.llamadas()).toBe(0);
    });
  });

  describe('apagón del proveedor', () => {
    it('con todos los proveedores caídos propaga un 502 tipado, no una lista vacía', async () => {
      const b = banco({
        providers: [{ code: PRINCIPAL, searchImpl: () => Promise.reject(new Error('HTTP 503')) }],
      });

      let err: unknown;
      try {
        await b.service.searchFlights(criteria(), TENANT);
      } catch (e) {
        err = e;
      }

      expect(err).toBeInstanceOf(AllFlightProvidersFailedError);
      const fallo = err as AllFlightProvidersFailedError;
      expect(fallo.getStatus()).toBe(HttpStatus.BAD_GATEWAY);
      expect(fallo.failures).toEqual([{ code: PRINCIPAL, reason: `[${PRINCIPAL}] HTTP 503` }]);
    });

    it('un fallo no se cachea: la siguiente búsqueda vuelve a intentar', async () => {
      let falla = true;
      const b = banco({
        providers: [
          {
            code: PRINCIPAL,
            searchImpl: () => (falla ? Promise.reject(new Error('HTTP 503')) : Promise.resolve([])),
          },
        ],
      });

      await expect(b.service.searchFlights(criteria(), TENANT)).rejects.toThrow('HTTP 503');
      falla = false;
      await expect(b.service.searchFlights(criteria(), TENANT)).resolves.toEqual({
        offers: [],
        simulated: false,
        providers: [{ code: PRINCIPAL, status: 'empty', count: 0, simulated: false }],
      });
      expect(b.llamadas()).toBe(2);
    });

    it('cero ofertas SIN fallo no es apagón: devuelve lista vacía', async () => {
      const b = banco({ providers: [{ code: PRINCIPAL, offers: [] }] });

      const res = await b.service.searchFlights(criteria(), TENANT);
      expect(res.offers).toEqual([]);
      expect(res.providers).toEqual([
        { code: PRINCIPAL, status: 'empty', count: 0, simulated: false },
      ]);
    });

    it('sin ningún proveedor habilitado no hay apagón ni error, pero sí explicación', async () => {
      // Una lista vacía y un parte vacío es lo que el vendedor lee como "no hay vuelos". El
      // parte lleva al proveedor ausente con su motivo, que es lo único accionable.
      const b = banco({ providers: [{ code: PRINCIPAL, failResolve: true }] });

      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(res.offers).toEqual([]);
      expect(res.simulated).toBe(false);
      expect(res.providers).toHaveLength(1);
      expect(res.providers[0]).toMatchObject({
        code: PRINCIPAL,
        status: 'unavailable',
        count: 0,
        simulated: false,
        unavailableReason: 'no-credentials',
      });
      expect(res.providers[0]?.reason).toContain('Credenciales');
    });

    it('tras 5 fallos el circuito abre y la 6ª búsqueda no llega al proveedor', async () => {
      const b = banco({
        providers: [{ code: PRINCIPAL, searchImpl: () => Promise.reject(new Error('HTTP 503')) }],
      });

      for (let i = 0; i < 5; i++) {
        await expect(b.service.searchFlights(criteria(), TENANT)).rejects.toThrow('HTTP 503');
      }
      expect(b.llamadas()).toBe(5);

      await expect(b.service.searchFlights(criteria(), TENANT)).rejects.toThrow(
        /latam-ndc.*no está respondiendo/,
      );
      expect(b.llamadas()).toBe(5);
    });
  });

  describe('degradación parcial', () => {
    it('un proveedor caído no tumba la búsqueda y aparece en `providers` con su motivo', async () => {
      // Antes, el array `failed` del fan-out se descartaba: el vendedor veía una lista más
      // corta y ninguna señal de que faltaba media oferta.
      const b = banco({
        providers: [
          { code: 'alfa-air', searchImpl: () => Promise.reject(new Error('HTTP 503')) },
          { code: PRINCIPAL },
        ],
      });

      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(res.offers).toHaveLength(1);
      expect(res.offers[0]?.provider.name).toBe(PRINCIPAL);
      expect(res.providers).toEqual([
        {
          code: 'alfa-air',
          status: 'error',
          count: 0,
          simulated: false,
          reason: '[alfa-air] HTTP 503',
        },
        { code: PRINCIPAL, status: 'ok', count: 1, simulated: false },
      ]);
    });

    it('un caído y los demás sin vuelos no es apagón: lista vacía con el caído en `providers`', async () => {
      // Producción, 2026-12-10: Sabre rechazó PVA → LET y el resto contestó sin vuelos; la
      // búsqueda entera salía como 502 con el error de Sabre, como si no hubiera nadie más.
      const b = banco({
        providers: [
          { code: 'alfa-air', searchImpl: () => Promise.reject(new Error('HTTP 503')) },
          { code: PRINCIPAL, offers: [] },
        ],
      });

      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(res.offers).toEqual([]);
      expect(res.providers).toEqual([
        {
          code: 'alfa-air',
          status: 'error',
          count: 0,
          simulated: false,
          reason: '[alfa-air] HTTP 503',
        },
        { code: PRINCIPAL, status: 'empty', count: 0, simulated: false },
      ]);
    });

    it('los proveedores se consultan en PARALELO, no uno después del otro', async () => {
      // El paralelismo se prueba por dependencia mutua y no por reloj: alfa sólo puede
      // terminar después de que el principal haya arrancado. Si el fan-out fuera secuencial,
      // esto se queda colgado en vez de dar un flake.
      let arrancoPrincipal: () => void = () => undefined;
      const principalArranco = new Promise<void>((resolve) => {
        arrancoPrincipal = resolve;
      });

      const b = banco({
        providers: [
          {
            code: 'alfa-air',
            searchImpl: async () => {
              await principalArranco;
              return [offerDe('alfa-air')];
            },
          },
          {
            code: PRINCIPAL,
            searchImpl: () => {
              arrancoPrincipal();
              return Promise.resolve([offer()]);
            },
          },
        ],
      });

      const res = await b.service.searchFlights(criteria(), TENANT);
      expect(res.offers).toHaveLength(2);
    });

    it('un proveedor AUSENTE sale nombrado en el parte, con el motivo', async () => {
      // El encargo del founder en una línea: antes el proveedor sin credenciales devolvía
      // tarifas inventadas; ahora no devuelve nada, y la pantalla tiene que poder decir por qué
      // hay menos ofertas en vez de dejar al vendedor leyéndolo como "no hay vuelos".
      const b = banco({
        providers: [{ code: 'alfa-air', failResolve: true }, { code: PRINCIPAL }],
      });

      const res = await b.service.searchFlights(criteria(), TENANT);

      const ausente = res.providers.find((p) => p.code === 'alfa-air');
      expect(ausente?.status).toBe('unavailable');
      expect(ausente?.count).toBe(0);
      expect(ausente?.unavailableReason).toBe('no-credentials');
      expect(ausente?.reason).toContain('Credenciales');
      // Y no se cuela ni una oferta suya.
      expect(res.offers.some((o) => o.provider.name === 'alfa-air')).toBe(false);
    });

    it('ningún proveedor puede salir marcado como simulado, pase lo que pase', async () => {
      // `simulated` es residuo de transición: se conserva en el sobre porque `apps/web-b2b` lo
      // lee, y no puede volver a encenderse. Se barren los cinco estados que produce el parte.
      const b = banco({
        providers: [
          { code: PRINCIPAL },
          { code: 'alfa-air', searchImpl: () => Promise.resolve([]) },
          { code: 'beta-air', searchImpl: () => Promise.reject(new Error('HTTP 503')) },
          { code: 'delta-air', callPolicy: 'opt-in' },
          { code: 'gama-air', failResolve: true },
        ],
      });

      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(new Set(res.providers.map((p) => p.status))).toEqual(
        new Set(['ok', 'empty', 'error', 'skipped', 'unavailable']),
      );
      expect(res.providers.map((p) => p.simulated)).toEqual(res.providers.map(() => false));
      expect(res.simulated).toBe(false);
    });
  });

  describe('callPolicy', () => {
    it("'opt-in' con el flag apagado no recibe NINGUNA llamada y sale como 'skipped'", async () => {
      const b = banco({
        providers: [{ code: PRINCIPAL }, { code: 'alfa-air', callPolicy: 'opt-in' }],
        flags: () => false,
      });

      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(b.llamadas('alfa-air')).toBe(0);
      expect(res.providers).toContainEqual({
        code: 'alfa-air',
        status: 'skipped',
        count: 0,
        simulated: false,
        skipReason: 'opt-in-disabled',
      });
    });

    it('un proveedor que la plataforma apagó para el tenant sale skipped con su motivo, sin llamarlo', async () => {
      const b = banco({
        providers: [{ code: PRINCIPAL }, { code: 'alfa-air' }],
        flags: (tenantId, code) => (code === 'alfa-air' ? apagadoPara(tenantId) : undefined),
      });

      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(b.llamadas('alfa-air')).toBe(0);
      expect(b.llamadas(PRINCIPAL)).toBe(1);
      expect(res.providers).toContainEqual({
        code: 'alfa-air',
        status: 'skipped',
        count: 0,
        simulated: false,
        skipReason: 'platform-disabled',
        reason: PLATFORM_DISABLED_TEXT,
      });
    });

    it("'fallback' no se llama si la primera ola ya trajo suficientes ofertas", async () => {
      const muchas = [1, 2, 3, 4, 5].map((n) => offer({ id: `offer-${n}` }));
      const b = banco({
        providers: [
          { code: PRINCIPAL, offers: muchas },
          { code: 'alfa-air', callPolicy: 'fallback' },
        ],
      });

      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(b.llamadas('alfa-air')).toBe(0);
      expect(res.providers).toContainEqual({
        code: 'alfa-air',
        status: 'skipped',
        count: 0,
        simulated: false,
        skipReason: 'fallback-not-needed',
      });
    });

    it("'fallback' SÍ se llama cuando la primera ola trae poco", async () => {
      const b = banco({
        providers: [
          { code: PRINCIPAL, offers: [offer()] },
          { code: 'alfa-air', callPolicy: 'fallback' },
        ],
      });

      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(b.llamadas('alfa-air')).toBe(1);
      expect(res.offers).toHaveLength(2);
    });

    it("las tarifas de una cuenta de pruebas no cuentan para saltarse el 'fallback'", async () => {
      // Cinco tarifas de pruebas en la primera ola no son cinco tarifas vendibles: el respaldo
      // real tiene que salir igual, o el vendedor sólo vería lo que no emite un tiquete válido.
      const muchas = [1, 2, 3, 4, 5].map((n) => offer({ id: `offer-${n}` }));
      const b = banco({
        providers: [
          { code: PRINCIPAL, offers: muchas, providerEnvironment: 'test' },
          { code: 'alfa-air', callPolicy: 'fallback' },
        ],
      });

      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(b.llamadas('alfa-air')).toBe(1);
      expect(res.offers.some((o) => o.provider.name === 'alfa-air')).toBe(true);
    });

    it('si la ola de fallback también falla, el error queda visible en `providers`', async () => {
      const b = banco({
        providers: [
          { code: PRINCIPAL, offers: [offer()] },
          {
            code: 'alfa-air',
            callPolicy: 'fallback',
            searchImpl: () => Promise.reject(new Error('HTTP 500')),
          },
        ],
      });

      const res = await b.service.searchFlights(criteria(), TENANT);
      expect(res.offers).toHaveLength(1);
      expect(res.providers[0]).toMatchObject({ code: 'alfa-air', status: 'error' });
    });
  });

  describe('regresión cero de contenido', () => {
    it('(a) con un solo proveedor, `offers[]` es exactamente el de antes del refactor', async () => {
      const b = banco({ rules: [regla(1_000)] });
      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(res.offers).toEqual([
        {
          id: '33333333-3333-4333-8333-333333333333',
          tenantId: TENANT,
          products: ['flight'],
          provider: { name: PRINCIPAL, offerRef: `${PRINCIPAL}-1` },
          total: { amountMinor: 100_000, currency: 'USD' },
          baseFare: { amountMinor: 80_000, currency: 'USD' },
          taxes: { amountMinor: 20_000, currency: 'USD' },
          fetchedAt: '2026-08-26T12:00:00.000Z',
          expiresAt: '2099-08-26T12:30:00.000Z',
          pricing: {
            costMinor: 100_000,
            finalMinor: 110_000,
            ownMarkupMinor: 10_000,
            currency: 'USD',
          },
        },
      ]);
    });

    it('(b) el sobre CRECE de forma aditiva: `offers` y `simulated` siguen, `providers` se suma', async () => {
      const b = banco();
      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(Object.keys(res).sort()).toEqual(['offers', 'providers', 'simulated']);
      expect(typeof res.simulated).toBe('boolean');
      expect(Array.isArray(res.offers)).toBe(true);
    });

    it('`providers[]` sale en orden estable, alfabético por code', async () => {
      const b = banco({
        providers: [{ code: 'zeta-air' }, { code: PRINCIPAL }, { code: 'alfa-air' }],
      });

      const res = await b.service.searchFlights(criteria(), TENANT);
      expect(res.providers.map((p) => p.code)).toEqual(['alfa-air', 'latam-ndc', 'zeta-air']);
    });
  });

  describe('withPricing', () => {
    it('sin reglas aplicables devuelve las ofertas intactas (sin `pricing`)', async () => {
      const b = banco();
      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(res.offers[0]?.pricing).toBeUndefined();
      expect(res.offers[0]?.total.amountMinor).toBe(100_000);
    });

    it('con reglas adjunta la vista acotada al tenant y NO muta `total`', async () => {
      const b = banco({ rules: [regla(1_000)] });
      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(res.offers[0]?.pricing).toEqual({
        costMinor: 100_000,
        finalMinor: 110_000,
        ownMarkupMinor: 10_000,
        currency: 'USD',
      });
      // `total` sigue siendo el NETO del proveedor: es lo que se reserva.
      expect(res.offers[0]?.total.amountMinor).toBe(100_000);
    });

    it('el markup de un ancestro va a `costMinor`, no al margen propio', async () => {
      const b = banco({
        rules: [
          {
            tenantId: 'consolidador',
            tenantName: 'cons',
            level: 1,
            ruleType: 'fixed',
            valueMinor: 5_000,
          },
          regla(1_000),
        ],
      });
      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(res.offers[0]?.pricing).toEqual({
        costMinor: 105_000,
        finalMinor: 115_500,
        ownMarkupMinor: 10_500,
        currency: 'USD',
      });
    });

    it('las reglas se piden UNA vez por búsqueda, no una por oferta ni una por proveedor', async () => {
      const b = banco({
        rules: [regla(1_000)],
        providers: [
          {
            code: PRINCIPAL,
            offers: [offer(), offer({ id: '44444444-4444-4444-8444-444444444444' })],
          },
          { code: 'alfa-air' },
        ],
      });
      await b.service.searchFlights(criteria(), TENANT);

      expect(b.getApplicableRules).toHaveBeenCalledTimes(1);
      expect(b.getApplicableRules).toHaveBeenCalledWith(TENANT, 'flights');
    });
  });

  describe('entorno de la cuenta del proveedor', () => {
    it('las tarifas de una cuenta de pruebas salen marcadas `test`; las de una real, sin marca', async () => {
      const b = banco({
        providers: [
          { code: PRINCIPAL, providerEnvironment: 'live' },
          { code: 'alfa-air', providerEnvironment: 'test' },
        ],
      });

      const res = await b.service.searchFlights(criteria(), TENANT);

      const deAlfa = res.offers.find((o) => o.provider.name === 'alfa-air');
      const dePrincipal = res.offers.find((o) => o.provider.name === PRINCIPAL);
      expect(deAlfa?.provider.environment).toBe('test');
      expect(dePrincipal?.provider).not.toHaveProperty('environment');
    });

    it('un factory que no declara entorno se lee como real: sin marca', async () => {
      const b = banco();

      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(res.offers[0]?.provider).not.toHaveProperty('environment');
    });

    it('lo que diga el ACL no cuenta: la marca sale de la cuenta resuelta', async () => {
      // Un ACL no sabe con qué cuenta lo construyeron. Si escribiera el campo, se ignora en los
      // dos sentidos: ni puede desmarcar una tarifa de pruebas ni marcar una real.
      const b = banco({
        providers: [
          {
            code: PRINCIPAL,
            providerEnvironment: 'live',
            offers: [
              offer({
                provider: { name: PRINCIPAL, offerRef: 'P-1', environment: 'test' },
              }),
            ],
          },
          {
            code: 'alfa-air',
            providerEnvironment: 'test',
            offers: [
              offerDe('alfa-air', {
                id: '44444444-4444-4444-8444-444444444444',
                provider: { name: 'alfa-air', offerRef: 'A-1', environment: 'live' },
              }),
            ],
          },
        ],
      });

      const res = await b.service.searchFlights(criteria(), TENANT);

      expect(res.offers.find((o) => o.provider.name === PRINCIPAL)?.provider).not.toHaveProperty(
        'environment',
      );
      expect(res.offers.find((o) => o.provider.name === 'alfa-air')?.provider.environment).toBe(
        'test',
      );
    });

    it('la marca viaja en la respuesta cacheada', async () => {
      const b = banco({ providers: [{ code: PRINCIPAL, providerEnvironment: 'test' }] });

      await b.service.searchFlights(criteria(), TENANT);
      const segunda = await b.service.searchFlights(criteria(), TENANT);

      expect(b.llamadas()).toBe(1);
      expect(segunda.offers[0]?.provider.environment).toBe('test');
    });

    it('si la cuenta cambia de entorno dentro del TTL, la caché no sirve la marca de la otra', async () => {
      const b = banco({ providers: [{ code: PRINCIPAL, providerEnvironment: 'test' }] });
      const factory = b.factories.get(PRINCIPAL)!;

      const deprueba = await b.service.searchFlights(criteria(), TENANT);
      // La misma cuenta, ya en producción: el factory la resuelve `live`.
      vi.spyOn(factory, 'resolveForTenant').mockImplementation((tenantId: string) =>
        Promise.resolve({
          adapter: factory.adapterFor(tenantId),
          credentialSource: 'own',
          providerEnvironment: 'live',
        }),
      );
      const real = await b.service.searchFlights(criteria(), TENANT);

      expect(b.llamadas()).toBe(2);
      expect(deprueba.offers[0]?.provider.environment).toBe('test');
      expect(real.offers[0]?.provider).not.toHaveProperty('environment');
    });
  });
});

describe('SearchService.priceOffer', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('revalida contra el proveedor y aplica el waterfall al resultado', async () => {
    const b = banco({ rules: [regla(1_000)] });

    const res = await b.service.priceOffer(offer(), criteria(), TENANT);

    expect(b.adapter().priceOffer).toHaveBeenCalledTimes(1);
    expect(res.priceChanged).toBe(false);
    expect(res.offer.pricing?.finalMinor).toBe(110_000);
    expect(res.offer.total.amountMinor).toBe(100_000);
  });

  it('enruta por `provider.name`: la oferta de un proveedor NO se revalida contra otro', async () => {
    // Bug R-07: antes iba siempre al único proveedor inyectado, así que con dos proveedores
    // se revalidaba la oferta de uno contra el otro.
    const b = banco({ providers: [{ code: PRINCIPAL }, { code: 'alfa-air' }] });

    await b.service.priceOffer(offerDe('alfa-air'), criteria(), TENANT);

    expect(b.adapter('alfa-air').priceOffer).toHaveBeenCalledTimes(1);
    expect(b.adapter(PRINCIPAL).priceOffer).not.toHaveBeenCalled();
  });

  it('una oferta de un proveedor que la plataforma apagó para el tenant es 400 sin llamarlo', async () => {
    const b = banco({ flags: (tenantId) => apagadoPara(tenantId) });

    await expect(b.service.priceOffer(offer(), criteria(), TENANT)).rejects.toBeInstanceOf(
      ProviderDisabledByPlatformError,
    );
    expect(b.adapter().priceOffer).not.toHaveBeenCalled();
    expect(b.orden).toEqual([]);
  });

  it('una oferta de un proveedor no habilitado es 400 con mensaje, no un 500', async () => {
    const b = banco();

    await expect(
      b.service.priceOffer(offerDe('proveedor-fantasma'), criteria(), TENANT),
    ).rejects.toBeInstanceOf(ProviderNotAvailableError);
  });

  it('sin reglas devuelve la oferta del proveedor tal cual', async () => {
    const b = banco();
    const res = await b.service.priceOffer(offer(), criteria(), TENANT);

    expect(res.offer.pricing).toBeUndefined();
  });

  it('la oferta revalidada de una cuenta de pruebas sale marcada aunque el navegador la desmarque', async () => {
    const b = banco({ providers: [{ code: PRINCIPAL, providerEnvironment: 'test' }] });

    // Lo que manda el navegador: la oferta sin la marca (o con `live`). El stub la devuelve tal
    // cual, como haría un ACL que construye la respuesta sobre la oferta de entrada.
    const res = await b.service.priceOffer(
      offer({ provider: { name: PRINCIPAL, offerRef: 'OFFER-1', environment: 'live' } }),
      criteria(),
      TENANT,
    );

    expect(res.offer.provider.environment).toBe('test');
  });

  it('la oferta revalidada de una cuenta real no lleva marca, la mande quien la mande', async () => {
    const b = banco({ rules: [regla(1_000)] });

    const res = await b.service.priceOffer(
      offer({ provider: { name: PRINCIPAL, offerRef: 'OFFER-1', environment: 'test' } }),
      criteria(),
      TENANT,
    );

    expect(res.offer.provider).not.toHaveProperty('environment');
    // La marca se resuelve ANTES del waterfall: el precio de venta sigue saliendo.
    expect(res.offer.pricing?.finalMinor).toBe(110_000);
  });

  it('NO pasa por cuota, por caché ni por el circuito (comportamiento actual)', async () => {
    const b = banco();
    await b.service.priceOffer(offer(), criteria(), TENANT);

    // La revalidación de precio no consume cuota ni está protegida por el breaker: es una
    // asimetría real respecto de `searchFlights`, documentada acá para que el refactor la
    // vea. Ver `discrepancies` del PR-1.
    expect(b.assertWithinQuota).not.toHaveBeenCalled();
    expect(b.orden).toEqual(['forTenant']);
  });
});

function regla(valueMinor: number): ApplicableRule {
  return { tenantId: TENANT, tenantName: 'agencia', level: 1, ruleType: 'percentage', valueMinor };
}

describe('SearchService.searchReturns', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const idaYVuelta = () => criteria({ returnDate: '2026-11-17' });

  it('un proveedor que no sabe anclar responde `supported: false` sin llamar a nadie', async () => {
    const b = banco();

    const res = await b.service.searchReturns(offer(), idaYVuelta(), TENANT);

    expect(res).toEqual({ supported: false, offers: [] });
    expect(b.assertWithinQuota).not.toHaveBeenCalled();
  });

  it('enruta al proveedor que emitió la ida, cobra cuota y aplica el waterfall', async () => {
    const b = banco({ rules: [regla(1_000)] });
    const vuelta = offer({ id: '7f1c2b0a-1a2b-4c3d-8e9f-0a1b2c3d4e5f' });
    const searchReturns = vi.fn(() => Promise.resolve([vuelta]));
    Object.assign(b.adapter(), { searchReturns });

    const res = await b.service.searchReturns(offer(), idaYVuelta(), TENANT);

    expect(searchReturns).toHaveBeenCalledWith(idaYVuelta(), offer(), { tenantId: TENANT });
    expect(b.assertWithinQuota).toHaveBeenCalledTimes(1);
    expect(res.supported).toBe(true);
    expect(res.offers[0]?.pricing?.finalMinor).toBe(110_000);
  });

  it('las vueltas de una cuenta de pruebas salen marcadas', async () => {
    const b = banco({ providers: [{ code: PRINCIPAL, providerEnvironment: 'test' }] });
    Object.assign(b.adapter(), { searchReturns: vi.fn(() => Promise.resolve([offer()])) });

    const res = await b.service.searchReturns(offer(), idaYVuelta(), TENANT);

    expect(res.offers[0]?.provider.environment).toBe('test');
  });

  it('rechaza una ida de otra agencia y una búsqueda sin vuelta', async () => {
    const b = banco();
    Object.assign(b.adapter(), { searchReturns: vi.fn(() => Promise.resolve([])) });

    await expect(
      b.service.searchReturns(offer({ tenantId: OTRO_TENANT }), idaYVuelta(), TENANT),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(b.service.searchReturns(offer(), criteria(), TENANT)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('SearchService: circuito por cuenta (BYOC)', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  const rechazada = () =>
    Object.assign(new Error('401'), {
      failure: { circuit: 'OPEN_ACCOUNT', kind: 'CREDENTIALS_INVALID' },
    });

  it('la credencial rechazada de una agencia no abre el circuito del proveedor para la red', async () => {
    const b = banco({
      providers: [
        {
          code: PRINCIPAL,
          accountId: 'cuenta-mala',
          searchImpl: () => Promise.reject(rechazada()),
        },
      ],
    });

    for (const dia of ['10', '11', '12', '13', '14', '15']) {
      await b.service
        .searchFlights(criteria({ departureDate: `2026-11-${dia}` }), TENANT)
        .catch(() => undefined);
    }
    // La cuenta quedó suspendida tras el primer rechazo: las demás ni salieron al proveedor.
    expect(b.llamadas()).toBe(1);

    const breaker = (b.service as unknown as { breaker: CircuitBreakerService }).breaker;
    expect(breaker.snapshot()[PRINCIPAL]).toEqual({ state: 'closed', failures: 0 });
    expect(breaker.adminSnapshot()[PRINCIPAL]?.suspendedAccounts).toBe(1);
  });

  it('la huella cambia con la versión de la cuenta y nunca es el id de la cuenta en claro', () => {
    const a = circuitOptionsOf({ accountId: 'acc-1', accountUpdatedAt: new Date(1) });
    const b2 = circuitOptionsOf({ accountId: 'acc-1', accountUpdatedAt: new Date(2) });
    expect(a.accountRef).toMatch(/^[0-9a-f]{16}$/);
    expect(a.accountRef).not.toBe(b2.accountRef);
    expect(circuitOptionsOf({})).toEqual({});
  });
});

describe('SearchService: plazo total de la búsqueda', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('el plazo se lee del entorno sólo si es un entero razonable', () => {
    expect(flightSearchBudgetMs(undefined)).toBe(FLIGHT_SEARCH_BUDGET_MS_DEFAULT);
    expect(FLIGHT_SEARCH_BUDGET_MS_DEFAULT).toBe(20_000);
    expect(flightSearchBudgetMs('8000')).toBe(8_000);
    expect(flightSearchBudgetMs(' ')).toBe(20_000);
    expect(flightSearchBudgetMs('abc')).toBe(20_000);
    expect(flightSearchBudgetMs('1.5')).toBe(20_000);
    expect(flightSearchBudgetMs('0')).toBe(20_000);
    expect(flightSearchBudgetMs('999999999')).toBe(20_000);
  });

  it('un proveedor colgado sale como error por tiempo y se devuelve lo que llegó', async () => {
    vi.useFakeTimers();
    vi.stubEnv('FLIGHT_SEARCH_BUDGET_MS', '5000');
    let soltar!: (o: Offer[]) => void;
    let fallarTarde!: (e: Error) => void;
    const b = banco({
      providers: [
        { code: PRINCIPAL },
        { code: 'alfa-air', searchImpl: () => new Promise((resolve) => (soltar = resolve)) },
        {
          code: 'beta-air',
          searchImpl: () => new Promise((_resolve, reject) => (fallarTarde = reject)),
        },
      ],
    });
    const rechazosSinManejar = vi.fn();
    process.on('unhandledRejection', rechazosSinManejar);

    const pendiente = b.service.searchFlights(criteria(), TENANT);
    await vi.advanceTimersByTimeAsync(5_000);
    const res = await pendiente;

    expect(res.offers.map((o) => o.provider.name)).toEqual([PRINCIPAL]);
    const alfa = res.providers.find((p) => p.code === 'alfa-air');
    expect(alfa?.status).toBe('error');
    expect(alfa?.reason).toContain('No respondió en 5 s');
    expect(res.providers.find((p) => p.code === 'beta-air')?.status).toBe('error');

    // Lo que llega tarde no cambia una respuesta ya armada ni queda sin manejar.
    soltar([offerDe('alfa-air')]);
    fallarTarde(new Error('tarde'));
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 10));
    process.off('unhandledRejection', rechazosSinManejar);
    expect(rechazosSinManejar).not.toHaveBeenCalled();
    expect(res.providers.find((p) => p.code === 'alfa-air')?.count).toBe(0);
  });

  it('sin tiempo restante, el de respaldo no se llama', async () => {
    vi.useFakeTimers();
    vi.stubEnv('FLIGHT_SEARCH_BUDGET_MS', '2000');
    const b = banco({
      providers: [
        {
          code: PRINCIPAL,
          searchImpl: () => new Promise((resolve) => setTimeout(() => resolve([offer()]), 2_500)),
        },
        { code: 'alfa-air', callPolicy: 'fallback' },
      ],
    });

    const pendiente = b.service.searchFlights(criteria(), TENANT);
    const resultado = pendiente.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await resultado).toBeInstanceOf(AllFlightProvidersFailedError);
    expect(b.llamadas('alfa-air')).toBe(0);
  });
});

describe('SearchService: respaldo según lo cotizable', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('diez tarifas en otra moneda no ahorran el proveedor de respaldo', async () => {
    const enBrl = Array.from({ length: 10 }, (_, i) =>
      offer({
        id: `4444444${i}-4444-4444-8444-444444444444`,
        total: { amountMinor: 100_000 + i, currency: 'BRL' },
      }),
    );
    const b = banco({
      providers: [
        { code: PRINCIPAL, offers: enBrl },
        { code: 'alfa-air', callPolicy: 'fallback' },
      ],
    });

    const res = await b.service.searchFlights(criteria(), TENANT);

    expect(b.llamadas('alfa-air')).toBe(1);
    expect(res.offers.map((o) => o.provider.name)).toEqual(['alfa-air']);
  });
});

describe('SearchService: la caché no sirve ofertas vencidas', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('el TTL se acorta hasta poco antes de que venza la primera oferta', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));
    const b = banco({
      providers: [{ code: PRINCIPAL, offers: [offer({ expiresAt: '2026-12-01T12:03:00.000Z' })] }],
    });

    await b.service.searchFlights(criteria(), TENANT);
    vi.advanceTimersByTime(119_000);
    await b.service.searchFlights(criteria(), TENANT);
    expect(b.llamadas()).toBe(1);

    // 3 min de vida menos 1 de margen: a los 120 s ya no se sirve.
    vi.advanceTimersByTime(1_000);
    await b.service.searchFlights(criteria(), TENANT);
    expect(b.llamadas()).toBe(2);
  });

  it('una oferta por vencer no se cachea', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));
    const b = banco({
      providers: [{ code: PRINCIPAL, offers: [offer({ expiresAt: '2026-12-01T12:00:30.000Z' })] }],
    });
    await b.service.searchFlights(criteria(), TENANT);
    await b.service.searchFlights(criteria(), TENANT);
    expect(b.llamadas()).toBe(2);
  });

  it('en un hit se quitan las vencidas y se ajusta el conteo del proveedor', () => {
    const now = Date.parse('2026-12-01T12:00:00.000Z');
    const viva = offer({ expiresAt: '2026-12-01T12:30:00.000Z' });
    const vencida = offer({
      id: '55555555-5555-4555-8555-555555555555',
      expiresAt: '2026-12-01T12:00:10.000Z',
    });
    const ok = { code: PRINCIPAL, status: 'ok' as const, count: 2, simulated: false as const };

    const fresco = freshFromCache(
      { offers: [viva, vencida], simulated: false, providers: [ok] },
      now,
    );
    expect(fresco?.offers).toEqual([viva]);
    expect(fresco?.providers[0]?.count).toBe(1);

    expect(
      freshFromCache(
        { offers: [vencida], simulated: false, providers: [{ ...ok, count: 1 }] },
        now,
      ),
    ).toBeNull();
    expect(
      freshFromCache(
        { offers: [viva, vencida], simulated: false, providers: [{ ...ok, count: 1 }] },
        now,
      ),
    ).toBeNull();
    expect(searchCacheTtlSeconds([], now)).toBe(600);
    expect(searchCacheTtlSeconds([offer({ expiresAt: 'basura' })], now)).toBe(0);
  });
});

describe('SearchService: la clave de caché sigue a la cuenta y al pricing', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('editar la cuenta del proveedor invalida lo cacheado con la anterior', async () => {
    const b = banco({
      providers: [{ code: PRINCIPAL, accountId: 'acc-1', accountUpdatedAt: new Date(1) }],
    });
    await b.service.searchFlights(criteria(), TENANT);
    await b.service.searchFlights(criteria(), TENANT);
    expect(b.llamadas()).toBe(1);

    const opts = (b.factories.get(PRINCIPAL) as unknown as { opts: StubFactoryOptions }).opts;
    opts.accountUpdatedAt = new Date(2);
    await b.service.searchFlights(criteria(), TENANT);
    expect(b.llamadas()).toBe(2);
  });

  it('un hit aplica las reglas de pricing vigentes, no las del momento de cachear', async () => {
    const b = banco();
    await b.service.searchFlights(criteria(), TENANT);
    b.getApplicableRules.mockImplementation(() => Promise.resolve([regla(1_000)]));

    const hit = await b.service.searchFlights(criteria(), TENANT);
    expect(b.llamadas()).toBe(1);
    expect(hit.offers[0]?.pricing?.finalMinor).toBe(110_000);

    b.getApplicableRules.mockImplementation(() => Promise.resolve([]));
    const sinReglas = await b.service.searchFlights(criteria(), TENANT);
    expect(sinReglas.offers[0]?.pricing).toBeUndefined();
  });
});

describe('SearchService.priceOffer: dueño y pricing del servidor', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  const inventado = { costMinor: 1, finalMinor: 1, ownMarkupMinor: 0, currency: 'USD' };

  it('rechaza una oferta de otra agencia sin llamar al proveedor', async () => {
    const b = banco();
    await expect(
      b.service.priceOffer(offer({ tenantId: OTRO_TENANT }), criteria(), TENANT),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(b.adapter().priceOffer).not.toHaveBeenCalled();
  });

  it('sin reglas, el pricing del navegador no sobrevive a la revalidación', async () => {
    const b = banco();
    const res = await b.service.priceOffer(offer({ pricing: inventado }), criteria(), TENANT);

    expect(res.offer.pricing).toBeUndefined();
    const enviada = b.adapter().priceOffer.mock.calls[0]?.[0];
    expect(enviada).not.toHaveProperty('pricing');
  });

  it('con reglas, el pricing es el que calcula el servidor', async () => {
    const b = banco({ rules: [regla(1_000)] });
    const res = await b.service.priceOffer(offer({ pricing: inventado }), criteria(), TENANT);
    expect(res.offer.pricing?.finalMinor).toBe(110_000);
  });
});

describe('SearchService: vueltas y más tarifas dejan fila en search_logs', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('searchReturns se instrumenta con el proveedor que consultó', async () => {
    const b = banco();
    Object.assign(b.adapter(), { searchReturns: vi.fn(() => Promise.resolve([offer()])) });

    await b.service.searchReturns(offer(), criteria({ returnDate: '2026-11-17' }), TENANT);

    expect(b.instrument).toHaveBeenCalledTimes(1);
    expect(b.instrument.mock.calls[0]?.[0]).toMatchObject({
      tenantId: TENANT,
      vertical: 'flights',
      providerCodes: [PRINCIPAL],
      criteria: { origin: 'BOG', destination: 'LIM', adults: 1 },
    });
  });

  it('searchMoreFares se instrumenta una vez por consulta al proveedor (no en el hit)', async () => {
    const b = banco();
    Object.assign(b.adapter(), { searchMoreFares: vi.fn(() => Promise.resolve([offer()])) });
    const request = { carrier: 'LA', leg: 0, known: [offer()] };

    await b.service.searchMoreFares(criteria(), request, TENANT);
    await b.service.searchMoreFares(criteria(), request, TENANT);

    expect(b.instrument).toHaveBeenCalledTimes(1);
    expect(b.instrument.mock.calls[0]?.[0]).toMatchObject({ providerCodes: [PRINCIPAL] });
  });
});

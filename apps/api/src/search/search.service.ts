import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import type { CachePort } from '@sales-travel/core';
import { createHash } from 'node:crypto';
import type { Offer, SeatMap } from '@sales-travel/canonical';
import type {
  FlightMoreFaresRequest,
  FlightSearchCriteria,
  OfferPriceResult,
} from '@sales-travel/domain';
import { FlightProviderRegistry } from '../providers/flight-provider.registry.js';
import {
  AllFlightProvidersFailedError,
  ProviderCallError,
  SIMULATED_RESIDUE,
  SeatSelectionNotAvailableError,
  supportsSeatMap,
  type FlightProviderAdapter,
  type ProviderOutcome,
  type ResolvedProvider,
  type SkippedProvider,
  type UnavailableProvider,
} from '../providers/provider.types.js';
import { isTestOffer, stampProviderEnvironment } from '../providers/provider-environment.js';
import {
  PricingService,
  applyCascade,
  rulesForCurrency,
  toTenantView,
} from '../pricing/pricing.service.js';
import { CircuitBreakerService, type CircuitCallOptions } from './circuit-breaker.service.js';
import { SearchTelemetryService, type ProviderSearchSlice } from './search-telemetry.service.js';
import { SEARCH_CACHE } from './search-cache.adapter.js';
import { foldProviderStatus, type ProviderStatus } from './provider-status.fold.js';
import { dedupeFlightOffers } from './offer-dedupe.js';
import { fanOut, type ProviderRun } from './provider-fanout.js';

/** Ventana de conveniencia. Corta a proposito: las tarifas cambian. */
/**
 * 10 minutos (docs/platform/18). Es seguro porque el precio se revalida con el proveedor al elegir
 * la tarifa (`offer-price`) antes de reservar: la caché sólo evita repetir la BÚSQUEDA, que es lo
 * que se paga y casi nunca se vende. Antes eran 90 s en memoria y se perdían en cada deploy.
 */
const SEARCH_CACHE_TTL_SECONDS = 600;

/**
 * Margen antes del vencimiento de una oferta: una que vence en segundos no llega a revalidarse, así
 * que servirla desde la caché sólo le cambia al vendedor un error ahora por uno al elegirla.
 */
const OFFER_EXPIRY_MARGIN_MS = 60_000;

/**
 * Plazo total de una búsqueda de vuelos, por defecto. Vencido, el proveedor que siga sin responder
 * sale como `error` y se devuelve lo que llegó: sin plazo, la búsqueda duraba el timeout propio del
 * proveedor más lento (45 s el de Travelport) y el vendedor no llegaba a vender en 2 minutos.
 */
export const FLIGHT_SEARCH_BUDGET_MS_DEFAULT = 20_000;
const FLIGHT_SEARCH_BUDGET_MS_MIN = 1_000;
const FLIGHT_SEARCH_BUDGET_MS_MAX = 120_000;

/**
 * `FLIGHT_SEARCH_BUDGET_MS` del entorno, si es un entero razonable; si no, el de por defecto. Un
 * valor roto no puede dejar la búsqueda sin plazo ni con uno que corte a todos al instante.
 */
export function flightSearchBudgetMs(
  raw: string | undefined = process.env['FLIGHT_SEARCH_BUDGET_MS'],
): number {
  if (raw === undefined || raw.trim() === '') return FLIGHT_SEARCH_BUDGET_MS_DEFAULT;
  const ms = Number(raw.trim());
  if (
    !Number.isInteger(ms) ||
    ms < FLIGHT_SEARCH_BUDGET_MS_MIN ||
    ms > FLIGHT_SEARCH_BUDGET_MS_MAX
  ) {
    return FLIGHT_SEARCH_BUDGET_MS_DEFAULT;
  }
  return ms;
}

function budgetTimeoutReason(budgetMs: number): string {
  return `No respondió en ${Math.round(budgetMs / 1_000)} s y la búsqueda siguió sin sus vuelos. Busca de nuevo para volver a consultarlo.`;
}

/** Más tarifas de un vuelo: misma ventana que la búsqueda de la que salen. */
const MORE_FARES_CACHE_TTL_SECONDS = 600;

/** Ventana del estado de proveedores que ve la agencia. */
const PROVIDER_STATUS_WINDOW_HOURS = 6;

/**
 * Por debajo de esta cantidad de ofertas, la primera ola se considera insuficiente y se
 * llama a los proveedores marcados como `fallback`. Es el pomo con el que se controla el
 * coste de un proveedor que cobra por consulta: subirlo lo llama más, bajarlo menos.
 */
const FALLBACK_MIN_OFFERS = 5;

/**
 * Respuesta del endpoint de búsqueda de vuelos.
 *
 * `offers` y `simulated` conservan forma Y semántica: `apps/web-b2b` las lee hoy y cambiarles
 * el significado por debajo sería justo la regresión silenciosa que este refactor existe para
 * evitar. `providers` se AÑADE, y es donde vive el detalle por proveedor.
 */
export interface FlightSearchResponse {
  offers: Offer[];
  /**
   * RESIDUO DE TRANSICIÓN: siempre `false`.
   *
   * Significaba "todas las tarifas de esta lista son inventadas", y era verdad porque un
   * proveedor sin credenciales devolvía fixtures. Esa rama ya no existe en ningún adapter, así
   * que el campo no tiene nada que señalar. Se CONSERVA —en vez de retirarse del contrato—
   * porque `apps/web-b2b/src/app/(app)/cotizaciones/` lo lee hoy y ese fichero está siendo
   * reescrito por otra tanda: quitarlo ahora rompería la pantalla en el peor sitio posible.
   *
   * Retirar junto con `providers[].simulated` y `status: 'simulated'` cuando la UI deje de
   * leerlos — plazo: al cerrar esa reescritura, y como muy tarde 2026-10-31.
   */
  simulated: boolean;
  providers: ProviderOutcome[];
}

/**
 * El mapa de asientos de una oferta tal como sale por HTTP (SAB-16).
 *
 * Además del mapa dice dos cosas que la pantalla no puede adivinar:
 *
 * - `prices: 'provider'`: los precios de los asientos son los del proveedor, SIN el markup de la
 *   agencia (P-16, v1). No se reservan desde aquí, así que no hay venta que marcar todavía.
 * - `paidSeatsBookable: false`: sólo los asientos sin cargo se reservan con el vuelo. Uno con precio
 *   se cobra con un EMD al emitir, con la misma forma de pago que la tarifa y nunca con tarjeta
 *   (D1), y ese camino no existe todavía: se ven, no se eligen.
 */
export interface SeatMapResponse {
  seatMap: SeatMap;
  prices: 'provider';
  paidSeatsBookable: false;
  /** La cuenta con que se consultó es de pruebas: el mapa no es el de un vuelo que se venda. */
  testContent: boolean;
}

/**
 * Clave por tenant + proveedores + criterio.
 *
 * El tenant va porque el markup aplicado difiere. Los codes van porque el resultado "sin el
 * proveedor B" no puede servirse cuando B volvió, y van EN CLARO (fuera del hash) para poder
 * barrer por patrón al rotar credenciales.
 */
/**
 * Qué hace la búsqueda con las tarifas que vuelven en otra moneda que la de la agencia.
 *
 * `foreignFares` lo enciende sólo el superadmin, por agencia (migración 0087), para probar de
 * punta a punta un proveedor cuyo punto de venta todavía cotiza en otra moneda (LATAM NDC en
 * BRL). Apagado —el default— rige la puerta de {@link splitByCurrency}.
 */
export interface SaleCurrencyPolicy {
  /** Moneda de venta de la agencia. Sin ella no se distingue qué es «otra moneda». */
  readonly home?: string;
  readonly foreignFares: boolean;
}

function flightsCacheKey(
  tenantId: string,
  c: FlightSearchCriteria,
  codes: string[],
  accounts: readonly string[] = [],
): string {
  // Las cuentas van DENTRO del hash: son ids de la bóveda y no hacen falta para barrer por patrón.
  const digest = createHash('sha256')
    .update(JSON.stringify({ c, accounts: [...accounts].sort() }))
    .digest('hex')
    .slice(0, 24);
  return `search:flights:${tenantId}:${[...codes].sort().join('+')}:${digest}`;
}

/**
 * Cuenta con que sale cada proveedor, con su versión. Si la agencia cambia de cuenta o la edita
 * (otra credencial, otro PCC), lo cacheado con la anterior deja de servirse al instante.
 */
function accountsOf(active: readonly ResolvedProvider<FlightProviderAdapter>[]): string[] {
  return active.map(
    (p) => `${p.code}=${p.accountId ?? 'plataforma'}@${p.accountUpdatedAt?.getTime() ?? ''}`,
  );
}

/**
 * Huella de la cuenta para el circuito por cuenta del breaker. No es el id del tenant (con la
 * cuenta heredada no dice qué credencial falló) y cambia con la versión de la cuenta: la agencia
 * que corrige su credencial sale por un circuito nuevo sin esperar la ventana de suspensión.
 */
export function circuitOptionsOf(
  provider: Pick<ResolvedProvider<FlightProviderAdapter>, 'accountId' | 'accountUpdatedAt'>,
): CircuitCallOptions {
  if (provider.accountId === undefined) return {};
  const accountRef = createHash('sha256')
    .update(`${provider.accountId}@${provider.accountUpdatedAt?.toISOString() ?? ''}`)
    .digest('hex')
    .slice(0, 16);
  return { accountRef };
}

/** Criterio reducido para `search_logs`: ruta, fechas y conteos de pax. Nunca datos del pasajero. */
function criteriaForLog(criteria: FlightSearchCriteria): Record<string, unknown> {
  return {
    origin: criteria.origin,
    destination: criteria.destination,
    departureDate: criteria.departureDate,
    returnDate: criteria.returnDate,
    cabin: criteria.cabin,
    // Conteos, no datos del pasajero: el calendario compara búsquedas de los mismos pax.
    adults: criteria.paxCount.adults,
    children: criteria.paxCount.children,
    infants: criteria.paxCount.infants,
    ...(criteria.legs && criteria.legs.length > 0 ? { legs: criteria.legs.length } : {}),
  };
}

/** ¿La oferta sigue vendible un rato más? Una fecha ilegible no se sirve: no se puede afirmar. */
function vigente(offer: Offer, now: number): boolean {
  const vence = Date.parse(offer.expiresAt);
  return Number.isFinite(vence) && vence - now > OFFER_EXPIRY_MARGIN_MS;
}

/**
 * TTL de una búsqueda en caché: 10 minutos o hasta poco antes de que venza la primera oferta, lo
 * que llegue antes. `0` = no se cachea (alguna ya está por vencer).
 */
export function searchCacheTtlSeconds(offers: readonly Offer[], now: number): number {
  let ttl = SEARCH_CACHE_TTL_SECONDS;
  for (const offer of offers) {
    const vence = Date.parse(offer.expiresAt);
    if (!Number.isFinite(vence)) return 0;
    ttl = Math.min(ttl, Math.floor((vence - now - OFFER_EXPIRY_MARGIN_MS) / 1_000));
  }
  return Math.max(0, ttl);
}

/**
 * Lo cacheado sin las ofertas vencidas o por vencer, con el conteo de cada proveedor ajustado.
 * `null` = no sirve: a algún proveedor no le queda nada, y mostrarlo como `empty` diría que no hay
 * vuelos cuando los había.
 */
export function freshFromCache(
  cached: FlightSearchResponse,
  now: number,
): FlightSearchResponse | null {
  const offers = cached.offers.filter((o) => vigente(o, now));
  if (offers.length === cached.offers.length) return cached;
  if (offers.length === 0) return null;
  const vencidas = new Map<string, number>();
  for (const o of cached.offers) {
    if (!vigente(o, now)) vencidas.set(o.provider.name, (vencidas.get(o.provider.name) ?? 0) + 1);
  }
  const providers: ProviderOutcome[] = [];
  for (const p of cached.providers) {
    const menos = vencidas.get(p.code) ?? 0;
    if (menos === 0 || p.status !== 'ok') {
      providers.push(p);
      continue;
    }
    if (p.count - menos <= 0) return null;
    providers.push({ ...p, count: p.count - menos });
  }
  return { ...cached, offers, providers };
}

/** La oferta sin el `pricing` que traiga: el precio de venta lo calcula siempre el servidor. */
function withoutPricing(offer: Offer): Offer {
  if (offer.pricing === undefined) return offer;
  const { pricing: _descartado, ...rest } = offer;
  return rest;
}

/**
 * Separa las ofertas que la agencia puede cotizar de las que volvieron en otra moneda.
 *
 * ## Por qué existe esta puerta y por qué está acá
 *
 * En producción convivían en la MISMA lista `BRL 1.286` y `$ 859.100`. No es cosmético:
 *
 * 1. `1.286` se lee como más barato que `859.100` y son ~1,1 millones de pesos. El vendedor
 *    cotiza la equivocada.
 * 2. El orden por precio compara números de monedas distintas, así que no ordena nada.
 * 3. `dedupeFlightOffers` se rinde explícitamente con más de una moneda en el conjunto: el
 *    mismo vuelo aparece dos veces porque nadie resolvió la moneda aguas arriba.
 *
 * Cada ACL pide la moneda del tenant a su proveedor (Sabre por
 * `PriceRequestInformation.CurrencyCode`, LATAM por el `CountryCode` del POS) y el de Sabre ya
 * descarta lo que no encaje. Esta puerta es la SEGUNDA mitad, y es imprescindible por dos
 * motivos: un proveedor puede ignorar lo que se le pide, y este es el único punto que ve las
 * ofertas de TODOS los proveedores juntas —que es exactamente donde se produce la mezcla—.
 *
 * ## Descartar, no convertir ni marcar
 *
 * Convertir exigiría una tasa que no tenemos ni del proveedor ni contratada, y una tasa
 * inventada convierte un precio real en uno que nadie puede cobrar. Marcar tampoco alcanza: la
 * fila marcada sigue en la lista, sigue rompiendo el orden por precio de todas las demás y sigue
 * bloqueando el dedupe. Lo que se descarta NO se calla: ver {@link SearchService.aplicarDescartesDeMoneda}
 * —un proveedor que se queda sin nada cotizable sale en `providers[]` con su motivo, y un
 * descarte parcial queda en el log.
 */
function splitByCurrency(
  offers: readonly Offer[],
  currency: string,
): { kept: Offer[]; rejected: Offer[] } {
  const kept: Offer[] = [];
  const rejected: Offer[] = [];
  for (const offer of offers) {
    if (offer.total.currency === currency) kept.push(offer);
    else rejected.push(offer);
  }
  return { kept, rejected };
}

/**
 * Motivo para el vendedor, con el vocabulario del panel ("Mi Red → Credenciales") y sin texto
 * libre del proveedor: sólo códigos de moneda, que no son PII y son el dato accionable.
 */
function currencyMismatchReason(rejected: readonly Offer[], expected: string): string {
  const devueltas = [...new Set(rejected.map((o) => o.total.currency))].sort().join(', ');
  return `devolvió tarifas en ${devueltas} y esta agencia vende en ${expected}: no son cotizables. Revisa el punto de venta del proveedor en Mi Red → Credenciales.`;
}

/**
 * Parte por proveedor → filas de telemetría.
 *
 * Los `skipped` y los `unavailable` NO generan fila: a esos proveedores no se les preguntó
 * nada, y anotarlos como `empty` diría que respondieron sin vuelos, que es lo contrario de lo
 * que pasó. Además `search_logs.outcome` no conoce esos valores.
 */
/**
 * El precio de venta más bajo de cada proveedor, en la moneda de venta: lo que el calendario de
 * precios (0094) muestra para ese día. Las ofertas en otra moneda no cuentan.
 */
function minPricesByProvider(
  offers: readonly Offer[],
  currency: string | undefined,
): Map<string, number> {
  const out = new Map<string, number>();
  if (currency === undefined) return out;
  for (const offer of offers) {
    if (offer.total.currency !== currency) continue;
    const price = offer.pricing?.finalMinor ?? offer.total.amountMinor;
    const current = out.get(offer.provider.name);
    if (current === undefined || price < current) out.set(offer.provider.name, price);
  }
  return out;
}

function telemetrySlices(
  outcomes: readonly ProviderOutcome[],
  durations: ReadonlyMap<string, number>,
  prices: ReadonlyMap<string, number> = new Map(),
  currency?: string,
): ProviderSearchSlice[] {
  return outcomes.flatMap((o): ProviderSearchSlice[] => {
    // `'simulated'` está en la lista por una razón distinta a las otras dos: no se emite nunca
    // —el API ya no puede fabricar tarifas— y se nombra aquí para que el mapeo al vocabulario
    // de `search_logs.outcome` no necesite un cast que se comería un valor nuevo sin avisar.
    if (o.status === 'skipped' || o.status === 'unavailable' || o.status === 'simulated') {
      return [];
    }
    return [
      {
        providerCode: o.code,
        durationMs: durations.get(o.code) ?? 0,
        resultCount: o.count,
        outcome: o.status,
        // Código estable y agrupable, no el motivo humanizado: `error_code` existe para
        // contar fallos por tipo, y meterle texto libre del proveedor lo haría inagrupable.
        // El motivo legible ya viaja en la respuesta y en el log del fan-out.
        ...(o.status === 'error' ? { errorCode: 'ProviderCallError' } : {}),
        ...(prices.has(o.code) && currency !== undefined
          ? { minPriceMinor: prices.get(o.code)!, priceCurrency: currency }
          : {}),
      },
    ];
  });
}

@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);

  constructor(
    private readonly registry: FlightProviderRegistry,
    private readonly pricing: PricingService,
    private readonly telemetry: SearchTelemetryService,
    private readonly breaker: CircuitBreakerService,
    @Inject(SEARCH_CACHE) private readonly cache: CachePort,
  ) {}

  /**
   * Búsquedas en vuelo por clave de caché: dos idénticas a la vez (dos vendedores, un doble clic)
   * esperan la misma respuesta en vez de salir dos veces al proveedor (docs/platform/18).
   */
  private readonly inFlight = new Map<string, Promise<unknown>>();

  private singleFlight<T>(key: string, run: () => Promise<T>): Promise<T> {
    const pending = this.inFlight.get(key);
    if (pending) return pending as Promise<T>;
    const started = run().finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, started);
    return started;
  }

  /**
   * Búsqueda de vuelos con fan-out por proveedor.
   *
   * Ningún proveedor puede fabricar ofertas: sin credenciales usables no se construye su adapter
   * y queda AUSENTE. Lo que antes se avisaba con `simulated` ahora se dice de la única forma
   * accionable: el proveedor aparece en `providers[]` con `status: 'unavailable'` y el motivo,
   * para que la pantalla explique por qué la lista es más corta en vez de dejar al vendedor
   * leyéndola como "no hay vuelos".
   */
  async searchFlights(
    criteria: FlightSearchCriteria,
    tenantId: string,
    policy: SaleCurrencyPolicy = { home: criteria.currency, foreignFares: false },
  ): Promise<FlightSearchResponse> {
    // La cuota se comprueba ANTES de salir al proveedor: los proveedores cobran por
    // consulta, así que no tiene sentido gastar la llamada para después rechazarla.
    await this.telemetry.assertWithinQuota(tenantId);

    const { active, skipped, unavailable } = await this.registry.forTenant(tenantId);

    // Caché por criterio: reordenar o volver atrás en el navegador no debe volver a
    // golpear al proveedor, que cobra por consulta y tarda segundos. TTL corto porque
    // las tarifas cambian; es una ventana de conveniencia, no un almacén.
    // El entorno de cada cuenta entra en la clave: si una cuenta pasa de pruebas a producción (o
    // al revés) dentro del TTL, la caché no puede devolver tarifas con la marca de la otra.
    const cacheKey = flightsCacheKey(
      tenantId,
      criteria,
      [
        ...active.map((p) => (p.environment === 'test' ? `${p.code}@test` : p.code)),
        // Encender o apagar las tarifas en otra moneda cambia la lista: no puede servirse la otra.
        ...(policy.foreignFares ? ['fx'] : []),
      ],
      accountsOf(active),
    );
    const cached = await this.cache.get<FlightSearchResponse>(cacheKey);
    const fresco = cached ? freshFromCache(cached, Date.now()) : null;
    if (fresco) {
      // El markup se recalcula con las reglas de AHORA: lo que vale de la caché es el neto del
      // proveedor, y una regla de pricing editada no puede esperar 10 minutos a que venza.
      return {
        ...fresco,
        offers: await this.withPricing(fresco.offers, tenantId, 'flights', policy.home),
      };
    }

    return this.singleFlight(cacheKey, () =>
      this.searchAndCache(criteria, tenantId, policy, cacheKey, active, skipped, unavailable),
    );
  }

  private async searchAndCache(
    criteria: FlightSearchCriteria,
    tenantId: string,
    policy: SaleCurrencyPolicy,
    cacheKey: string,
    active: ResolvedProvider<FlightProviderAdapter>[],
    skipped: SkippedProvider[],
    unavailable: UnavailableProvider[],
  ): Promise<FlightSearchResponse> {
    // Latencia POR PROVEEDOR. Vive acá, en el ámbito de esta búsqueda, y no en un campo del
    // servicio: dos búsquedas concurrentes del mismo tenant se pisarían las medidas.
    const durations = new Map<string, number>();

    const result = await this.telemetry.instrument(
      {
        tenantId,
        vertical: 'flights',
        // Una fila por PROVEEDOR, todas del mismo `search_group_id`: la cuota sigue contando
        // una búsqueda (0035) y la latencia y el resultado quedan atribuidos a quien los
        // produjo, que es lo que dice si un proveedor está degradado o no aporta nada.
        providerCodes: active.map((p) => p.code),
        criteria: criteriaForLog(criteria),
      },
      () => this.runFanOut(criteria, tenantId, active, skipped, unavailable, durations, policy),
      (r) => r.offers.length,
      // Sin `simulatedOf`: ninguna búsqueda puede ser simulada, así que no hay nada que
      // decirle a la telemetría. Pasar `() => false` sería escribir la misma nada dos veces.
      undefined,
      (r) =>
        telemetrySlices(
          r.providers,
          durations,
          minPricesByProvider(r.offers, policy.home),
          policy.home,
        ),
    );

    // Un resultado DEGRADADO no se cachea: congelaría 90 s la ausencia de un proveedor que
    // quizá ya volvió. Y un proveedor AUSENTE cuenta como degradación aunque no haya fallado
    // ninguna llamada: el tenant puede estar cargando sus credenciales en este mismo momento, y
    // cachear la ausencia le dejaría la pantalla sin ese proveedor minuto y medio después de
    // haberlas guardado.
    const degradado = result.providers.some(
      (p) => p.status === 'error' || p.status === 'unavailable',
    );
    // Y nunca más allá de la primera oferta que vence: servir una vencida desde la caché sólo
    // cambia el error de ahora por uno al revalidarla.
    const ttl = searchCacheTtlSeconds(result.offers, Date.now());
    if (!degradado && ttl > 0) {
      await this.cache.set(cacheKey, result, ttl);
    }
    return result;
  }

  /**
   * Consulta a los proveedores en dos olas y arma el parte de daños.
   *
   * Ola 1: los de `callPolicy` `always` (y los `opt-in` que el tenant activó), en PARALELO.
   * Ola 2: los `fallback`, sólo si la primera ola trajo poco. Un proveedor que cobra por
   * consulta no puede quedar atado a que alguien reescriba el fan-out el día que se sepa
   * cuánto cobra.
   */
  private async runFanOut(
    criteria: FlightSearchCriteria,
    tenantId: string,
    active: ResolvedProvider<FlightProviderAdapter>[],
    skipped: SkippedProvider[],
    unavailable: UnavailableProvider[],
    durations: Map<string, number>,
    policy: SaleCurrencyPolicy,
  ): Promise<FlightSearchResponse> {
    const counts = new Map<string, number>();
    const failures = new Map<string, string>();
    const noLlamados: SkippedProvider[] = [...skipped];

    const olaUno = active.filter((p) => p.callPolicy !== 'fallback');
    const olaDos = active.filter((p) => p.callPolicy === 'fallback');

    // Un solo plazo para toda la búsqueda: la segunda ola usa lo que dejó la primera.
    const budgetMs = flightSearchBudgetMs();
    const deadline = Date.now() + budgetMs;
    const timeoutReason = () => budgetTimeoutReason(budgetMs);

    const items: Offer[] = [];
    const primera = await fanOut(
      olaUno.map((p) => this.toRun(p, criteria, tenantId, counts, durations)),
      undefined,
      { budgetMs, timeoutReason },
    );
    items.push(...primera.items);
    for (const f of primera.failed) failures.set(f.code, f.reason);

    if (olaDos.length > 0) {
      // Sólo cuenta lo que se puede vender: diez tarifas de una cuenta de pruebas no le ahorran
      // al vendedor el proveedor de respaldo real, porque ninguna emite un tiquete válido. Y
      // vendible es también cotizable en la moneda de la agencia y no repetido: diez copias del
      // mismo vuelo, o diez tarifas en BRL que la puerta de moneda va a descartar, no son cinco
      // ofertas para el vendedor.
      const cotizables = policy.foreignFares
        ? items
        : items.filter((o) => o.total.currency === criteria.currency);
      const vendibles = dedupeFlightOffers(cotizables).filter((offer) => !isTestOffer(offer));
      if (vendibles.length < FALLBACK_MIN_OFFERS) {
        const restante = deadline - Date.now();
        if (restante <= 0) {
          // Sin tiempo no se sale: sería una consulta cobrada cuya respuesta nadie esperaría.
          for (const p of olaDos) failures.set(p.code, timeoutReason());
        } else {
          const segunda = await fanOut(
            olaDos.map((p) => this.toRun(p, criteria, tenantId, counts, durations)),
            undefined,
            { budgetMs: restante, timeoutReason },
          );
          items.push(...segunda.items);
          for (const f of segunda.failed) failures.set(f.code, f.reason);
        }
      } else {
        for (const p of olaDos) noLlamados.push({ code: p.code, reason: 'fallback-not-needed' });
      }
    }

    // Puerta de moneda. Va ANTES del corte de "todos fallaron" para que ese corte cuente los
    // descartes: si lo único que volvió está en una moneda que la agencia no vende, lo que sale
    // es el 502 con el motivo y no una lista vacía, que el vendedor leería como "no hay vuelos".
    // Ver {@link splitByCurrency}.
    const { kept, rejected } = policy.foreignFares
      ? { kept: items, rejected: [] }
      : splitByCurrency(items, criteria.currency);
    if (rejected.length > 0) {
      this.aplicarDescartesDeMoneda(active, kept, rejected, criteria.currency, counts, failures);
    }
    if (policy.foreignFares) {
      const otras = items.filter((o) => o.total.currency !== criteria.currency).length;
      if (otras > 0) {
        this.logger.warn(
          `search.currency_mismatch_allowed tenant=${tenantId} expected=${criteria.currency} kept=${otras}`,
        );
      }
    }

    // Con TODOS los proveedores llamados caídos no hay degradación posible: se propaga el
    // error en vez de devolver una lista vacía, que el vendedor leería como "no hay vuelos"
    // y le diría eso a su cliente. Es 502 porque el fallo es del sistema de al lado.
    //
    // Si alguno contestó (aunque sea sin vuelos), no es apagón: se devuelve lo que hay y el caído
    // va en `providers` con su motivo, que la pantalla muestra como «resultados incompletos».
    // Antes bastaba un caído y ninguna oferta para tumbar la búsqueda entera con el error de ese
    // único proveedor, como si los demás no existieran.
    const respondio = [...counts.keys()].some((code) => !failures.has(code));
    if (kept.length === 0 && failures.size > 0 && !respondio) {
      throw new AllFlightProvidersFailedError(
        [...failures].map(([code, reason]) => ({ code, reason })),
      );
    }

    return {
      // El dedupe va ANTES de `withPricing` (RF-06 CA-4): la cascada de markup se calcula sobre
      // las ofertas que sobreviven, no sobre las que se van a tirar. `dedupeFlightOffers` lo
      // exige de forma explícita y falla si se invierte el orden.
      //
      // Y va DESPUÉS de la puerta de moneda, que es lo que lo hace servir para algo:
      // `dedupeFlightOffers` no deduplica nada mientras haya más de una moneda en el conjunto.
      offers: await this.withPricing(dedupeFlightOffers(kept), tenantId, 'flights', policy.home),
      // Residuo: ninguna oferta de esta lista puede ser inventada, así que no hay nada que
      // señalar. Ver `FlightSearchResponse.simulated` para el plazo de retirada.
      simulated: SIMULATED_RESIDUE,
      providers: this.outcomes(active, counts, failures, noLlamados, unavailable),
    };
  }

  /**
   * Anota, proveedor por proveedor, qué se descartó por moneda.
   *
   * Un descarte silencioso sería el mismo fallo que la mezcla, sólo que más difícil de ver: el
   * vendedor no puede distinguir "este proveedor no tiene vuelos" de "este proveedor los tiene y
   * te los estamos escondiendo". Por eso:
   *
   * - `counts` pasa a contar lo COTIZABLE, no lo que llegó del cable: es lo que se muestra y lo
   *   que se mide en telemetría.
   * - Si al proveedor no le queda NADA, entra en `failures`. No es `empty` —`empty` afirma que no
   *   había vuelos, y sí los había— y no es un estado nuevo porque `ProviderOutcome.status` es un
   *   contrato que la pantalla ya lee. El motivo dice qué moneda mandó y dónde se arregla.
   * - Si le queda algo, el proveedor sigue sirviendo y el descarte va al log: no se puede tumbar
   *   producto vendible por culpa de una tarifa hermana descuadrada.
   */
  private aplicarDescartesDeMoneda(
    active: readonly ResolvedProvider<FlightProviderAdapter>[],
    kept: readonly Offer[],
    rejected: readonly Offer[],
    expected: string,
    counts: Map<string, number>,
    failures: Map<string, string>,
  ): void {
    for (const provider of active) {
      const descartadas = rejected.filter((o) => o.provider.name === provider.code);
      if (descartadas.length === 0) continue;

      const cotizables = kept.filter((o) => o.provider.name === provider.code).length;
      counts.set(provider.code, cotizables);

      if (cotizables === 0) {
        failures.set(provider.code, currencyMismatchReason(descartadas, expected));
        continue;
      }

      // Sólo códigos y conteos: ni payload del proveedor ni datos del pasajero (RNF-07).
      this.logger.warn(
        `search.currency_mismatch provider=${provider.code} expected=${expected} dropped=${descartadas.length} kept=${cotizables}`,
      );
    }
  }

  private toRun(
    provider: ResolvedProvider<FlightProviderAdapter>,
    criteria: FlightSearchCriteria,
    tenantId: string,
    counts: Map<string, number>,
    durations: Map<string, number>,
  ): ProviderRun<Offer> {
    return {
      code: provider.code,
      run: async (signal?: AbortSignal) => {
        // Se mide acá y no alrededor del fan-out entero: el fan-out es paralelo, así que su
        // duración total es la del más lento y no dice nada de los demás.
        const startedAt = Date.now();
        // Vencido el plazo, la búsqueda ya respondió sin este proveedor: lo que llegue después no
        // puede tocar los conteos de una respuesta ya armada. La duración es lo que se esperó.
        signal?.addEventListener(
          'abort',
          () => durations.set(provider.code, Date.now() - startedAt),
          { once: true },
        );
        try {
          // A través del circuito: si el proveedor está caído, falla al instante en vez de
          // esperar el timeout completo en cada búsqueda. Por cuenta: una credencial BYOC
          // rechazada suspende a esa agencia, no al proveedor para toda la red.
          const offers = await this.breaker.execute(
            provider.code,
            () => provider.adapter.search(criteria, { tenantId }),
            circuitOptionsOf(provider),
          );
          if (signal?.aborted === true) return [];
          counts.set(provider.code, offers.length);
          // El entorno sale de la cuenta que resolvió el registry, no de lo que diga el ACL: una
          // tarifa de una cuenta de pruebas tiene que llegar marcada a la pantalla del vendedor.
          return offers.map((offer) => stampProviderEnvironment(offer, provider.environment));
        } catch (err) {
          // El motivo se humaniza en la rama del proveedor: así el agregador no necesita
          // conocer los tipos de error de ninguno.
          throw new ProviderCallError(
            provider.code,
            this.registry.humanizeError(provider.code, err),
            err,
          );
        } finally {
          // También en el camino de error: cuánto tardó en fallar es justo el dato que
          // distingue un rechazo inmediato de un timeout.
          if (signal?.aborted !== true) durations.set(provider.code, Date.now() - startedAt);
        }
      },
    };
  }

  /**
   * Parte por proveedor, en el mismo orden estable que devuelve el registry.
   *
   * Incluye a los AUSENTES. Es la mitad que faltaba: sin fila, un proveedor sin credenciales
   * desaparecía del sobre y la pantalla no tenía con qué explicar por qué había menos ofertas.
   */
  private outcomes(
    active: ResolvedProvider<FlightProviderAdapter>[],
    counts: Map<string, number>,
    failures: Map<string, string>,
    noLlamados: SkippedProvider[],
    ausentes: UnavailableProvider[],
  ): ProviderOutcome[] {
    const deActivos = active.map((p): ProviderOutcome => {
      const reason = failures.get(p.code);
      if (reason !== undefined) {
        return { code: p.code, status: 'error', count: 0, simulated: SIMULATED_RESIDUE, reason };
      }

      const salteado = noLlamados.find((s) => s.code === p.code);
      if (salteado) {
        return {
          code: p.code,
          status: 'skipped',
          count: 0,
          simulated: SIMULATED_RESIDUE,
          skipReason: salteado.reason,
          ...(salteado.detail === undefined ? {} : { reason: salteado.detail }),
        };
      }

      const count = counts.get(p.code) ?? 0;
      return {
        code: p.code,
        status: count > 0 ? 'ok' : 'empty',
        count,
        simulated: SIMULATED_RESIDUE,
      };
    });

    const soloSalteados = noLlamados
      .filter((s) => !active.some((p) => p.code === s.code))
      .map(
        (s): ProviderOutcome => ({
          code: s.code,
          status: 'skipped',
          count: 0,
          simulated: SIMULATED_RESIDUE,
          skipReason: s.reason,
          ...(s.detail === undefined ? {} : { reason: s.detail }),
        }),
      );

    const deAusentes = ausentes.map(
      (a): ProviderOutcome => ({
        code: a.code,
        status: 'unavailable',
        count: 0,
        simulated: SIMULATED_RESIDUE,
        unavailableReason: a.reason,
        ...(a.detail === undefined ? {} : { reason: a.detail }),
      }),
    );

    return [...deActivos, ...soloSalteados, ...deAusentes].sort((a, b) =>
      a.code < b.code ? -1 : a.code > b.code ? 1 : 0,
    );
  }

  async priceOffer(
    offer: Offer,
    criteria: FlightSearchCriteria,
    tenantId: string,
    homeCurrency: string = criteria.currency,
  ): Promise<OfferPriceResult> {
    if (offer.tenantId !== tenantId) {
      throw new BadRequestException('La oferta no pertenece a la agencia activa.');
    }
    // Enruta por el proveedor QUE EMITIÓ la oferta. Antes iba siempre al único proveedor
    // inyectado: con dos, revalidar una oferta ajena habría devuelto precios de otro vuelo.
    // Es venta: si la plataforma lo apagó para el tenant, se corta aquí.
    const provider = await this.registry.byCodeForOffer(tenantId, offer.provider.name);
    // El `pricing` del navegador no llega al proveedor ni vuelve en la respuesta: un ACL que
    // devuelve la oferta tal cual lo dejaba pasar a la cotización guardada.
    const result = await provider.adapter.priceOffer(withoutPricing(offer), criteria, {
      tenantId,
    });
    // De nuevo desde la cuenta resuelta: la oferta de entrada viene del navegador y el ACL puede
    // devolverla tal cual, con el entorno que le hayan puesto o quitado por el camino.
    const revalidated = stampProviderEnvironment(result.offer, provider.environment);

    // La revalidación de precio devolvía la oferta del proveedor SIN pasar por el
    // waterfall, así que el último paso antes de reservar descartaba el markup y la
    // agencia terminaba vendiendo al costo. Es el mismo tratamiento que la búsqueda.
    const [priced] = await this.withPricing([revalidated], tenantId, 'flights', homeCurrency);
    return { ...result, offer: priced ?? revalidated };
  }

  /**
   * Las vueltas que combinan con la ida que eligió el vendedor, cotizadas con la marca de esa ida
   * (docs/sabre/15 §5, paso 3). Cada oferta es una ida y vuelta con precio exacto.
   *
   * `supported: false` NO es un error: el proveedor que emitió la ida no sabe anclar (LATAM NDC
   * hoy), y la pantalla elige la vuelta entre las combinaciones de la primera búsqueda. Igual que
   * la revalidación: es venta, enruta por el proveedor QUE EMITIÓ la oferta y cuenta en la cuota,
   * porque es otra consulta que el proveedor cobra.
   */
  async searchReturns(
    outbound: Offer,
    criteria: FlightSearchCriteria,
    tenantId: string,
    homeCurrency: string = criteria.currency,
  ): Promise<{ supported: boolean; offers: Offer[] }> {
    if (outbound.tenantId !== tenantId) {
      throw new BadRequestException('La oferta no pertenece a la agencia activa.');
    }
    if (criteria.returnDate === undefined) {
      throw new BadRequestException('Elegir la vuelta exige una búsqueda de ida y vuelta.');
    }
    const provider = await this.registry.byCodeForOffer(tenantId, outbound.provider.name);
    const searchReturns = provider.adapter.searchReturns?.bind(provider.adapter);
    if (searchReturns === undefined) return { supported: false, offers: [] };

    await this.telemetry.assertWithinQuota(tenantId);
    // Con su fila en `search_logs`: sin ella esta consulta, que el proveedor cobra, no contaba
    // para la cuota que se acaba de comprobar.
    const offers = await this.telemetry.instrument(
      {
        tenantId,
        vertical: 'flights',
        providerCodes: [provider.code],
        criteria: criteriaForLog(criteria),
      },
      () =>
        this.breaker.execute(
          provider.code,
          () => searchReturns(criteria, outbound, { tenantId }),
          circuitOptionsOf(provider),
        ),
      (r) => r.length,
    );
    // El entorno sale de la cuenta resuelta, como en la búsqueda: la ida vino del navegador.
    const stamped = offers.map((offer) => stampProviderEnvironment(offer, provider.environment));
    return {
      supported: true,
      offers: await this.withPricing(stamped, tenantId, 'flights', homeCurrency),
    };
  }

  /**
   * Más tarifas de UN vuelo, al abrir sus tarifas (docs/platform/18).
   *
   * La búsqueda trae sólo la tarifa base de cada vuelo; las otras marcas se pagan cuando el
   * vendedor abre ese vuelo, acotadas a su aerolínea. Enruta por el proveedor de las
   * ofertas de partida; un proveedor sin la capacidad devuelve `supported: false` y la pantalla se
   * queda con lo que ya tiene. Misma caché de 10 minutos y llamada única que la búsqueda.
   */
  async searchMoreFares(
    criteria: FlightSearchCriteria,
    request: FlightMoreFaresRequest,
    tenantId: string,
    homeCurrency: string = criteria.currency,
  ): Promise<{ supported: boolean; offers: Offer[] }> {
    if (request.known.length === 0) return { supported: true, offers: [] };
    const ajenas = [...request.known, ...(request.outbound ? [request.outbound] : [])].some(
      (offer) => offer.tenantId !== tenantId,
    );
    if (ajenas) throw new BadRequestException('La oferta no pertenece a la agencia activa.');

    // El mismo vuelo puede venir de dos proveedores (Sabre y LATAM NDC venden el mismo LA 4117):
    // se reparte por proveedor y sólo se consulta a los que saben pedir más tarifas.
    const porProveedor = new Map<string, Offer[]>();
    for (const offer of request.known) {
      porProveedor.set(offer.provider.name, [
        ...(porProveedor.get(offer.provider.name) ?? []),
        offer,
      ]);
    }

    let supported = false;
    let consultados = 0;
    const offers: Offer[] = [];
    const errores: unknown[] = [];
    for (const [code, known] of porProveedor) {
      const provider = await this.registry.byCodeForOffer(tenantId, code);
      const searchMoreFares = provider.adapter.searchMoreFares?.bind(provider.adapter);
      if (searchMoreFares === undefined) continue;
      supported = true;
      consultados += 1;
      // Cada proveedor en la moneda en que cotizó sus ofertas, no en la del primero de la lista.
      const providerCriteria = { ...criteria, currency: known[0]!.total.currency };
      const providerRequest = { ...request, known };
      try {
        offers.push(
          ...(await this.moreFaresOf(
            provider,
            providerCriteria,
            providerRequest,
            tenantId,
            homeCurrency,
            searchMoreFares,
          )),
        );
      } catch (err) {
        errores.push(err);
      }
    }
    // Si todos los que sabían fallaron, el error sube; si alguno contestó (aunque sin tarifas
    // nuevas), se devuelve lo que hay.
    if (errores.length > 0 && errores.length === consultados) throw errores[0];
    return { supported, offers };
  }

  private async moreFaresOf(
    provider: ResolvedProvider<FlightProviderAdapter>,
    criteria: FlightSearchCriteria,
    request: FlightMoreFaresRequest,
    tenantId: string,
    homeCurrency: string,
    searchMoreFares: NonNullable<FlightProviderAdapter['searchMoreFares']>,
  ): Promise<Offer[]> {
    const digest = createHash('sha256')
      .update(
        JSON.stringify({
          criteria,
          carrier: request.carrier,
          leg: request.leg,
          known: request.known.map((o) => o.id).sort(),
          outbound: request.outbound?.id ?? null,
          env: provider.environment,
          home: homeCurrency,
        }),
      )
      .digest('hex')
      .slice(0, 24);
    const key = `search:fares:${tenantId}:${provider.code}:${digest}`;
    const cached = await this.cache.get<Offer[]>(key);
    if (cached) return cached;

    return this.singleFlight(key, async () => {
      await this.telemetry.assertWithinQuota(tenantId);
      const found = await this.telemetry.instrument(
        {
          tenantId,
          vertical: 'flights',
          providerCodes: [provider.code],
          criteria: criteriaForLog(criteria),
        },
        () =>
          this.breaker.execute(
            provider.code,
            () => searchMoreFares(criteria, request, { tenantId }),
            circuitOptionsOf(provider),
          ),
        (r) => r.length,
      );
      const stamped = found.map((offer) => stampProviderEnvironment(offer, provider.environment));
      const priced = await this.withPricing(stamped, tenantId, 'flights', homeCurrency);
      await this.cache.set(key, priced, MORE_FARES_CACHE_TTL_SECONDS);
      return priced;
    });
  }

  /**
   * El estado de los proveedores para la agencia (0096): si fallan y de quién depende. Las últimas
   * 6 h de toda la red y los apagados del panel. Sin llamar a ningún proveedor.
   */
  async providerStatus(tenantId: string, now: Date = new Date()): Promise<ProviderStatus[]> {
    const since = new Date(now.getTime() - PROVIDER_STATUS_WINDOW_HOURS * 3_600_000);
    const rows = await this.telemetry.providerStatusRows(tenantId, since);
    return rows.map((row) =>
      foldProviderStatus(row, this.breaker.pausedByPlatform(row.provider_code) ? {} : undefined),
    );
  }

  /** Calendario de precios ±3 días desde lo ya buscado: cero llamadas al proveedor (0094). */
  priceCalendar(
    tenantId: string,
    q: Parameters<SearchTelemetryService['priceCalendar']>[1],
  ): ReturnType<SearchTelemetryService['priceCalendar']> {
    return this.telemetry.priceCalendar(tenantId, q);
  }

  /**
   * El mapa de asientos de una oferta que el vendedor está por cerrar (SAB-16).
   *
   * Es venta: enruta por el proveedor QUE EMITIÓ la oferta y corta si la plataforma lo apagó
   * (`byCodeForOffer`), como la revalidación. Sin la capacidad `seatMap` —o con un adapter que no
   * sabe pintar el mapa— no se consulta a nadie: el vendedor reserva sin asiento.
   */
  async seatMap(
    offer: Offer,
    criteria: FlightSearchCriteria,
    tenantId: string,
  ): Promise<SeatMapResponse> {
    if (offer.tenantId !== tenantId) {
      throw new BadRequestException('La oferta no pertenece a la agencia activa.');
    }
    const provider = await this.registry.byCodeForOffer(tenantId, offer.provider.name);
    if (provider.capabilities.seatMap !== true || !supportsSeatMap(provider.adapter)) {
      throw new SeatSelectionNotAvailableError();
    }
    // El entorno sale de la cuenta resuelta, no de lo que mandó el navegador.
    const stamped = stampProviderEnvironment(offer, provider.environment);
    const seatMap = await provider.adapter.getSeatMap(stamped, criteria, { tenantId });
    return {
      seatMap,
      prices: 'provider',
      paidSeatsBookable: false,
      testContent: isTestOffer(stamped),
    };
  }

  /**
   * ¿Se puede elegir asiento con las ofertas de este proveedor? Estático por proveedor: no toca
   * credenciales. Lo usa la revalidación para que la pantalla ofrezca el botón sólo donde sirve.
   */
  seatSelectionAvailable(providerCode: string): boolean {
    return this.registry.capabilitiesOf(providerCode)?.seatMap === true;
  }

  /**
   * Adjunta el pricing waterfall del consolidador a cada oferta. `total` (neto del
   * proveedor) NO se muta; `pricing.finalMinor` es el precio de venta. Sin reglas
   * aplicables, devuelve las ofertas sin `pricing` (precio = neto): nunca deja pasar uno que
   * no haya calculado (el del navegador o el de una caché con reglas viejas).
   */
  private async withPricing(
    offers: Offer[],
    tenantId: string,
    vertical: string,
    homeCurrency?: string,
  ): Promise<Offer[]> {
    const rules = await this.pricing.getApplicableRules(tenantId, vertical);
    if (rules.length === 0) return offers.map(withoutPricing);
    return offers.map((o) => ({
      ...o,
      // Vista acotada al tenant: sin netMinor ni breakdown, que revelarían el margen
      // del consolidador a la agencia que está mirando los resultados.
      pricing: toTenantView(
        applyCascade(o.total.amountMinor, rulesForCurrency(rules, o.total.currency, homeCurrency)),
        tenantId,
        o.total.currency,
      ),
    }));
  }
}

// Vive en pricing: también la usa la creación de la orden, no sólo la búsqueda.
export { rulesForCurrency };

import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Logger,
  Post,
  UseFilters,
} from '@nestjs/common';
import type { Offer } from '@sales-travel/canonical';
import {
  FlightSearchCriteriaSchema,
  type FlightSearchCriteria,
  type OfferPriceResult,
} from '@sales-travel/domain';
import { CurrencyCodeSchema } from '@sales-travel/validation';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { DatabaseService } from '../database/database.service.js';
import { ProviderDisclosureService } from '../provider-disclosure/provider-disclosure.service.js';
import { ActiveTenantService } from '../request-context/active-tenant.service.js';
import { SellerRateLimit } from '../throttler/seller-rate-limit.guard.js';
import { ZodValidationPipe } from '../zod/zod-validation.pipe.js';
import {
  MoreFaresBodySchema,
  OfferPriceBodySchema,
  PriceCalendarBodySchema,
  type PriceCalendarBody,
  ReturnSearchBodySchema,
  type MoreFaresBody,
  SeatMapBodySchema,
  type OfferPriceBody,
  type ReturnSearchBody,
  type SeatMapBody,
} from './search.schemas.js';
import {
  SearchService,
  type SaleCurrencyPolicy,
  type FlightSearchResponse,
  type SeatMapResponse,
} from './search.service.js';
import { LatamNdcExceptionFilter } from '../providers-latam/latam-ndc-exception.filter.js';
import { SabreExceptionFilter } from '../providers-sabre/sabre-exception.filter.js';
import { TravelportExceptionFilter } from '../providers-travelport/travelport-exception.filter.js';
import { currentTenantId } from '../request-context/request-context.js';
import type { ProviderStatus } from './provider-status.fold.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { SalesOperation } from '../auth/decorators/sales-operation.decorator.js';
import { SELLING_ROLES } from '../auth/roles.js';

/**
 * Sobre de la búsqueda de vuelos tal como sale por HTTP.
 *
 * `showProviderInResults` es lo ÚNICO que añade sobre `FlightSearchResponse`, y es una
 * decisión de presentación: dice si la pantalla puede nombrar al proveedor de cada oferta.
 * No filtra ni recorta nada — `offers[].provider` y `providers[]` salen intactos con el
 * ajuste apagado, porque de ahí cuelgan el enrutado de la revalidación de precio y, sobre
 * todo, el aviso de tarifa simulada. Ocultar de quién es una tarifa nunca puede ocultar
 * que esa tarifa es inventada.
 */
export interface FlightSearchEnvelope extends FlightSearchResponse {
  showProviderInResults: boolean;
  /**
   * La moneda en que vende la agencia. Con tarifas en otra moneda en la lista (LATAM NDC en BRL),
   * la pantalla compara precios y elige «Más barato» en ésta, no en la que más ofertas trajo.
   */
  saleCurrency: string;
}

/**
 * La revalidación tal como sale por HTTP. Crece, no cambia: `seatSelection` dice si el proveedor de
 * la oferta deja elegir asiento al reservar (SAB-16), para que la pantalla ofrezca el botón sólo
 * donde sirve. No consulta a nadie: es la capacidad del proveedor.
 */
/**
 * Las vueltas de una ida elegida. `supported: false` = el proveedor no sabe anclar y la pantalla
 * elige entre las combinaciones de la primera búsqueda.
 */
export interface ReturnSearchEnvelope {
  supported: boolean;
  offers: Offer[];
}

export interface OfferPriceEnvelope extends OfferPriceResult {
  seatSelection: boolean;
}

/**
 * `tenants.default_currency` → moneda del criterio, o `undefined` si no es utilizable.
 *
 * La columna es `CHAR(3)` (`db/migrations/0001_init.sql:13`), así que Postgres la devuelve
 * rellena con espacios, y no hay `CHECK` que obligue a mayúsculas. Ese valor se INYECTA en el
 * criterio **después** de que `ZodValidationPipe` validó el body, o sea que entra sin pasar por
 * ningún borde: un `'cop '` se iría tal cual a `PriceRequestInformation.CurrencyCode` y a la
 * comparación contra `offer.total.currency`, que sí llega en mayúsculas. Resultado: TODAS las
 * ofertas parecerían de otra moneda y la búsqueda se vaciaría. Se normaliza y se vuelve a
 * validar contra el mismo esquema del borde.
 *
 * Si el valor no es un ISO-4217 de tres letras se devuelve `undefined` y el criterio conserva su
 * default: preferimos buscar en la moneda por defecto que mandarle al proveedor un código que no
 * entiende.
 */
function tenantCurrency(raw: string | null | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const parsed = CurrencyCodeSchema.safeParse(raw.trim().toUpperCase());
  return parsed.success ? parsed.data : undefined;
}

/**
 * La moneda en que se revalida, se anclan las vueltas o se pide el mapa de asientos de una oferta.
 *
 * Siempre la de la agencia: pedir otra devolvería un precio en otra unidad justo antes de
 * reservar. La excepción es la oferta en otra moneda que la búsqueda dejó pasar porque el
 * superadmin lo habilitó para pruebas: revalidarla en la moneda de la agencia le cambiaría el
 * punto de venta al proveedor (LATAM lo deriva de la moneda) y el precio dejaría de cuadrar.
 */
export function monedaDeLaOferta(venta: SaleCurrencyPolicy, offer: Offer): string | undefined {
  if (venta.foreignFares && venta.home !== undefined && offer.total.currency !== venta.home) {
    return offer.total.currency;
  }
  return venta.home;
}

@Roles(...SELLING_ROLES)
@Controller('search')
@UseFilters(LatamNdcExceptionFilter, SabreExceptionFilter, TravelportExceptionFilter)
export class SearchController {
  private readonly logger = new Logger(SearchController.name);

  constructor(
    private readonly search: SearchService,
    private readonly db: DatabaseService,
    private readonly activeTenant: ActiveTenantService,
    private readonly disclosure: ProviderDisclosureService,
  ) {}

  /**
   * El estado de los proveedores que usa la agencia (0096): un indicador que dice si alguno falla
   * y si depende del proveedor o de nosotros. Sólo lectura, sin llamar a nadie: no es venta.
   */
  @Get('provider-status')
  async providerStatus(
    @CurrentUser() userId: string | undefined,
  ): Promise<{ providers: ProviderStatus[] }> {
    if (!userId) throw new ForbiddenException();
    const tenantId = currentTenantId() ?? (await this.activeTenant.resolve(userId));
    return { providers: await this.search.providerStatus(tenantId) };
  }

  /** El sobre CRECE, no cambia: `{ offers, simulated, providers }` sigue igual. */
  @SalesOperation()
  @Post('flights')
  async flights(
    @CurrentUser() userId: string | undefined,
    @Body(new ZodValidationPipe(FlightSearchCriteriaSchema))
    criteria: FlightSearchCriteria,
  ): Promise<FlightSearchEnvelope> {
    if (!userId) throw new ForbiddenException();

    const tenantId = currentTenantId() ?? (await this.activeTenant.resolve(userId));

    // Moneda base del tenant, inyectada en el criterio. (Sin logs de PII/criterios.)
    const venta = await this.ventaDelTenant(tenantId);
    if (venta.home !== undefined) criteria.currency = venta.home;

    // El ajuste se resuelve FUERA de SearchService a propósito: el servicio cachea la
    // respuesta 90 s por tenant, y meterlo dentro dejaría al vendedor viendo la etiqueta
    // vieja hasta minuto y medio después de que el administrador la cambió.
    const [result, showProviderInResults] = await Promise.all([
      this.search.searchFlights(criteria, tenantId, venta),
      this.disclosure.effective(tenantId),
    ]);

    return { ...result, showProviderInResults, saleCurrency: criteria.currency };
  }

  /**
   * Paso 2 de ida y vuelta: con la ida y su tarifa elegidas, las vueltas que combinan con ella y su
   * precio total (Anchored Search en Sabre). Es otra consulta que el proveedor cobra: mismo rol,
   * cuota y límite por vendedor que la búsqueda, y la moneda de la agencia, como la revalidación.
   */
  @SalesOperation()
  @SellerRateLimit({ bucket: 'flights-returns', limit: 30, ttlMs: 60_000 })
  @Post('flights/returns')
  async flightReturns(
    @CurrentUser() userId: string | undefined,
    @Body(new ZodValidationPipe(ReturnSearchBodySchema)) body: ReturnSearchBody,
  ): Promise<ReturnSearchEnvelope> {
    if (!userId) throw new ForbiddenException();

    const tenantId = currentTenantId() ?? (await this.activeTenant.resolve(userId));
    const venta = await this.ventaDelTenant(tenantId);
    const moneda = monedaDeLaOferta(venta, body.outbound);
    if (moneda !== undefined) body.searchCriteria.currency = moneda;

    return this.search.searchReturns(
      body.outbound,
      body.searchCriteria,
      tenantId,
      venta.home ?? body.searchCriteria.currency,
    );
  }

  /**
   * Más tarifas de un vuelo, al abrir sus tarifas (docs/platform/18). La búsqueda ya no recorre
   * las marcas de todas las aerolíneas: se paga esta llamada sólo por el vuelo que interesa.
   */
  @SalesOperation()
  @SellerRateLimit({ bucket: 'flights-fares', limit: 60, ttlMs: 60_000 })
  @Post('flights/fares')
  async flightMoreFares(
    @CurrentUser() userId: string | undefined,
    @Body(new ZodValidationPipe(MoreFaresBodySchema)) body: MoreFaresBody,
  ): Promise<ReturnSearchEnvelope> {
    if (!userId) throw new ForbiddenException();

    const tenantId = currentTenantId() ?? (await this.activeTenant.resolve(userId));
    const venta = await this.ventaDelTenant(tenantId);
    const first = body.known[0];
    const moneda = first === undefined ? undefined : monedaDeLaOferta(venta, first);
    if (moneda !== undefined) body.searchCriteria.currency = moneda;

    return this.search.searchMoreFares(
      body.searchCriteria,
      {
        carrier: body.carrier,
        leg: body.leg,
        known: body.known,
        ...(body.outbound === undefined ? {} : { outbound: body.outbound }),
      },
      tenantId,
      venta.home ?? body.searchCriteria.currency,
    );
  }

  /**
   * Calendario de precios ±3 días (docs/platform/18, 0094): mínimos de lo que la agencia ya buscó.
   * No consulta a ningún proveedor ni cuenta para la cuota: es una lectura de la telemetría.
   */
  @SalesOperation()
  @SellerRateLimit({ bucket: 'flights-price-calendar', limit: 60, ttlMs: 60_000 })
  @Post('flights/price-calendar')
  async flightPriceCalendar(
    @CurrentUser() userId: string | undefined,
    @Body(new ZodValidationPipe(PriceCalendarBodySchema)) body: PriceCalendarBody,
  ): Promise<{ currency: string; days: { date: string; minPriceMinor: number | null }[] }> {
    if (!userId) throw new ForbiddenException();
    const tenantId = currentTenantId() ?? (await this.activeTenant.resolve(userId));
    const venta = await this.ventaDelTenant(tenantId);
    return this.search.priceCalendar(tenantId, {
      origin: body.origin,
      destination: body.destination,
      departureDate: body.departureDate,
      ...(body.returnDate === undefined ? {} : { returnDate: body.returnDate }),
      cabin: body.cabin,
      currency: venta.home ?? 'COP',
      paxCount: body.paxCount,
    });
  }

  @SalesOperation()
  @Post('offer-price')
  async offerPrice(
    @CurrentUser() userId: string | undefined,
    @Body(new ZodValidationPipe(OfferPriceBodySchema)) body: OfferPriceBody,
  ): Promise<OfferPriceEnvelope> {
    if (!userId) throw new ForbiddenException();

    const tenantId = currentTenantId() ?? (await this.activeTenant.resolve(userId));

    // La revalidación tiene que pedir la MISMA moneda que la búsqueda que produjo la oferta:
    // pedir otra devolvería un precio en otra unidad justo antes de reservar.
    const venta = await this.ventaDelTenant(tenantId);
    const moneda = monedaDeLaOferta(venta, body.offer);
    if (moneda !== undefined) body.searchCriteria.currency = moneda;

    const priced = await this.search.priceOffer(
      body.offer,
      body.searchCriteria,
      tenantId,
      venta.home ?? body.searchCriteria.currency,
    );
    if (body.quotationId !== undefined) {
      await this.storeRepricedOffer(tenantId, body.quotationId, priced.offer);
    }
    return {
      ...priced,
      seatSelection: this.search.seatSelectionAvailable(priced.offer.provider.name),
    };
  }

  /**
   * La oferta revalidada queda en la cotización. Antes sólo cambiaba en la pantalla: el correo y
   * el PDF, que leen la cotización guardada, salían con el precio de ayer. Se guarda la que tarifó
   * el servidor (con el waterfall de la base), nunca una del navegador, y sólo en una abierta.
   */
  private async storeRepricedOffer(
    tenantId: string,
    quotationId: string,
    offer: OfferPriceEnvelope['offer'],
  ): Promise<void> {
    await this.db.withTenant(tenantId, (trx) =>
      trx
        .updateTable('quotations')
        .set({
          selected_offer: JSON.stringify(offer),
          ...(offer.expiresAt ? { expires_at: new Date(offer.expiresAt) } : {}),
        })
        .where('id', '=', quotationId)
        .where('tenant_id', '=', tenantId)
        .where('status', 'in', ['draft', 'sent', 'accepted'])
        .execute(),
    );
  }

  /**
   * El mapa de asientos de la oferta que el vendedor está por reservar (SAB-16). Es venta, como la
   * revalidación: mismo rol, misma moneda y el mismo proveedor que emitió la oferta. Los asientos que
   * se elijan viajan después con `POST /orders`, que vuelve a leer el mapa antes de reservar.
   *
   * Cada mapa es una llamada que el proveedor factura, y abrir y cerrar el panel la repite: tope por
   * vendedor y nodo, como las fichas de hotel (por vendedor y no por IP: web-b2b llama desde su
   * servidor).
   */
  @SalesOperation()
  @SellerRateLimit({ bucket: 'flights-seat-map', limit: 30, ttlMs: 60_000 })
  @Post('seat-map')
  async seatMap(
    @CurrentUser() userId: string | undefined,
    @Body(new ZodValidationPipe(SeatMapBodySchema)) body: SeatMapBody,
  ): Promise<SeatMapResponse> {
    if (!userId) throw new ForbiddenException();

    const tenantId = currentTenantId() ?? (await this.activeTenant.resolve(userId));
    const moneda = monedaDeLaOferta(await this.ventaDelTenant(tenantId), body.offer);
    if (moneda !== undefined) body.searchCriteria.currency = moneda;

    return this.search.seatMap(body.offer, body.searchCriteria, tenantId);
  }

  /**
   * Moneda de venta de la agencia, ya normalizada y validada (ver {@link tenantCurrency}), y si el
   * superadmin le habilitó tarifas en otra moneda para pruebas (ver {@link SaleCurrencyPolicy}).
   */
  private async ventaDelTenant(tenantId: string): Promise<SaleCurrencyPolicy> {
    const tenant = await this.db.db
      .selectFrom('tenants')
      .select(['default_currency', 'foreign_currency_fares'])
      .where('id', '=', tenantId)
      .executeTakeFirst();
    return {
      home: this.monedaValida(tenantId, tenant?.default_currency),
      foreignFares: tenant?.foreign_currency_fares === true,
    };
  }

  private monedaValida(tenantId: string, raw: string | null | undefined): string | undefined {
    const moneda = tenantCurrency(raw);
    if (moneda === undefined && raw) {
      // Sin el valor: un `default_currency` corrupto es dato de configuración, no un secreto,
      // pero tampoco hace falta para arreglarlo — basta con saber QUÉ tenant hay que revisar.
      this.logger.warn(`search.tenant_currency_invalida tenant=${tenantId}`);
    }
    return moneda;
  }
}

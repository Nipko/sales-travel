import type { Offer } from '@sales-travel/canonical';
import type { OfferPriceResult } from '@sales-travel/domain';
import { TravelportResponseShapeError } from '../errors';
import { objs, str, unwrap, valueOf } from '../json';
import { priceSummaryOf, type MappingWarning } from '../shop/catalog';
import {
  offerRefString,
  toProviderRaw,
  type TravelportOfferRef,
} from '../shop/search.response.mapper';
import { PRICE_PATH } from './price.request.builder';

/** AirPrice devuelve el identificador de la lista con `_PC`; para reutilizarlo hay que quitarlo. */
export function stripPricedSuffix(id: string): string {
  return id.endsWith('_PC') ? id.slice(0, -3) : id;
}

/**
 * `OfferListResponse` → la oferta revalidada.
 *
 * Se conserva el itinerario de la búsqueda: AirPrice devuelve los mismos vuelos, y rearmarlo
 * desde aquí cambiaría índices de segmento que la pantalla ya tiene. Lo que cambia es el precio,
 * el desglose, el vencimiento y las referencias para reservar.
 */
export function mapPriceResponse(
  body: unknown,
  offer: Offer,
  ref: TravelportOfferRef,
  now: Date = new Date(),
): OfferPriceResult {
  const root = unwrap(body, 'OfferListResponse');
  const offers = objs(root?.['OfferID']);
  if (offers.length === 0) throw new TravelportResponseShapeError(PRICE_PATH, 'OfferID');

  const warnings: MappingWarning[] = [];
  let totalMinor = 0;
  let baseMinor = 0;
  let taxesMinor = 0;
  let feesMinor = 0;
  let currency: string | undefined;
  const breakdown: NonNullable<Offer['fareBreakdown']> = [];
  let expiresAt: string | undefined;

  for (const o of offers) {
    const price = priceSummaryOf(objs(o['Price'])[0]);
    if (price === undefined) throw new TravelportResponseShapeError(PRICE_PATH, 'Price');
    if (currency !== undefined && currency !== price.total.currency) {
      throw new TravelportResponseShapeError(PRICE_PATH, 'single currency');
    }
    currency = price.total.currency;
    totalMinor += price.total.amountMinor;
    baseMinor += price.base.amountMinor;
    taxesMinor += price.taxes.amountMinor;
    feesMinor += price.fees?.amountMinor ?? 0;
    // Con una sola oferta tarifada el desglose es el del viaje; con varias (multi-oferta GDS) no
    // se suman por tipo de pasajero: se omite.
    if (offers.length === 1) breakdown.push(...price.breakdown);
    for (const t of objs(o['TermsAndConditionsFull'])) {
      const exp = str(t['ExpiryDate']);
      if (exp !== undefined && Number.isFinite(Date.parse(exp))) {
        if (expiresAt === undefined || Date.parse(exp) < Date.parse(expiresAt)) expiresAt = exp;
      }
    }
  }
  if (currency === undefined) throw new TravelportResponseShapeError(PRICE_PATH, 'CurrencyCode');

  const listId = valueOf(root?.['Identifier']);
  const pricedOfferIds = offers
    .map((o) => str(o['id']))
    .filter((s): s is string => s !== undefined);
  const newRef: TravelportOfferRef = {
    ...ref,
    ...(listId === undefined ? {} : { pricedCatalogId: stripPricedSuffix(listId) }),
    ...(pricedOfferIds.length === 0 ? {} : { pricedOfferIds }),
  };

  const total = { amountMinor: totalMinor, currency };
  const priceChanged = offer.total.currency !== currency || offer.total.amountMinor !== totalMinor;
  if (offer.total.currency !== currency) warnings.push({ code: 'currency-changed' });

  const expiry =
    expiresAt !== undefined && Date.parse(expiresAt) > now.getTime()
      ? {
          expiresAt: new Date(Date.parse(expiresAt)).toISOString(),
          expiresAtSource: 'provider' as const,
        }
      : {
          expiresAt: offer.expiresAt,
          ...(offer.expiresAtSource === undefined
            ? {}
            : { expiresAtSource: offer.expiresAtSource }),
        };

  const { fareBreakdown: _old, fees: _oldFees, ...rest } = offer;
  const repriced: Offer = {
    ...rest,
    provider: { ...offer.provider, offerRef: offerRefString(newRef), raw: toProviderRaw(newRef) },
    total,
    baseFare: { amountMinor: baseMinor, currency },
    taxes: { amountMinor: taxesMinor, currency },
    ...(feesMinor > 0 ? { fees: { amountMinor: feesMinor, currency } } : {}),
    ...(breakdown.length > 0 ? { fareBreakdown: breakdown } : {}),
    fetchedAt: now.toISOString(),
    ...expiry,
  };
  return {
    offer: repriced,
    priceChanged,
    warnings: warnings.map((w) => w.code),
  };
}

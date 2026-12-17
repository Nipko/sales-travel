import { randomUUID } from 'node:crypto';
import type {
  FareComponent,
  FareInclusion,
  Itinerary,
  Offer,
  ProviderRawValue,
} from '@sales-travel/canonical';
import type { FlightSearchCriteria } from '@sales-travel/domain';
import { arr, num, obj, objs, str, unwrap, valueOf, type JsonObject } from '../json';
import {
  checkedAllowanceOf,
  checkedInclusionsOf,
  inclusionsOf,
  indexReferenceList,
  legOfProduct,
  priceSummaryOf,
  type CheckedAllowance,
  type MappingWarning,
  type ProductLeg,
  type ReferenceIndex,
} from './catalog';

export const TRAVELPORT_PROVIDER_NAME = 'travelport';

/** Caché de búsqueda de Travelport (docs/travelport/01 §4.1). Se resta un minuto de margen. */
const SEARCH_CACHE_MINUTES: Readonly<Record<string, number>> = { GDS: 12, NDC: 34 };
const MAX_OFFERS = 200;
/** Vueltas combinables por ida en una ida y vuelta: suficientes para elegir horario, sin inflar. */
const MAX_RETURNS_PER_OUTBOUND = 8;

/** Lo que el ACL necesita para volver a nombrar la oferta ante Travelport. Sin PII. */
export interface TravelportOfferRef {
  /** `CatalogProductOfferings/Identifier/value` de la búsqueda. */
  readonly catalogId: string;
  readonly legs: readonly { readonly offering: string; readonly product: string }[];
  readonly contentSource: string;
  /** `OfferListResponse/Identifier/value` de AirPrice, sin el sufijo `_PC`. */
  readonly pricedCatalogId?: string;
  /** `OfferID[].id` de AirPrice (`o0`…), para pedir asientos desde la oferta tarifada. */
  readonly pricedOfferIds?: readonly string[];
}

export function offerRefString(ref: TravelportOfferRef): string {
  return ref.legs.map((l) => `${l.offering}:${l.product}`).join('|');
}

export function toProviderRaw(ref: TravelportOfferRef): Record<string, ProviderRawValue> {
  return {
    catalogId: ref.catalogId,
    legs: ref.legs.map((l) => ({ offering: l.offering, product: l.product })),
    contentSource: ref.contentSource,
    ...(ref.pricedCatalogId === undefined ? {} : { pricedCatalogId: ref.pricedCatalogId }),
    ...(ref.pricedOfferIds === undefined ? {} : { pricedOfferIds: [...ref.pricedOfferIds] }),
  };
}

/** Lee la referencia que escribió este ACL. `undefined` si la oferta no es de Travelport. */
export function readOfferRef(offer: Offer): TravelportOfferRef | undefined {
  if (offer.provider.name !== TRAVELPORT_PROVIDER_NAME) return undefined;
  const raw = offer.provider.raw;
  const catalogId = str(raw?.['catalogId']);
  const legs = objs(raw?.['legs'])
    .map((l) => ({ offering: str(l['offering']), product: str(l['product']) }))
    .filter(
      (l): l is { offering: string; product: string } =>
        l.offering !== undefined && l.product !== undefined,
    );
  if (catalogId === undefined || legs.length === 0) return undefined;
  const pricedCatalogId = str(raw?.['pricedCatalogId']);
  const pricedOfferIds = arr(raw?.['pricedOfferIds'])
    .map(str)
    .filter((s): s is string => s !== undefined);
  return {
    catalogId,
    legs,
    contentSource: str(raw?.['contentSource']) ?? 'GDS',
    ...(pricedCatalogId === undefined ? {} : { pricedCatalogId }),
    ...(pricedOfferIds.length === 0 ? {} : { pricedOfferIds }),
  };
}

interface Option {
  readonly offering: string;
  readonly sequence: number;
  readonly product: string;
  readonly brandRef?: string;
  readonly termsRef?: string;
  readonly codes: ReadonlySet<string>;
  readonly price?: JsonObject;
  readonly totalMinor: number;
  readonly contentSource: string;
}

export interface SearchMapResult {
  readonly offers: Offer[];
  readonly warnings: MappingWarning[];
}

export function mapSearchResponse(
  body: unknown,
  criteria: FlightSearchCriteria,
  tenantId: string,
  now: Date = new Date(),
): SearchMapResult {
  const warnings: MappingWarning[] = [];
  const root = unwrap(body, 'CatalogProductOfferingsResponse');
  const catalogs = obj(root?.['CatalogProductOfferings']);
  const catalogId = valueOf(catalogs?.['Identifier']);
  if (catalogs === undefined) return { offers: [], warnings };
  if (catalogId === undefined) {
    // Sin identificador del catálogo no se puede tarifar ni reservar por referencia.
    warnings.push({ code: 'catalog-without-identifier' });
    return { offers: [], warnings };
  }
  const refs = indexReferenceList(root?.['ReferenceList']);

  const bySequence = new Map<number, Option[]>();
  objs(catalogs['CatalogProductOffering']).forEach((cpo, index) => {
    const offering = str(cpo['id']) ?? valueOf(cpo['Identifier']);
    if (offering === undefined) return;
    const sequence = num(cpo['sequence']) ?? index + 1;
    for (const pbo of objs(cpo['ProductBrandOptions'])) {
      for (const offeringNode of objs(pbo['ProductBrandOffering'])) {
        const option = optionOf(offering, sequence, offeringNode);
        if (option === undefined) continue;
        const list = bySequence.get(sequence) ?? [];
        list.push(option);
        bySequence.set(sequence, list);
      }
    }
  });

  const sequences = [...bySequence.keys()].sort((a, b) => a - b);
  const expectedLegs = criteria.legs?.length ?? (criteria.returnDate === undefined ? 1 : 2);
  if (sequences.length === 0) return { offers: [], warnings };
  if (sequences.length !== expectedLegs) {
    warnings.push({ code: 'leg-count-mismatch', detail: `${sequences.length}/${expectedLegs}` });
    return { offers: [], warnings };
  }

  const offers: Offer[] = [];
  // Ida y vuelta: cada ida con TODAS sus vueltas combinables (hasta un tope), no sólo la más
  // barata, para que el vendedor elija el horario de regreso (CAMP-06). Las opciones que comparten
  // `CombinabilityCode` forman un grupo de precio: su `BestCombinablePrice` es el del viaje
  // completo con cualquiera de ellas (DevKit v26.11.1), así que el precio de cada par sale de la
  // vuelta elegida. AirPrice lo revalida antes de reservar.
  if (sequences.length === 2) {
    for (const first of bySequence.get(sequences[0]!)!) {
      const returns = (bySequence.get(sequences[1]!) ?? [])
        .filter((o) => [...o.codes].some((c) => first.codes.has(c)))
        .sort((a, b) => a.totalMinor - b.totalMinor)
        .slice(0, MAX_RETURNS_PER_OUTBOUND);
      if (returns.length === 0) {
        warnings.push({ code: 'not-combinable' });
        continue;
      }
      for (const back of returns) {
        if (offers.length >= MAX_OFFERS) return { offers, warnings };
        const outbound = back.price === undefined ? first : { ...first, price: back.price };
        const offer = buildOffer([outbound, back], catalogId, refs, tenantId, now, warnings);
        if (offer !== undefined) offers.push(offer);
      }
    }
    return { offers, warnings };
  }

  for (const first of bySequence.get(sequences[0]!)!) {
    if (offers.length >= MAX_OFFERS) break;
    const chosen: Option[] = [first];
    let combinable = true;
    for (const seq of sequences.slice(1)) {
      const candidates = (bySequence.get(seq) ?? []).filter((o) =>
        [...o.codes].some((c) => first.codes.has(c)),
      );
      if (candidates.length === 0) {
        combinable = false;
        break;
      }
      chosen.push(candidates.reduce((a, b) => (b.totalMinor < a.totalMinor ? b : a)));
    }
    if (!combinable) {
      warnings.push({ code: 'not-combinable' });
      continue;
    }
    const offer = buildOffer(chosen, catalogId, refs, tenantId, now, warnings);
    if (offer !== undefined) offers.push(offer);
  }
  return { offers, warnings };
}

function optionOf(offering: string, sequence: number, node: JsonObject): Option | undefined {
  const product = str(objs(node['Product'])[0]?.['productRef']);
  if (product === undefined) return undefined;
  const price = obj(node['BestCombinablePrice']) ?? obj(node['Price']);
  const total = num(price?.['TotalPrice']);
  const brandRef = str(obj(node['Brand'])?.['BrandRef']);
  const termsRef = str(obj(node['TermsAndConditions'])?.['termsAndConditionsRef']);
  return {
    offering,
    sequence,
    product,
    codes: new Set(
      arr(node['CombinabilityCode'])
        .map(str)
        .filter((s): s is string => s !== undefined),
    ),
    totalMinor: total === undefined ? Number.POSITIVE_INFINITY : Math.round(total * 100),
    contentSource: (str(node['ContentSource']) ?? 'GDS').toUpperCase(),
    ...(price === undefined ? {} : { price }),
    ...(brandRef === undefined ? {} : { brandRef }),
    ...(termsRef === undefined ? {} : { termsRef }),
  };
}

function buildOffer(
  chosen: readonly Option[],
  catalogId: string,
  refs: ReferenceIndex,
  tenantId: string,
  now: Date,
  warnings: MappingWarning[],
): Offer | undefined {
  const first = chosen[0]!;
  // Supuesto a confirmar en el sandbox: `BestCombinablePrice` de la primera opción es el precio
  // del VIAJE completo con la mejor combinable. La revalidación (AirPrice) lo corrige si no.
  const price = priceSummaryOf(first.price);
  if (price === undefined) {
    warnings.push({ code: 'offer-without-price' });
    return undefined;
  }

  const legs: ProductLeg[] = [];
  const brands: (JsonObject | undefined)[] = [];
  const checked: (CheckedAllowance | undefined)[] = [];
  for (const option of chosen) {
    const product = refs.products.get(option.product);
    const leg = product === undefined ? undefined : legOfProduct(product, refs, warnings);
    if (leg === undefined) return undefined;
    legs.push(leg);
    const brandRef = option.brandRef ?? leg.brandRef;
    brands.push(brandRef === undefined ? undefined : refs.brands.get(brandRef));
    const terms = option.termsRef === undefined ? undefined : refs.terms.get(option.termsRef);
    checked.push(checkedAllowanceOf(terms, option.product));
  }

  const itineraries: Itinerary[] = legs.map((leg, i) => {
    const allowance = checked[i];
    return {
      segments: leg.segments,
      totalDurationMinutes: leg.totalDurationMinutes,
      stops: leg.segments.length - 1,
      ...(allowance === undefined ? {} : { baggage: { checked: allowanceOf(allowance) } }),
    };
  });

  let segmentIndex = 0;
  const fareComponents: FareComponent[] = legs.map((leg, i) => {
    const refsOfLeg = leg.segments.map(() => segmentIndex++);
    const brand = brands[i];
    const brandName = str(brand?.['name']);
    const brandCode = str(brand?.['code']) ?? valueOf(brand?.['Identifier']) ?? str(brand?.['id']);
    const fromBrand = inclusionsOf(brand);
    const allowance = checked[i];
    // La marca manda si ya dice la facturada; si no, la de los términos del producto.
    const includes =
      allowance === undefined || fromBrand.some((item) => item.kind === 'checked-bag')
        ? fromBrand
        : [...fromBrand, ...checkedInclusionsOf(allowance)];
    const firstSeg = leg.segments[0]!;
    const lastSeg = leg.segments[leg.segments.length - 1]!;
    return {
      segmentRefs: refsOfLeg,
      origin: firstSeg.origin,
      destination: lastSeg.destination,
      bookingClasses: leg.bookingClasses,
      ...(leg.cabin === undefined ? {} : { cabin: leg.cabin }),
      ...(leg.fareBasisCode === undefined ? {} : { fareBasisCode: leg.fareBasisCode }),
      ...(brandName === undefined && brandCode === undefined
        ? {}
        : {
            brand: {
              ...(brandCode === undefined ? {} : { code: brandCode }),
              ...(brandName === undefined ? {} : { name: brandName }),
            },
          }),
      ...(includes.length === 0 ? {} : { includes }),
    };
  });

  const contentSource = first.contentSource === 'NDC' ? 'NDC' : 'GDS';
  const ref: TravelportOfferRef = {
    catalogId,
    legs: chosen.map((o) => ({ offering: o.offering, product: o.product })),
    contentSource,
  };
  const expiry = expiryOf(first, refs, now, contentSource);
  const cabin = legs[0]!.cabin ?? legs[0]!.segments[0]!.cabin;
  const sameBrand = fareComponents.every((c) => c.brand?.name === fareComponents[0]!.brand?.name);
  const brandName = fareComponents[0]!.brand?.name;
  const policies = policiesOf(fareComponents.map((c) => c.includes));
  // La oferta promete la facturada que cumplen TODOS los trayectos; sin dato en alguno, no se dice.
  const offerChecked = checked.every((a): a is CheckedAllowance => a !== undefined)
    ? checked.reduce<CheckedAllowance | undefined>(
        (least, a) => (least === undefined || a.qty < least.qty ? a : least),
        undefined,
      )
    : undefined;

  return {
    id: randomUUID(),
    tenantId,
    products: ['flight'],
    provider: {
      name: TRAVELPORT_PROVIDER_NAME,
      offerRef: offerRefString(ref),
      source: contentSource,
      raw: toProviderRaw(ref),
    },
    total: price.total,
    baseFare: price.base,
    taxes: price.taxes,
    ...(price.fees === undefined ? {} : { fees: price.fees }),
    ...(price.breakdown.length === 0 ? {} : { fareBreakdown: price.breakdown }),
    itineraries,
    fareComponents,
    ...(offerChecked === undefined ? {} : { baggage: { checked: allowanceOf(offerChecked) } }),
    ...(sameBrand && brandName !== undefined ? { fareFamily: { name: brandName, cabin } } : {}),
    ...(policies === undefined ? {} : { policies }),
    fetchedAt: now.toISOString(),
    expiresAt: expiry.at,
    expiresAtSource: expiry.source,
  };
}

function allowanceOf(allowance: CheckedAllowance): { qty: number; weightKg?: number } {
  return {
    qty: allowance.qty,
    ...(allowance.weightKg === undefined ? {} : { weightKg: allowance.weightKg }),
  };
}

function expiryOf(
  option: Option,
  refs: ReferenceIndex,
  now: Date,
  source: string,
): { at: string; source: 'provider' | 'platform-policy' } {
  const terms = option.termsRef === undefined ? undefined : refs.terms.get(option.termsRef);
  return catalogExpiry(str(terms?.['ExpiryDate']), now, source);
}

/** Travelport manda fechas locales sin zona (`2026-12-02T14:00:00`); son UTC. */
export function parseTravelportInstant(value: string | undefined): number {
  if (value === undefined) return NaN;
  return Date.parse(/(?:[zZ]|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value}Z`);
}

/**
 * Vigencia de una oferta de Travelport.
 *
 * `TermsAndConditions.ExpiryDate` es el plazo de EMISIÓN (≈24 h), no la vida del catálogo: la
 * oferta se puede cotizar o reservar por referencia sólo mientras dure la caché de Travelport
 * (12 min GDS / 34 NDC). Se toma lo que venza primero; usar sólo la de emisión mostraba vigente
 * por un día una tarifa que a los 12 minutos devolvía 1G/9016 (CAMP-32).
 */
export function catalogExpiry(
  declared: string | undefined,
  now: Date,
  source: string,
): { at: string; source: 'provider' | 'platform-policy' } {
  const cacheMs = now.getTime() + ((SEARCH_CACHE_MINUTES[source] ?? 12) - 1) * 60_000;
  const declaredMs = parseTravelportInstant(declared);
  if (Number.isFinite(declaredMs) && declaredMs > now.getTime() && declaredMs < cacheMs) {
    return { at: new Date(declaredMs).toISOString(), source: 'provider' };
  }
  return { at: new Date(cacheMs).toISOString(), source: 'platform-policy' };
}

/**
 * Cambios y reembolso: sólo se afirma si TODOS los trayectos lo informan y coinciden. Con un
 * trayecto sin dato, el viaje entero queda «no informado».
 */
function policiesOf(
  perLeg: readonly (readonly FareInclusion[] | undefined)[],
): { changeable?: boolean; refundable?: boolean } | undefined {
  const verdict = (kind: FareInclusion['kind']): boolean | undefined => {
    const values = perLeg.map((inc) => inc?.find((i) => i.kind === kind)?.status);
    if (values.some((v) => v === undefined)) return undefined;
    if (values.every((v) => v !== 'not-offered')) return true;
    if (values.every((v) => v === 'not-offered')) return false;
    return undefined;
  };
  const changeable = verdict('change');
  const refundable = verdict('refund');
  if (changeable === undefined && refundable === undefined) return undefined;
  return {
    ...(changeable === undefined ? {} : { changeable }),
    ...(refundable === undefined ? {} : { refundable }),
  };
}

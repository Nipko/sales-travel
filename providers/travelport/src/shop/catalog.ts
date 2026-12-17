import type {
  CabinClass,
  FareBreakdownEntry,
  FareInclusion,
  Money,
  PaxType,
  Segment,
  TaxLine,
} from '@sales-travel/canonical';
import { arr, num, obj, objs, str, valueOf, type JsonObject } from '../json';
import { isoDurationMinutes, resolveFlightTimes } from './airport-time';

/** Aviso de mapeo: código estable + ruta, nunca valores de pasajero. */
export interface MappingWarning {
  readonly code: string;
  readonly detail?: string;
}

/**
 * `ReferenceList[]` indexado por id. Travelport lo manda como arreglo de listas tipadas
 * (`ReferenceListFlight`, `ReferenceListProduct`, `ReferenceListBrand`,
 * `ReferenceListTermsAndConditions`); se reconoce cada una por `@type` o por la clave que trae.
 */
export interface ReferenceIndex {
  readonly flights: ReadonlyMap<string, JsonObject>;
  readonly products: ReadonlyMap<string, JsonObject>;
  readonly brands: ReadonlyMap<string, JsonObject>;
  readonly terms: ReadonlyMap<string, JsonObject>;
}

function byId(items: JsonObject[]): Map<string, JsonObject> {
  const out = new Map<string, JsonObject>();
  for (const item of items) {
    const id = str(item['id']);
    if (id !== undefined) out.set(id, item);
  }
  return out;
}

export function indexReferenceList(list: unknown): ReferenceIndex {
  const flights: JsonObject[] = [];
  const products: JsonObject[] = [];
  const brands: JsonObject[] = [];
  const terms: JsonObject[] = [];
  for (const ref of objs(list)) {
    const type = str(ref['@type']) ?? '';
    if (type === 'ReferenceListFlight' || ref['Flight'] !== undefined)
      flights.push(...objs(ref['Flight']));
    if (type === 'ReferenceListProduct' || ref['Product'] !== undefined)
      products.push(...objs(ref['Product']));
    if (type === 'ReferenceListBrand' || ref['Brand'] !== undefined)
      brands.push(...objs(ref['Brand']));
    if (type === 'ReferenceListTermsAndConditions' || ref['TermsAndConditions'] !== undefined) {
      terms.push(...objs(ref['TermsAndConditions']));
    }
  }
  return {
    flights: byId(flights),
    products: byId(products),
    brands: byId(brands),
    terms: byId(terms),
  };
}

const CABIN_BY_TRAVELPORT: Readonly<Record<string, CabinClass>> = {
  economy: 'economy',
  premiumeconomy: 'premium_economy',
  'premium economy': 'premium_economy',
  business: 'business',
  first: 'first',
};

export function cabinOf(v: unknown): CabinClass | undefined {
  const s = str(v)?.toLowerCase().replace(/_/g, '');
  return s === undefined ? undefined : CABIN_BY_TRAVELPORT[s];
}

/** `ADT`/`CNN`/`CHD`/`INF`/`INS` → tipo canónico. Los PTC de descuento (`C05`, `STU`…) no se mapean. */
export function paxTypeOf(ptc: string | undefined): PaxType | undefined {
  if (ptc === undefined) return undefined;
  const p = ptc.toUpperCase();
  if (p === 'ADT') return 'ADT';
  if (p === 'CNN' || p === 'CHD' || /^C\d{2}$/.test(p)) return 'CHD';
  if (p === 'INF' || p === 'INS') return 'INF';
  return undefined;
}

/**
 * Importe de Travelport (unidades mayores) → `Money` en centavos, la convención de la plataforma
 * (`Money.fromMajor`). La moneda sale de `CurrencyCode.value` del contenedor.
 */
export function moneyOf(amount: unknown, currency: string): Money | undefined {
  const n = num(amount);
  if (n === undefined || n < 0) return undefined;
  return { amountMinor: Math.round(n * 100), currency };
}

export function currencyOf(priceLike: JsonObject | undefined): string | undefined {
  if (priceLike === undefined) return undefined;
  const c = valueOf(priceLike['CurrencyCode']);
  return c !== undefined && /^[A-Z]{3}$/.test(c) ? c : undefined;
}

export interface PriceSummary {
  readonly total: Money;
  readonly base: Money;
  readonly taxes: Money;
  readonly fees?: Money;
  readonly breakdown: FareBreakdownEntry[];
}

/**
 * `BestCombinablePrice` (búsqueda) o `Price` (AirPrice/reserva): misma forma `PriceDetail`.
 *
 * Supuesto a confirmar en el sandbox: `PriceBreakdown[].Amount` es POR PASAJERO y `quantity` es
 * cuántos de ese tipo. Si `Total × quantity` no cuadra con `TotalPrice`, se descarta el desglose
 * (el total sí se conserva): un desglose que no suma es una factura que no se puede explicar.
 */
export function priceSummaryOf(price: JsonObject | undefined): PriceSummary | undefined {
  const currency = currencyOf(price);
  if (price === undefined || currency === undefined) return undefined;
  const total = moneyOf(price['TotalPrice'], currency);
  const base = moneyOf(price['Base'], currency);
  if (total === undefined || base === undefined) return undefined;
  const taxes = moneyOf(price['TotalTaxes'], currency) ?? { amountMinor: 0, currency };
  const fees = moneyOf(price['TotalFees'], currency);

  const breakdown: FareBreakdownEntry[] = [];
  let sum = 0;
  let complete = true;
  for (const entry of objs(price['PriceBreakdown'])) {
    const paxType = paxTypeOf(
      str(entry['requestedPassengerType']) ?? str(entry['passengerTypeCode']),
    );
    const quantity = num(entry['quantity']);
    const amount = obj(entry['Amount']);
    const baseP = moneyOf(amount?.['Base'], currency);
    const taxesNode = obj(amount?.['Taxes']);
    const taxesP = moneyOf(taxesNode?.['TotalTaxes'] ?? amount?.['TotalTaxes'], currency) ?? {
      amountMinor: 0,
      currency,
    };
    const totalP = moneyOf(amount?.['Total'], currency);
    if (paxType === undefined || quantity === undefined || quantity < 1 || baseP === undefined) {
      complete = false;
      continue;
    }
    const taxLines = taxLinesOf(taxesNode, currency, taxesP);
    breakdown.push({
      paxType,
      paxCount: quantity,
      basePerPax: baseP,
      taxesPerPax: taxesP,
      ...(taxLines === undefined ? {} : { taxLines }),
    });
    sum += (totalP?.amountMinor ?? baseP.amountMinor + taxesP.amountMinor) * quantity;
  }
  const breakdownOk =
    complete && breakdown.length > 0 && Math.abs(sum - total.amountMinor) <= breakdown.length;

  return {
    total,
    base,
    taxes,
    ...(fees === undefined || fees.amountMinor === 0 ? {} : { fees }),
    breakdown: breakdownOk ? breakdown : [],
  };
}

function taxLinesOf(
  taxes: JsonObject | undefined,
  currency: string,
  total: Money,
): TaxLine[] | undefined {
  if (taxes === undefined) return undefined;
  const lines: TaxLine[] = [];
  for (const t of objs(taxes['Tax'])) {
    const code = str(t['taxCode']);
    const amount = moneyOf(t['value'], currency);
    if (code === undefined || amount === undefined || code.length > 10) return undefined;
    lines.push({ code, amount });
  }
  if (lines.length === 0 || lines.length > 60) return undefined;
  const sum = lines.reduce((s, l) => s + l.amount.amountMinor, 0);
  return Math.abs(sum - total.amountMinor) <= lines.length ? lines : undefined;
}

export interface ProductLeg {
  readonly segments: Segment[];
  readonly fareBasisCode?: string;
  readonly bookingClasses: string[];
  readonly cabin?: CabinClass;
  readonly brandRef?: string;
  readonly totalDurationMinutes: number;
}

/**
 * Un `ProductAir` → los segmentos de un trayecto. La clase y cabina de cada segmento salen del
 * `FlightProduct` del primer `PassengerFlight` (los demás tipos de pasajero viajan igual).
 */
export function legOfProduct(
  product: JsonObject,
  refs: ReferenceIndex,
  warnings: MappingWarning[],
): ProductLeg | undefined {
  const passengerFlight = objs(product['PassengerFlight'])[0];
  const flightProducts = objs(passengerFlight?.['FlightProduct']);
  const bySegment = new Map<number, JsonObject>();
  for (const fp of flightProducts) {
    for (const s of arr(fp['segmentSequence'])) {
      const n = num(s);
      if (n !== undefined) bySegment.set(n, fp);
    }
  }

  const segments: Segment[] = [];
  const flightSegments = objs(product['FlightSegment']).sort(
    (a, b) => (num(a['sequence']) ?? 0) - (num(b['sequence']) ?? 0),
  );
  for (const fs of flightSegments) {
    const seq = num(fs['sequence']) ?? segments.length + 1;
    const flightNode = obj(fs['Flight']);
    const ref = str(flightNode?.['FlightRef']);
    // En la búsqueda el vuelo es una referencia; en AirPrice y en la reserva viene en línea.
    const flight = ref !== undefined ? refs.flights.get(ref) : flightNode;
    const fp = bySegment.get(seq) ?? flightProducts[0];
    const segment = flight === undefined ? undefined : segmentOf(flight, fp, warnings);
    if (segment === undefined) return undefined;
    segments.push(segment);
  }
  if (segments.length === 0 || segments.length > 8) {
    warnings.push({ code: 'product-without-segments' });
    return undefined;
  }

  const first = segments[0]!;
  const last = segments[segments.length - 1]!;
  const span = Math.round((Date.parse(last.arrivalAt) - Date.parse(first.departureAt)) / 60_000);
  const totalDurationMinutes = isoDurationMinutes(str(product['totalDuration'])) ?? span;
  const fareBasisCode = str(flightProducts[0]?.['fareBasisCode']);
  const brandRef = str(obj(flightProducts[0]?.['Brand'])?.['BrandRef']);
  const cabin = cabinOf(flightProducts[0]?.['cabin']);
  return {
    segments,
    bookingClasses: [...new Set(segments.map((s) => s.bookingClass))],
    totalDurationMinutes: totalDurationMinutes > 0 ? totalDurationMinutes : Math.max(span, 1),
    ...(fareBasisCode === undefined ? {} : { fareBasisCode }),
    ...(brandRef === undefined ? {} : { brandRef }),
    ...(cabin === undefined ? {} : { cabin }),
  };
}

function segmentOf(
  flight: JsonObject,
  fp: JsonObject | undefined,
  warnings: MappingWarning[],
): Segment | undefined {
  const dep = obj(flight['Departure']);
  const arrv = obj(flight['Arrival']);
  const origin = str(dep?.['location']);
  const destination = str(arrv?.['location']);
  const carrier = str(flight['carrier']);
  const number = str(flight['number']);
  const bookingClass = str(fp?.['classOfService']);
  const cabin = cabinOf(fp?.['cabin']) ?? 'economy';
  if (
    origin === undefined ||
    destination === undefined ||
    carrier === undefined ||
    number === undefined ||
    bookingClass === undefined ||
    !/^[A-Z]$/.test(bookingClass) ||
    !/^\d{1,4}[A-Z]?$/.test(number)
  ) {
    warnings.push({ code: 'segment-invalid' });
    return undefined;
  }
  const times = resolveFlightTimes({
    origin,
    destination,
    departureDate: str(dep?.['date']),
    departureTime: str(dep?.['time']),
    arrivalDate: str(arrv?.['date']),
    arrivalTime: str(arrv?.['time']),
    ...(isoDurationMinutes(str(flight['duration'])) === undefined
      ? {}
      : { durationMinutes: isoDurationMinutes(str(flight['duration']))! }),
  });
  if (times === undefined) {
    warnings.push({ code: 'missing-utc-offset', detail: `${origin}-${destination}` });
    return undefined;
  }
  const operating = str(flight['operatingCarrier']);
  const operatingNumber = str(flight['operatingFlightNumber']);
  const aircraft = str(flight['equipment']);
  return {
    carrier,
    flightNumber: number,
    origin,
    destination,
    departureAt: times.departureAt,
    arrivalAt: times.arrivalAt,
    durationMinutes: times.durationMinutes,
    cabin,
    bookingClass,
    ...(aircraft === undefined || aircraft.length > 10 ? {} : { aircraft }),
    ...(operating === undefined || operating === carrier || !/^[A-Z0-9]{2,3}$/.test(operating)
      ? {}
      : { operatingCarrier: operating }),
    ...(operatingNumber === undefined || !/^\d{1,4}[A-Z]?$/.test(operatingNumber)
      ? {}
      : { operatingFlightNumber: operatingNumber }),
  };
}

/** `BrandAttribute[]` (classification/inclusion) → inclusiones canónicas. */
const INCLUSION_KIND: Readonly<Record<string, FareInclusion['kind']>> = {
  PersonalItem: 'personal-item',
  CarryOn: 'carry-on',
  CheckedBag: 'checked-bag',
  Rebooking: 'change',
  Refund: 'refund',
  SeatAssignment: 'seat',
};
const INCLUSION_STATUS: Readonly<Record<string, FareInclusion['status']>> = {
  Included: 'included',
  Chargeable: 'charge',
  NotOffered: 'not-offered',
};
const INCLUSION_LABEL: Readonly<Record<FareInclusion['kind'], string>> = {
  'personal-item': 'Artículo personal',
  'carry-on': 'Equipaje de mano',
  'checked-bag': 'Equipaje facturado',
  change: 'Cambios',
  refund: 'Reembolso',
  seat: 'Selección de asiento',
  other: 'Otro',
};

export function inclusionsOf(brand: JsonObject | undefined): FareInclusion[] {
  const out: FareInclusion[] = [];
  const seen = new Set<string>();
  for (const attr of objs(brand?.['BrandAttribute'])) {
    const kind = INCLUSION_KIND[str(attr['classification']) ?? ''];
    // El DevKit trae `"Not Offered"` con espacio; la guía, `NotOffered`.
    const status = INCLUSION_STATUS[(str(attr['inclusion']) ?? '').replace(/\s+/g, '')];
    if (kind === undefined || status === undefined || seen.has(kind)) continue;
    seen.add(kind);
    out.push({ kind, status, label: INCLUSION_LABEL[kind] });
  }
  return out;
}

/** La franquicia facturada de un producto, como la dicen sus términos. */
export interface CheckedAllowance {
  /** Piezas incluidas en el precio; 0 = no incluye. */
  readonly qty: number;
  readonly weightKg?: number;
  /** Con `qty: 0`, si la aerolínea la vende aparte (trae tarifa). */
  readonly sold: boolean;
}

/**
 * La maleta facturada de UN producto, de `TermsAndConditions.BaggageAllowance` (`FirstCheckedBag`).
 *
 * Los atributos de marca de Travelport (`BrandAttribute`) traen el artículo personal y la de mano,
 * pero no siempre la facturada (en la red de pruebas, LATAM y Avianca nunca la traen). Los términos
 * sí: `Text: ["0P"]` = ninguna pieza, `["1P"]` = una, `["23K"]` = por peso. Sólo se lee la facturada:
 * el `CarryOn` de los términos cuenta también el bolso (AA da «2P»), y la de mano ya la dice la marca.
 *
 * `undefined` = los términos no la informan, y así queda: no se inventa un «no incluye».
 */
export function checkedAllowanceOf(
  terms: JsonObject | undefined,
  productId: string,
): CheckedAllowance | undefined {
  const details = objs(terms?.['BaggageAllowance']).filter((detail) => {
    if (str(detail['baggageType']) !== 'FirstCheckedBag') return false;
    const products = arr(detail['ProductRef']).map(str);
    if (products.length > 0 && !products.includes(productId)) return false;
    const ptcs = arr(detail['passengerTypeCodes']).map(str);
    return ptcs.length === 0 || ptcs.includes('ADT');
  });
  const detail = details[0];
  if (detail === undefined) return undefined;

  const items = objs(detail['BaggageItem']);
  const texts = [...arr(detail['Text']).map(str), ...items.map((item) => str(item['Text']))].filter(
    (t): t is string => t !== undefined,
  );
  const pieces = texts.map((t) => /^\s*(\d+)\s*P(?:C|CS)?\s*$/i.exec(t)).find(Boolean);
  const kilos = texts.map((t) => /^\s*(\d+)\s*K(?:G|GS)?\s*$/i.exec(t)).find(Boolean);
  const weightText = texts.map((t) => /(\d+)\s*KG/i.exec(t)).find(Boolean);
  const weightKg = kilos ? Number(kilos[1]) : weightText ? Number(weightText[1]) : undefined;
  const sold = items.some((item) => obj(item['BaggageFee']) !== undefined);

  let qty: number | undefined;
  if (pieces) qty = Number(pieces[1]);
  else if (kilos) qty = Number(kilos[1]) > 0 ? 1 : 0;
  else {
    const included = items.map((item) => str(item['includedInOfferPrice'])?.toLowerCase());
    if (included.includes('yes')) {
      qty = Math.max(1, ...items.map((item) => num(item['quantity']) ?? 1));
    } else if (included.includes('no')) qty = 0;
  }
  if (qty === undefined) return undefined;
  return {
    qty,
    ...(qty > 0 && weightKg !== undefined && weightKg > 0 ? { weightKg } : {}),
    sold,
  };
}

const ORDINAL = ['1.ª', '2.ª', '3.ª'];

/** La facturada de los términos como inclusiones de la marca: una fila incluida por pieza. */
export function checkedInclusionsOf(allowance: CheckedAllowance): FareInclusion[] {
  if (allowance.qty === 0) {
    return [
      {
        kind: 'checked-bag',
        status: allowance.sold ? 'charge' : 'not-offered',
        label: INCLUSION_LABEL['checked-bag'],
      },
    ];
  }
  const peso = allowance.weightKg === undefined ? '' : ` ${String(allowance.weightKg)} kg`;
  return Array.from({ length: allowance.qty }, (_, i) => ({
    kind: 'checked-bag' as const,
    status: 'included' as const,
    label:
      allowance.qty === 1
        ? `${INCLUSION_LABEL['checked-bag']}${peso}`
        : `${ORDINAL[i] ?? `${String(i + 1)}.ª`} maleta facturada${peso}`,
  }));
}

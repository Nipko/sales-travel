import { Money } from '@sales-travel/canonical';
import type { CarOffer, CarSelection, PaymentType } from '../types.js';
import { bool, num, str } from '../internal/coerce.js';
import { AgentCarsApiError } from '../http/agent-cars-http.client.js';
import { SELECTION_INVALID_MARK } from '../internal/error-body.js';

/**
 * Normaliza la URL de imagen del auto a absoluta. La matriz devuelve paths relativos tipo
 * "/cdn/images/cars/X.jpg" que se sirven desde https://cdn.agentcars.com/images/cars/X.jpg
 * (se quita el prefijo "/cdn"). La selección ya trae URLs absolutas (Amadeus), se dejan igual.
 * Desde el 2026-10-13 AgentCars manda `default-noimage.png` cuando la rentadora no tiene foto:
 * se trata como sin foto, así la pantalla pinta su propio marcador.
 */
function absImg(raw: string): string {
  if (!raw || /default-noimage/i.test(raw)) return '';
  if (raw.startsWith('http')) return raw;
  const path = raw.replace(/^\/cdn/, '');
  return `https://cdn.agentcars.com${path.startsWith('/') ? '' : '/'}${path}`;
}

// ──────────── GetMatrix ────────────
// La respuesta real de get-matrix es un OBJETO agrupado por categoría:
//   { "Economy Automatic": [ {car}, {car} ], "Compact": [ {car} ], ... }
// (no un array plano). Se aplanan todos los grupos antes de mapear.

interface RawCarOffer {
  category?: string;
  sippCode?: string;
  companyCode?: string;
  companyName?: string;
  rateAmount?: number | string;
  payment_option?: string;
  currency?: string;
  carModel?: string;
  doors?: number | string;
  passengers?: number | string;
  bags?: number | string;
  trans?: string;
  air?: string | boolean;
  km_included?: string;
  baseAprox?: number | string;
  taxAprox?: number | string;
  convertedCurrency?: string;
  convertedRateAmount?: number | string;
  ccrc?: string;
  rateType?: string;
  rateIdentifier?: string | number;
  img?: string;
  companyImg?: string;
}

export function mapMatrixOffers(raw: Record<string, RawCarOffer[]>): CarOffer[] {
  // Object.values aplana tanto el objeto-por-categoría como, defensivamente, un array plano.
  return Object.values(raw ?? {})
    .flat()
    .filter((c): c is RawCarOffer => c != null && typeof c === 'object')
    .map(mapCarOffer);
}

function mapCarOffer(r: RawCarOffer): CarOffer {
  const currency = str(r.currency) || 'USD';
  const convertedCurrency = str(r.convertedCurrency);

  const offer: CarOffer = {
    category: str(r.category),
    sippCode: str(r.sippCode),
    companyCode: str(r.companyCode),
    companyName: str(r.companyName),
    rateAmount: Money.fromMajor(num(r.rateAmount), currency),
    // payment_option en la matriz es un índice de tarifa ("3"), NO el modo de pago. El modo de pago
    // real lo elige el usuario / se resuelve en la selección (rates.{ppd|pod}); acá default 'ppd'.
    paymentOption: 'ppd',
    carModel: str(r.carModel),
    doors: num(r.doors),
    passengers: num(r.passengers),
    bags: num(r.bags),
    trans: str(r.trans),
    air: bool(r.air),
    kmIncluded: str(r.km_included),
    base: Money.fromMajor(num(r.baseAprox), currency),
    tax: Money.fromMajor(num(r.taxAprox), currency),
  };
  if (convertedCurrency && r.convertedRateAmount !== undefined) {
    offer.convertedRateAmount = Money.fromMajor(num(r.convertedRateAmount), convertedCurrency);
  }
  if (r.ccrc) offer.ccrc = str(r.ccrc);
  if (r.rateType) offer.rateType = str(r.rateType);
  const rateIdentifier =
    typeof r.rateIdentifier === 'number' ? String(r.rateIdentifier) : str(r.rateIdentifier);
  if (rateIdentifier) offer.rateIdentifier = rateIdentifier;
  const img = absImg(str(r.img));
  if (img) offer.imageUrl = img;
  const companyImg = absImg(str(r.companyImg));
  if (companyImg) offer.companyImageUrl = companyImg;
  return offer;
}

// ──────────── GetSelection ────────────
// La respuesta real de get-selection es ANIDADA:
//   { uniqid, carInfo: { <SIPP>: {...} }, rates: { <rateId>: { ppd?: {...}, pod?: {...} } }, currency }
// El auto vive en carInfo[SIPP] y el precio en rates[rateId][ppd|pod].

interface RawSelectionCarInfo {
  sippCode?: string;
  doors?: number | string;
  passengers?: number | string;
  bags?: number | string;
  air_conditioner?: string | boolean;
  transmission?: string;
  categoryName?: string;
  companyCode?: string;
  companyName?: string;
  carModel?: string;
  km_included?: string;
  img?: string;
}

interface RawSelectionRate {
  rateTypeId?: string;
  payment_option?: string;
  companyCode?: string;
  sippCode?: string;
  currency?: string;
  baseAprox?: number | string;
  taxAprox?: number | string;
  totalAprox?: number | string;
  amount?: number | string;
  convertedCurrency?: string;
  convertedTotalAprox?: number | string;
}

interface RawSelection {
  uniqid?: string;
  carInfo?: Record<string, RawSelectionCarInfo>;
  rates?: Record<string, Partial<Record<PaymentType, RawSelectionRate>>>;
  currency?: string;
}

/** Lo que pidió la selección: la tarifa se elige con esto, no con el orden de la respuesta. */
export interface SelectionWanted {
  paymentType?: PaymentType | undefined;
  rateType?: string | undefined;
}

const CURRENCY_RE = /^[A-Z]{3}$/;

/** Un monto que vino y se puede leer; `undefined` si falta o no es un número. */
function amountOf(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.replace(/,/g, ''));
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function currencyOf(...candidates: unknown[]): string | undefined {
  for (const c of candidates) {
    const code = str(c).trim().toUpperCase();
    if (CURRENCY_RE.test(code)) return code;
  }
  return undefined;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Una selección que no se puede reservar tal como vino: se corta antes de guardarla. */
function invalidSelection(reason: string): AgentCarsApiError {
  return new AgentCarsApiError(200, `${SELECTION_INVALID_MARK}: ${reason}`, '/get-selection');
}

/**
 * La tarifa que se pidió. Con `paymentType` sólo vale la de ese modo de pago: antes se tomaba la
 * primera y se prefería prepago, y un auto buscado «pago en destino» se reservaba prepagado. El
 * grupo del `rateType` pedido va primero; si no está (la matriz y la selección no siempre usan el
 * mismo id), el primero que tenga ese modo de pago.
 */
function pickRate(
  rates: Record<string, unknown>,
  wanted: SelectionWanted,
): { rateId: string; paymentType: PaymentType; rate: RawSelectionRate } | undefined {
  const order: PaymentType[] = wanted.paymentType ? [wanted.paymentType] : ['ppd', 'pod'];
  const ids = Object.keys(rates);
  const preferred = wanted.rateType && ids.includes(wanted.rateType) ? [wanted.rateType] : [];
  for (const rateId of [...preferred, ...ids.filter((id) => !preferred.includes(id))]) {
    const group = rates[rateId];
    if (!isRecord(group)) continue;
    for (const paymentType of order) {
      const rate = group[paymentType];
      if (isRecord(rate)) return { rateId, paymentType, rate: rate as RawSelectionRate };
    }
  }
  return undefined;
}

const PAYMENT_LABEL: Readonly<Record<PaymentType, string>> = {
  ppd: 'prepago (ppd)',
  pod: 'pago en destino (pod)',
};

export function mapSelection(raw: RawSelection, wanted: SelectionWanted = {}): CarSelection {
  const carInfo = Object.values(isRecord(raw.carInfo) ? raw.carInfo : {})[0];
  const picked = pickRate(isRecord(raw.rates) ? raw.rates : {}, wanted);
  if (!picked) {
    throw invalidSelection(
      wanted.paymentType
        ? `sin tarifa de ${PAYMENT_LABEL[wanted.paymentType]}`
        : 'sin tarifas en la respuesta',
    );
  }
  const { rate, rateId, paymentType } = picked;
  const currency = currencyOf(rate.currency, raw.currency);
  if (!currency) throw invalidSelection('sin moneda válida');
  const total = amountOf(rate.totalAprox ?? rate.amount);
  if (total === undefined || total <= 0) throw invalidSelection('sin monto total positivo');
  const base = amountOf(rate.baseAprox);
  const tax = amountOf(rate.taxAprox);
  if ((base !== undefined && base < 0) || (tax !== undefined && tax < 0)) {
    throw invalidSelection('con montos negativos');
  }
  const convertedCurrency = currencyOf(rate.convertedCurrency);
  const convertedTotal = amountOf(rate.convertedTotalAprox);

  const selection: CarSelection = {
    category: str(carInfo?.categoryName),
    sippCode: str(carInfo?.sippCode) || str(rate.sippCode),
    companyCode: str(carInfo?.companyCode) || str(rate.companyCode),
    companyName: str(carInfo?.companyName),
    rateAmount: Money.fromMajor(total, currency),
    paymentOption: paymentType,
    carModel: str(carInfo?.carModel),
    doors: num(carInfo?.doors),
    passengers: num(carInfo?.passengers),
    bags: num(carInfo?.bags),
    trans: str(carInfo?.transmission),
    air: bool(carInfo?.air_conditioner),
    kmIncluded: str(carInfo?.km_included),
    base: Money.fromMajor(base ?? 0, currency),
    tax: Money.fromMajor(tax ?? 0, currency),
    uniqid: str(raw.uniqid),
    rateCode: rateId,
    rateType: rateId,
  };
  const img = absImg(str(carInfo?.img));
  if (img) selection.imageUrl = img;
  if (convertedCurrency && convertedTotal !== undefined && convertedTotal > 0) {
    selection.convertedRateAmount = Money.fromMajor(convertedTotal, convertedCurrency);
  }
  return selection;
}

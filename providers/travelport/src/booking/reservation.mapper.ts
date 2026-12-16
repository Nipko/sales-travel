import type {
  AirlineLocator,
  OrderCreateResult,
  OrderItemResult,
  OrderView,
  ProviderIssue,
  TicketDocument,
  TicketingDeadline,
} from '@sales-travel/domain';
import type { TravelportIssue } from '../errors';
import { identifierOf, num, obj, objs, str, unwrap, valueOf, type JsonObject } from '../json';
import { currencyOf } from '../shop/catalog';

/** Sistemas de Travelport: el localizador con este `source` es el que relee la reserva. */
const TRAVELPORT_SOURCES = new Set(['1G', '1P', '1V']);

/** Estados de segmento confirmados (IATA). */
const CONFIRMED_CODES = new Set(['HK', 'KK', 'RR', 'TK', 'KL']);
const CANCELLED_CODES = new Set(['XX', 'HX', 'UN', 'UC', 'NO', 'XK']);

export function reservationOf(body: unknown): JsonObject | undefined {
  return obj(unwrap(body, 'ReservationResponse')?.['Reservation']);
}

/** El workbench viene en `Reservation.Identifier` y, en el post-commit, también en la raíz. */
export function workbenchIdOf(body: unknown): string | undefined {
  const root = unwrap(body, 'ReservationResponse');
  return identifierOf(obj(root?.['Reservation'])) ?? identifierOf(root);
}

interface Locators {
  readonly travelport?: string;
  readonly airline: AirlineLocator[];
}

export function locatorsOf(reservation: JsonObject | undefined): Locators {
  let travelport: string | undefined;
  const airline: AirlineLocator[] = [];
  for (const receipt of objs(reservation?.['Receipt'])) {
    const locator = obj(obj(receipt['Confirmation'])?.['Locator']);
    const value = str(locator?.['value']);
    const source = str(locator?.['source'])?.toUpperCase();
    if (value === undefined || !/^[A-Z0-9]{5,8}$/i.test(value)) continue;
    if (source === undefined || TRAVELPORT_SOURCES.has(source)) {
      travelport ??= value.toUpperCase();
    } else if (/^[A-Z0-9]{2,3}$/.test(source)) {
      if (!airline.some((a) => a.carrierCode === source)) {
        airline.push({ carrierCode: source, locator: value.toUpperCase() });
      }
    }
  }
  return { ...(travelport === undefined ? {} : { travelport }), airline };
}

const TICKET_NUMBER = /^\d{13}$/;

export function documentsOf(reservation: JsonObject | undefined): TicketDocument[] {
  const docs: TicketDocument[] = [];
  const seen = new Set<string>();
  for (const receipt of objs(reservation?.['Receipt'])) {
    if (str(receipt['@type']) !== 'ReceiptPayment' && receipt['Document'] === undefined) continue;
    for (const doc of objs(receipt['Document'])) {
      const number = (str(doc['Number']) ?? valueOf(doc['Number']))?.replace(/[^\d]/g, '');
      if (number === undefined || !TICKET_NUMBER.test(number) || seen.has(number)) continue;
      seen.add(number);
      const type = str(doc['@type']) ?? '';
      const status = (str(doc['status']) ?? str(doc['Status']) ?? '').toUpperCase();
      docs.push({
        number,
        kind: /EMD/i.test(type) ? 'EMD' : 'TICKET',
        status: status.includes('VOID')
          ? 'VOIDED'
          : status.includes('REFUND')
            ? 'REFUNDED'
            : status.includes('EXCHANG')
              ? 'EXCHANGED'
              : status === '' || status.includes('ISSU') || status.includes('OPEN')
                ? 'ISSUED'
                : 'UNKNOWN',
        ...(status === '' ? {} : { providerStatusCode: status.slice(0, 20) }),
      });
    }
  }
  return docs;
}

function segmentStatusCodes(reservation: JsonObject | undefined): string[] {
  const codes: string[] = [];
  for (const receipt of objs(reservation?.['Receipt'])) {
    const status = obj(obj(receipt['Confirmation'])?.['OfferStatus']);
    for (const s of objs(status?.['StatusAir'])) {
      const code = str(s['code'])?.toUpperCase();
      if (code !== undefined) codes.push(code);
    }
  }
  return codes;
}

export interface ReservationOfferSummary {
  /** `Offer.Identifier.value`, lo que piden el pago y la cancelación selectiva. */
  readonly id: string;
  /** `Offer.id` local de la reserva (`offer_1`); el pago lo repite como `id` y `offerRef`. */
  readonly localId?: string;
  readonly totalMajor: number;
  readonly currency: string;
}

export function offersOf(reservation: JsonObject | undefined): ReservationOfferSummary[] {
  const out: ReservationOfferSummary[] = [];
  for (const offer of objs(reservation?.['Offer'])) {
    const id = identifierOf(offer);
    const price = obj(offer['Price']);
    const total = num(price?.['TotalPrice']);
    const currency = currencyOf(price);
    if (id !== undefined && total !== undefined && currency !== undefined) {
      const localId = str(offer['id']);
      out.push({ id, totalMajor: total, currency, ...(localId === undefined ? {} : { localId }) });
    }
  }
  return out;
}

/** `PaymentTimeLimit` está en UTC según la guía de reserva (docs/travelport/01 §4.3). */
export function ticketingDeadlineOf(
  reservation: JsonObject | undefined,
): TicketingDeadline | undefined {
  let best: number | undefined;
  for (const offer of objs(reservation?.['Offer'])) {
    for (const terms of objs(offer['TermsAndConditionsFull'])) {
      const raw = str(terms['PaymentTimeLimit']);
      if (raw === undefined) continue;
      const ms = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : `${raw}Z`);
      if (Number.isFinite(ms) && (best === undefined || ms < best)) best = ms;
    }
  }
  if (best === undefined) return undefined;
  const iso = new Date(best).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16), zone: 'UTC' };
}

export type TravelportOrderStatus = 'confirmed' | 'ticketed' | 'cancelled';

export function statusOf(reservation: JsonObject | undefined): TravelportOrderStatus | undefined {
  if (reservation === undefined) return undefined;
  const docs = documentsOf(reservation);
  const cancelledReceipt = objs(reservation['Receipt']).some(
    (r) => str(r['@type']) === 'ReceiptCancellation',
  );
  const codes = segmentStatusCodes(reservation);
  const allCancelled = codes.length > 0 && codes.every((c) => CANCELLED_CODES.has(c));
  // Cancelada primero: en el DevKit, una reserva emitida y luego cancelada queda sin `Offer`,
  // con `ReceiptCancellation` y con el tiquete todavía en `ReceiptPayment`, sin estado. Los
  // segmentos ya no existen aunque el tiquete siga abierto (se reembolsa o se cambia aparte).
  if (cancelledReceipt || allCancelled || objs(reservation['Offer']).length === 0) {
    return 'cancelled';
  }
  const liveTickets = docs.filter((d) => d.kind === 'TICKET' && d.status === 'ISSUED');
  return liveTickets.length > 0 ? 'ticketed' : 'confirmed';
}

export function mapReservationView(body: unknown, warnings: readonly string[] = []): OrderView {
  const reservation = reservationOf(body);
  if (reservation === undefined)
    return { found: false, airlineLocators: [], warnings: [...warnings] };
  const locators = locatorsOf(reservation);
  const documents = documentsOf(reservation);
  const status = statusOf(reservation);
  const deadline = ticketingDeadlineOf(reservation);
  const tickets = documents.filter((d) => d.kind === 'TICKET').map((d) => d.number);
  return {
    found: true,
    ...(locators.travelport === undefined
      ? {}
      : { orderId: locators.travelport, pnr: locators.travelport }),
    ...(status === undefined ? {} : { status }),
    ...(tickets.length === 0 ? {} : { ticketNumbers: tickets }),
    airlineLocators: locators.airline,
    ...(documents.length === 0 ? {} : { documents }),
    ...(deadline === undefined || status !== 'confirmed' ? {} : { ticketingDeadline: deadline }),
    warnings: [...warnings],
  };
}

export function toProviderIssues(issues: readonly TravelportIssue[]): ProviderIssue[] {
  return issues.map((i) => ({
    severity: i.severity,
    category: i.category ?? 'TRAVELPORT',
    type: `${i.sourceId ?? 'API'}/${i.sourceCode ?? 'UNKNOWN'}`,
  }));
}

/** Respuesta del commit de una reserva nueva → resultado de dominio. */
export function mapCommitResult(
  body: unknown,
  issues: readonly TravelportIssue[],
): OrderCreateResult {
  const reservation = reservationOf(body);
  const locators = locatorsOf(reservation);
  const codes = segmentStatusCodes(reservation);
  const items: OrderItemResult[] = objs(reservation?.['Offer']).map((offer) => {
    const id = identifierOf(offer);
    const offerCodes = codes.length === 0 ? [] : codes;
    const confirmed = offerCodes.length > 0 && offerCodes.every((c) => CONFIRMED_CODES.has(c));
    return {
      kind: 'flight',
      ...(id === undefined ? {} : { providerItemId: id }),
      status: confirmed ? 'CONFIRMED' : 'UNCONFIRMED',
      ...(offerCodes.length === 0
        ? {}
        : { statusCode: [...new Set(offerCodes)].join(',').slice(0, 40) }),
    };
  });
  // Una reserva sin localizador legible NO es un fallo: algo se creó del otro lado. `PENDING` sin
  // localizador hace que la saga escale (`created-without-locator`) en vez de liberar la cartera
  // y dejar la cotización libre para reservarse dos veces.
  const outcome: OrderCreateResult['outcome'] =
    locators.travelport === undefined
      ? reservation === undefined
        ? 'FAILED'
        : 'PENDING'
      : items.length > 0 && items.every((i) => i.status === 'CONFIRMED')
        ? 'CONFIRMED'
        : 'PENDING';
  return {
    outcome,
    ...(locators.travelport === undefined
      ? {}
      : { orderId: locators.travelport, pnr: locators.travelport }),
    items,
    issues: toProviderIssues(issues),
    ...(locators.travelport === undefined
      ? {}
      : {
          compensation: {
            cancellableItemIds: items
              .map((i) => i.providerItemId)
              .filter((s): s is string => s !== undefined),
          },
        }),
  };
}

/**
 * Commit en dos pasos: «Not Processed» + una oferta `OfferModify` con `priceUpdatedInd` o
 * `scheduleChangeInd` significa que algo cambió y NO se creó la reserva.
 */
export function twoStepChangeOf(body: unknown): 'price' | 'schedule' | undefined {
  const root = unwrap(body, 'ReservationResponse');
  const result = obj(root?.['Result']);
  const notProcessed = /not\s*processed/i.test(str(result?.['status']) ?? '');
  for (const offer of objs(obj(root?.['Reservation'])?.['Offer'])) {
    if (str(offer['@type']) !== 'OfferModify' && !notProcessed) continue;
    if (offer['priceUpdatedInd'] === true || obj(offer['ModifyPrice']) !== undefined)
      return 'price';
    if (offer['scheduleChangeInd'] === true) return 'schedule';
  }
  return notProcessed ? 'price' : undefined;
}

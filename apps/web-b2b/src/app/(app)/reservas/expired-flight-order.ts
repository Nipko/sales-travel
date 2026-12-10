import { orderVerticalOf } from '../../../lib/order-vertical';
import type { Order } from './order-model';

/*
 * Una reserva de vuelo «Vencida» (CAMP-08): confirmada, sin emitir, y su primer vuelo ya salió. Es
 * una vista, no un estado: la orden sigue `confirmed` hasta que la conciliación automática la relea
 * al proveedor y éste diga otra cosa. Mostrarla «Confirmada» a secas prometía un viaje que ya no se
 * puede hacer con esa reserva.
 */

type DepartureInput = Pick<Order, 'selectedOffer'> & Partial<Pick<Order, 'searchCriteria'>>;
type ExpiryInput = DepartureInput & Pick<Order, 'status'> & Partial<Pick<Order, 'provider'>>;

const HOUR_MS = 60 * 60_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * El instante del primer vuelo: la salida más temprana de los segmentos (ISO con offset). Sin
 * segmentos legibles, la fecha de ida al final de ese día en la zona más atrasada (UTC-12), para no
 * dar por salido un vuelo que todavía no salió. El mismo criterio que la conciliación del API.
 */
export function firstDepartureOf(order: DepartureInput): number | null {
  let earliest: number | null = null;
  for (const itinerary of order.selectedOffer?.itineraries ?? []) {
    for (const segment of itinerary?.segments ?? []) {
      const at = Date.parse(segment?.departureAt ?? '');
      if (Number.isNaN(at)) continue;
      if (earliest === null || at < earliest) earliest = at;
    }
  }
  if (earliest !== null) return earliest;
  const match = ISO_DATE.exec(order.searchCriteria?.departureDate ?? '');
  if (match === null) return null;
  const start = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(start) ? null : start + 36 * HOUR_MS;
}

/** ¿La reserva de vuelo confirmada ya salió sin emitir? */
export function isExpiredFlightOrder(order: ExpiryInput, now: Date = new Date()): boolean {
  if (order.status !== 'confirmed') return false;
  if (orderVerticalOf(order) !== 'flights') return false;
  const departure = firstDepartureOf(order);
  return departure !== null && departure <= now.getTime();
}

export const EXPIRED_ORDER_STATUS = {
  label: 'Vencida',
  className: 'bg-orange-50 text-orange-800',
  description:
    'El vuelo ya salió y la reserva no se emitió. Consulta su estado: la aerolínea suele cancelarla sola.',
} as const;

import type { Money } from '../actions';
import type { FilteredHotel, ResultRate } from './hotel-results-filters';
import { refundBadge, type RefundBadge } from './rate-refundability';

/*
 * Lo que la tarjeta de un hotel muestra arriba de todo, sin React: la tarifa que pone el precio,
 * el precio por noche y el total, y las etiquetas que el vendedor tiene que ver antes de abrir las
 * habitaciones —régimen, si se recupera algo al cancelar, promoción y cargos en el hotel—.
 */

export interface HotelCardSummary {
  /**
   * La tarifa que pone el precio: la más barata de las que cumplen los filtros y siguen vigentes;
   * si vencieron todas, la más barata, marcada como vencida.
   */
  readonly headline?: ResultRate;
  readonly headlineExpired: boolean;
  /** El total de la estadía de esa tarifa, dividido por las noches. */
  readonly perNight?: Money;
  readonly total?: Money;
  readonly refund?: RefundBadge;
  /**
   * Con el precio de una no reembolsable arriba, la reembolsable más barata del hotel (que cumple
   * los filtros): que el vendedor sepa que existe sin abrir la lista.
   */
  readonly refundableFrom?: ResultRate;
  /** El hotel no tiene NINGUNA tarifa reembolsable en esta búsqueda, filtros aparte. */
  readonly noRefundableAtAll: boolean;
  /** La primera promoción de la tarifa del precio. */
  readonly promotion?: string;
  /** La tarifa del precio tiene cargos que se pagan en el hotel, aparte del total. */
  readonly atHotelCharges: boolean;
  /** Esos cargos en una línea, con su nombre y su importe: «Tasa turística: $ 45.000». */
  readonly atHotelText?: string;
  /**
   * Con el precio de una tarifa sin comidas arriba, la más barata del hotel que sí las incluye (y
   * cumple los filtros): «¿tiene desayuno?» es lo primero que pregunta el cliente, y sin esto la
   * tarjeta decía «Solo alojamiento» de un hotel que también vende con desayuno.
   */
  readonly mealFrom?: ResultRate;
  /** El por noche de `mealFrom` (o su total, sin noches). */
  readonly mealFromPrice?: Money;
}

/**
 * El total dividido por las noches. Es una referencia —lo que se cobra es el total—, así que si el
 * total no tiene centavos tampoco los tiene el por noche: "703.333 COP" y no "703.333,33 COP".
 * Sin noches, nada.
 */
export function perNightOf(total: Money, nights: number | undefined): Money | undefined {
  if (nights === undefined || !Number.isInteger(nights) || nights < 1) return undefined;
  const exact = total.amountMinor / nights;
  const amountMinor =
    total.amountMinor % 100 === 0 ? Math.round(exact / 100) * 100 : Math.round(exact);
  return { amountMinor, currency: total.currency };
}

export function hotelCardSummary(
  item: FilteredHotel,
  nights: number | undefined,
  isExpired: (rate: ResultRate) => boolean = () => false,
): HotelCardSummary {
  const headline = item.rates.find((r) => !isExpired(r)) ?? item.rates[0];
  const noRefundableAtAll = !item.hotel.rates.some((r) => r.refund.refundable);
  if (headline === undefined) {
    return { headlineExpired: false, noRefundableAtAll, atHotelCharges: false };
  }
  const total = headline.row.sale;
  const perNight = perNightOf(total, nights);
  const refundableFrom = headline.refund.refundable
    ? undefined
    : item.rates.find((r) => r.refund.refundable && !isExpired(r));
  const promotion = headline.row.promotions[0];
  const mealFrom =
    headline.board === 'RO' ? item.rates.find((r) => r.board !== 'RO' && !isExpired(r)) : undefined;
  const mealFromPrice =
    mealFrom === undefined
      ? undefined
      : (perNightOf(mealFrom.row.sale, nights) ?? mealFrom.row.sale);
  return {
    headline,
    headlineExpired: isExpired(headline),
    ...(perNight === undefined ? {} : { perNight }),
    total,
    refund: refundBadge(headline.refund),
    ...(refundableFrom === undefined ? {} : { refundableFrom }),
    noRefundableAtAll,
    ...(promotion === undefined ? {} : { promotion }),
    atHotelCharges: headline.row.atHotel.length > 0,
    ...(headline.row.atHotel.length > 0
      ? { atHotelText: atHotelChipText(headline.row.atHotel) }
      : {}),
    ...(mealFrom === undefined ? {} : { mealFrom }),
    ...(mealFromPrice === undefined ? {} : { mealFromPrice }),
  };
}

/** "3 noches · 2 habitaciones", lo que acompaña al total. */
export function stayShortLabel(nights: number | undefined, rooms: number | undefined): string {
  const parts: string[] = [];
  if (nights !== undefined && nights >= 1) parts.push(`${nights} noche${nights === 1 ? '' : 's'}`);
  if (rooms !== undefined && rooms > 1) parts.push(`${rooms} habitaciones`);
  return parts.join(' · ');
}

/**
 * Los cargos en el hotel en una línea, como los muestran las OTAs («Tasa turística: $ 45.000»):
 * el nombre que da el proveedor y el importe, sin sumarlos (pueden venir en monedas distintas o
 * por habitación). Un mismo cargo en varias habitaciones se dice una vez, con «por habitación».
 */
export function atHotelChipText(
  charges: readonly {
    readonly amount: string;
    readonly description: string;
    readonly room?: number;
  }[],
): string {
  const seen = new Map<string, { text: string; rooms: number }>();
  for (const c of charges) {
    const key = `${c.description}|${c.amount}`;
    const prev = seen.get(key);
    if (prev === undefined)
      seen.set(key, { text: `${c.description}: ${c.amount}`, rooms: c.room === undefined ? 0 : 1 });
    else prev.rooms += 1;
  }
  return [...seen.values()]
    .map((v) => (v.rooms > 1 ? `${v.text} por habitación` : v.text))
    .join(' · ');
}

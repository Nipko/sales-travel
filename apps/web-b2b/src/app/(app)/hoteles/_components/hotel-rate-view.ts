import type { HotelOffer, HotelRoomOccupancy, HotelRoompack, Money } from '../actions';
import { cancellationView, formatFee, rateBoardLabel, type CancellationView } from './hotel-format';
import { rateProviderLabel } from './hotel-provider-view';
import { normalizeRoomName } from './room-type-groups';

/*
 * Qué muestra la tarjeta de un hotel y cada una de sus tarifas, sin React: precio de VENTA,
 * cargos a pagar en el hotel, política según su origen y, con la divulgación encendida, el
 * proveedor de cada tarifa (RF-40).
 */

/**
 * Precio de VENTA de una tarifa: el waterfall de la red con el piso del proveedor, o el neto si
 * el tenant no tiene reglas ni hay piso (el API no manda `pricing` en ese caso). Antes la tarjeta
 * pintaba siempre el neto: una sub-agencia veía el precio de compra del proveedor (G3).
 */
export function saleTotal(pack: Pick<HotelRoompack, 'price' | 'pricing'>): Money {
  return {
    amountMinor: pack.pricing?.finalMinor ?? pack.price.total.amountMinor,
    currency: pack.price.total.currency,
  };
}

/**
 * Costo y margen propio del tenant, sólo cuando hay margen propio: es lo que la fila de vuelos
 * muestra como "neto + markup". El costo es el de ESTE tenant (neto más lo que suma su red por
 * encima), nunca el neto del proveedor, que le diría a una agencia cuánto gana el consolidador.
 */
export function ownMarginOf(
  pack: Pick<HotelRoompack, 'price' | 'pricing'>,
): { cost: Money; margin: Money } | undefined {
  const pricing = pack.pricing;
  if (pricing === undefined || pricing.ownMarkupMinor <= 0) return undefined;
  const currency = pack.price.total.currency;
  return {
    cost: { amountMinor: pricing.costMinor, currency },
    margin: { amountMinor: pricing.ownMarkupMinor, currency },
  };
}

/** Un impuesto del alojamiento, en la moneda del total. */
export interface HotelTaxLine {
  readonly label: string;
  readonly amount: Money;
}

/** El precio de venta de una tarifa de hotel, desglosado como en los sitios de venta. */
export interface HotelPriceDetail {
  readonly total: Money;
  /** Alojamiento: el total de venta menos los impuestos. El markup de la red va aquí. */
  readonly lodging: Money;
  /** Ausente = el proveedor no los informa; el total ya los incluye igual. */
  readonly taxes?: Money;
  /** Cada impuesto por código, sólo si suman exacto `taxes`. */
  readonly taxLines: readonly HotelTaxLine[];
  readonly nights?: number;
  /** Venta por noche, promedio, cuando se conocen las noches. */
  readonly perNight?: Money;
}

const HOTEL_TAX_NAMES: Readonly<Record<string, string>> = {
  VAT: 'IVA',
  IVA: 'IVA',
  CITY_TAX: 'Impuesto municipal',
  TOURIST_TAX: 'Impuesto turístico',
  SERVICE_CHARGE: 'Cargo por servicio',
  FEE: 'Cargo',
};

/** `CITY_TAX` → «Impuesto municipal (CITY_TAX)»; un código desconocido, legible y con su código. */
export function hotelTaxLabel(code: string): string {
  const upper = code.trim().toUpperCase();
  const known = HOTEL_TAX_NAMES[upper];
  if (known) return `${known} (${upper})`;
  const words = upper.replace(/_/g, ' ').toLowerCase();
  return `${words.charAt(0).toUpperCase()}${words.slice(1)} (${upper})`;
}

/**
 * Tarifa de alojamiento, impuestos y total de VENTA de una tarifa.
 *
 * Los impuestos van TAL CUAL los informa el proveedor y el markup queda en el alojamiento, la
 * misma regla que vuelos: lo que se ve suma el total y no deja inferir el margen restando. Con
 * TBO llega sólo el total de impuestos; con Despegar, cada uno por código. Un desglose que no suma
 * el total, o en otra moneda, no se muestra: sólo queda el total de impuestos.
 */
export function hotelPriceDetail(pack: Pick<HotelRoompack, 'price' | 'pricing'>): HotelPriceDetail {
  const total = saleTotal(pack);
  const currency = total.currency;
  const lines = (pack.price.taxesDetail ?? []).filter((t) => t.amount.currency === currency);
  const linesSum = lines.reduce((sum, t) => sum + t.amount.amountMinor, 0);
  const declared =
    pack.price.taxes?.currency === currency ? pack.price.taxes.amountMinor : undefined;
  const taxesMinor =
    declared ??
    (lines.length > 0 && lines.length === (pack.price.taxesDetail ?? []).length
      ? linesSum
      : undefined);
  const usable = taxesMinor !== undefined && taxesMinor >= 0 && taxesMinor <= total.amountMinor;
  const nights = pack.price.nightly?.[0]?.length;
  return {
    total,
    lodging: { amountMinor: total.amountMinor - (usable ? taxesMinor : 0), currency },
    ...(usable ? { taxes: { amountMinor: taxesMinor, currency } } : {}),
    taxLines:
      usable && lines.length > 0 && linesSum === taxesMinor
        ? lines.map((t) => ({ label: hotelTaxLabel(t.code), amount: t.amount }))
        : [],
    ...(nights !== undefined && nights > 0
      ? {
          nights,
          perNight: { amountMinor: Math.round(total.amountMinor / nights), currency },
        }
      : {}),
  };
}

/** Un cargo que se paga en el hotel, ya formateado en SU moneda. */
export interface AtHotelCharge {
  readonly amount: string;
  readonly description: string;
  /** Habitación, base 1; ausente si es de toda la reserva. */
  readonly room?: number;
}

/**
 * Lo que el huésped paga en el hotel, aparte del total (RF-10, U-07): el cargo único de un
 * proveedor que lo informa así y los cargos por habitación, cada uno en su moneda. Nunca se suman
 * entre sí ni al total: pueden venir en otra moneda, y sumarlos es cobrar en la reserva lo que se
 * paga en el hotel.
 */
export function atHotelCharges(
  pack: Pick<HotelRoompack, 'price' | 'atPropertyCharges'>,
): AtHotelCharge[] {
  const charges: AtHotelCharge[] = [];
  const itemized = pack.atPropertyCharges ?? [];
  // El total en destino es la suma de los cargos desglosados: con desglose, mostrarlo también
  // listaba el mismo cobro dos veces.
  if (pack.price.chargeAtDestination && itemized.length === 0) {
    charges.push({
      amount: formatFee({ amount: pack.price.chargeAtDestination }),
      description: 'Cargo en destino',
    });
  }
  for (const fee of itemized) {
    charges.push({
      amount: formatFee(fee),
      description: fee.description,
      ...(fee.roomIndex === undefined ? {} : { room: fee.roomIndex }),
    });
  }
  return charges;
}

/**
 * Una habitación del pack de una tarifa, con lo que hace falta para agruparla por tipo
 * (room-type-groups): su id de tipo, su nombre normalizado, las camas y la ocupación.
 */
export interface HotelRateRoomSlot {
  /** Su lugar en el pack, base 0. */
  readonly index: number;
  /** El nombre del proveedor, recortado; puede estar vacío. */
  readonly name: string;
  readonly nameKey: string;
  readonly roomTypeId?: string;
  /** La primera opción de camas que informa el proveedor. */
  readonly beds?: string;
  readonly occupancy?: HotelRoomOccupancy;
}

/** Una fila de la lista de tarifas de una tarjeta. */
export interface HotelRateRow {
  /** Única dentro de la tarjeta: el id de una tarifa sólo es único dentro de SU proveedor. */
  readonly key: string;
  readonly pack: HotelRoompack;
  /** Nombre legible del proveedor, o nada: con la divulgación apagada no se pinta. */
  readonly providerLabel?: string;
  readonly board: string;
  readonly rooms: string;
  /** Las habitaciones del pack, en su orden: un pack se reserva entero, con un solo código. */
  readonly roomSlots: readonly HotelRateRoomSlot[];
  readonly cancellation: CancellationView;
  readonly sale: Money;
  readonly ownMargin?: { cost: Money; margin: Money };
  readonly atHotel: AtHotelCharge[];
  /** Suplementos ya incluidos en el precio, informativos. */
  readonly included: string[];
  readonly promotions: string[];
  readonly inclusion?: string;
  readonly transfers: boolean;
  readonly extraGuest?: Money;
  /** Lo que el proveedor dijo del IVA; ausente si no lo informó. */
  readonly vatNote?: string;
  readonly commission?: { amount: Money; percentage: number };
  readonly expiresAt?: string;
}

function roomsText(pack: HotelRoompack): string {
  return (
    pack.rooms
      .map((r) => r.name.trim())
      .filter(Boolean)
      .join(' + ') || 'Habitación'
  );
}

function roomSlotsOf(pack: HotelRoompack): HotelRateRoomSlot[] {
  return pack.rooms.map((room, index) => {
    const name = room.name.trim();
    const roomTypeId = room.roomTypeId?.trim();
    const beds = room.bedOptions.map((b) => b.trim()).find(Boolean);
    return {
      index,
      name,
      nameKey: normalizeRoomName(name),
      ...(roomTypeId ? { roomTypeId } : {}),
      ...(beds === undefined ? {} : { beds }),
      ...(room.occupancy === undefined ? {} : { occupancy: room.occupancy }),
    };
  });
}

function uniq(values: readonly string[]): string[] {
  return [...new Set(values.map((v) => v.trim()).filter(Boolean))];
}

function rowOf(pack: HotelRoompack, showProvider: boolean): HotelRateRow {
  const providerLabel = rateProviderLabel(pack, showProvider);
  const ownMargin = ownMarginOf(pack);
  return {
    key: `${pack.provider?.name ?? ''}:${pack.id}`,
    pack,
    ...(providerLabel === undefined ? {} : { providerLabel }),
    board: rateBoardLabel(pack),
    rooms: roomsText(pack),
    roomSlots: roomSlotsOf(pack),
    cancellation: cancellationView(pack.cancellation),
    sale: saleTotal(pack),
    ...(ownMargin === undefined ? {} : { ownMargin }),
    atHotel: atHotelCharges(pack),
    included: uniq(
      (pack.includedSupplements ?? []).map((f) => `${f.description} (${formatFee(f)})`),
    ),
    promotions: uniq(pack.rooms.flatMap((r) => r.promotions ?? [])),
    ...(pack.inclusionText?.trim() ? { inclusion: pack.inclusionText.trim() } : {}),
    transfers: pack.includesTransfers === true,
    ...(pack.price.vatIncluded === undefined
      ? {}
      : { vatNote: pack.price.vatIncluded ? 'IVA incluido' : 'El precio no incluye el IVA' }),
    ...(pack.price.extraGuestCharges ? { extraGuest: pack.price.extraGuestCharges } : {}),
    ...(pack.price.agencyCommission ? { commission: pack.price.agencyCommission } : {}),
    ...(pack.expiresAt ? { expiresAt: pack.expiresAt } : {}),
  };
}

/**
 * Las tarifas de una tarjeta, de la más barata a la más cara por precio de VENTA; ante un empate,
 * en el orden en que llegaron. Una tarjeta puede reunir tarifas de varios proveedores (RF-34):
 * cada fila lleva la pastilla de SU proveedor, nunca la del hotel (RF-40 CA 4 y 5).
 */
export function hotelRateRows(
  offer: Pick<HotelOffer, 'roompacks'>,
  showProvider: boolean,
): HotelRateRow[] {
  return offer.roompacks
    .map((pack, index) => ({ row: rowOf(pack, showProvider), index }))
    .sort((a, b) => a.row.sale.amountMinor - b.row.sale.amountMinor || a.index - b.index)
    .map(({ row }) => row);
}

/** La cabecera de una tarjeta: el "desde" es una fila, con SU pastilla. */
export interface HotelCardView {
  readonly rows: HotelRateRow[];
  readonly from?: HotelRateRow;
  /** El "desde" ya venció: vencieron todas las tarifas del hotel. */
  readonly fromExpired: boolean;
  readonly anyRefundable: boolean;
}

/**
 * El "desde" es la tarifa más barata que todavía se puede reservar: una vencida no es un precio
 * que se le pueda dar al cliente. Si vencieron todas, la más barata, marcada como vencida.
 */
export function hotelCardView(
  offer: Pick<HotelOffer, 'roompacks'>,
  showProvider: boolean,
  isExpired: (row: HotelRateRow) => boolean = () => false,
): HotelCardView {
  const rows = hotelRateRows(offer, showProvider);
  const from = rows.find((r) => !isExpired(r)) ?? rows[0];
  return {
    rows,
    ...(from === undefined ? {} : { from }),
    fromExpired: from !== undefined && isExpired(from),
    anyRefundable: rows.some((r) => r.cancellation.refundable),
  };
}

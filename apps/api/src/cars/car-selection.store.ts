import { Inject, Injectable, Optional } from '@nestjs/common';
import type { CarSelection, CarSelectionQuery } from '@sales-travel/agent-cars';
import { MoneySchema, type Money } from '@sales-travel/canonical';
import type { CachePort } from '@sales-travel/core';
import { z } from '@sales-travel/validation';
import { MemoryCacheAdapter } from '../search/memory-cache.adapter.js';

/** Token de la caché donde viven las selecciones; el módulo le da su propia instancia. */
export const CARS_SELECTION_CACHE = 'CARS_SELECTION_CACHE';

/** La sesión (`uniqid`) de AgentCars dura 15 minutos: la selección guardada, lo mismo. */
const TTL_SECONDS = 15 * 60;

const KEY_PREFIX = 'cars:selection';

const code = z.string().trim().min(1).max(64);

const StoredSelectionSchema = z
  .object({
    companyCode: z.string().min(1).max(16),
    sippCode: z.string().min(1).max(16),
    base: MoneySchema,
    tax: MoneySchema,
    // Un total en cero no es una tarifa: reservar con él mandaba 0 a AgentCars y a la cartera.
    rateAmount: MoneySchema.refine((m) => m.amountMinor > 0, 'el total tiene que ser positivo'),
    paymentType: z.enum(['ppd', 'pod']),
    rateCode: code.optional(),
    pickUpLocation: code,
    dropOffLocation: code,
    pickUpDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    dropOffDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    pickUpHour: z.string().regex(/^\d{4}$/),
    dropOffHour: z.string().regex(/^\d{4}$/),
  })
  .strict();

/**
 * Lo que AgentCars cotizó para una sesión: el neto que la reserva tiene que mandar, y con qué datos
 * se cotizó (lugares, fechas, horas, modo de pago y tarifa), que la reserva tiene que repetir.
 */
export type StoredCarSelection = z.infer<typeof StoredSelectionSchema>;

/** Los datos de la búsqueda con los que se pidió la selección. */
export type SelectionTrip = Pick<
  CarSelectionQuery,
  'pickUpLocation' | 'dropOffLocation' | 'pickUpDate' | 'dropOffDate' | 'pickUpHour' | 'dropOffHour'
>;

/**
 * El precio de la selección de un auto, guardado en el servidor por `(tenantId, uniqid)` (AUT-05,
 * doc 21 §5.2).
 *
 * Antes el neto (`realBase`, `realTax`, `total`) llegaba en el cuerpo del Book y se le mandaba a
 * AgentCars tal cual; sobre ese número se calculaba además el precio de venta y la orden. Ahora el
 * Book sólo acepta el neto que AgentCars dio en la selección que pidió esta misma API: como en
 * vuelos y hoteles, el precio no sale del navegador. Lo mismo el modo de pago, la tarifa y el
 * viaje: un cuerpo con otras fechas u otro modo de pago reservaba algo distinto de lo cotizado.
 *
 * Vive en memoria, como el PreBook de hoteles: un despliegue la pierde y la reserva pide volver a
 * elegir el auto, igual que cuando la sesión de AgentCars vence.
 */
@Injectable()
export class CarSelectionStore {
  constructor(
    @Optional()
    @Inject(CARS_SELECTION_CACHE)
    private readonly cache: CachePort = new MemoryCacheAdapter(),
  ) {}

  private key(tenantId: string, uniqid: string): string {
    return `${KEY_PREFIX}:${tenantId}:${uniqid}`;
  }

  async remember(tenantId: string, selection: CarSelection, trip: SelectionTrip): Promise<void> {
    if (!selection.uniqid) return;
    const stored = StoredSelectionSchema.parse({
      companyCode: selection.companyCode,
      sippCode: selection.sippCode,
      base: selection.base,
      tax: selection.tax,
      rateAmount: selection.rateAmount,
      paymentType: selection.paymentOption,
      rateCode: selection.rateCode || undefined,
      pickUpLocation: trip.pickUpLocation,
      dropOffLocation: trip.dropOffLocation,
      pickUpDate: trip.pickUpDate,
      dropOffDate: trip.dropOffDate,
      pickUpHour: trip.pickUpHour,
      dropOffHour: trip.dropOffHour,
    } satisfies Record<keyof StoredCarSelection, unknown>);
    await this.cache.set(this.key(tenantId, selection.uniqid), stored, TTL_SECONDS);
  }

  async recall(tenantId: string, uniqid: string): Promise<StoredCarSelection | null> {
    const raw = await this.cache.get<unknown>(this.key(tenantId, uniqid));
    const parsed = StoredSelectionSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  /** Una sesión reservada no se vuelve a reservar con el mismo precio guardado. */
  async forget(tenantId: string, uniqid: string): Promise<void> {
    await this.cache.delete(this.key(tenantId, uniqid));
  }
}

export function sameMoney(a: Money, b: Money): boolean {
  return a.amountMinor === b.amountMinor && a.currency === b.currency;
}

/**
 * Qué difiere entre lo cotizado y lo que pide la reserva, fuera del auto y del precio (que se
 * comparan aparte). Vacío si coincide todo.
 */
export function tripMismatches(
  quoted: StoredCarSelection,
  sent: SelectionTrip & { paymentType: string; rateType: string },
): string[] {
  const norm = (v: string) => v.trim().toUpperCase();
  const fields = [
    'pickUpLocation',
    'dropOffLocation',
    'pickUpDate',
    'dropOffDate',
    'pickUpHour',
    'dropOffHour',
    'paymentType',
  ] as const;
  const out: string[] = fields.filter((f) => norm(quoted[f]) !== norm(sent[f]));
  if (quoted.rateCode !== undefined && norm(quoted.rateCode) !== norm(sent.rateType)) {
    out.push('rateType');
  }
  return out;
}

import type { OrderView } from '@sales-travel/domain';
import { CANCELLED_STATUSES } from './order-create.saga.js';

/**
 * Las decisiones de la conciliación automática de reservas de vuelo vencidas o atascadas
 * (CAMP-08), sin I/O. El barrido de post-venta las consulta; quien lee al proveedor y escribe es
 * `FlightOrderLifecycleService`.
 *
 * Dos poblaciones:
 *
 * 1. **Confirmadas sin emitir** cuyo plazo de emisión venció o cuya primera salida ya pasó. La
 *    aerolínea cancela por su lado una reserva sin tiquete al vencer el plazo, y nada lo reflejaba:
 *    seguían «Confirmada» para siempre. Se releen al proveedor (la misma lectura que «Consultar
 *    estado») y sólo un estado de cancelación explícito del proveedor las mueve, a `cancelled`. Que
 *    no conteste, que diga que no existe o que la siga viendo viva NO cambia nada: no se inventa
 *    estado. La lista de Reservas distingue aparte la que ya salió sin emitir («Vencida»).
 *
 * 2. **Pendientes en creación** hace más de {@link PENDING_READ_AFTER_MS}. Con localizador se releen
 *    igual, y sólo una cancelación explícita las mueve. Sin localizador no hay nada que leer: pasado
 *    {@link PENDING_ABANDON_AFTER_MS} (o la salida), se cierran como `failed` —el estado con que el
 *    dominio cierra una creación que no reservó— sin llamar al proveedor.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * Margen después del plazo o de la salida antes de leer: la aerolínea no cancela en el segundo
 * exacto, y una lectura inmediata la vería viva y gastaría el turno hasta la próxima relectura.
 */
export const LIFECYCLE_GRACE_MS = HOUR_MS;

/**
 * Cada cuánto se vuelve a leer la misma reserva. Una reserva que el proveedor sigue viendo viva, o
 * que no contesta, no se relee en cada corrida de 15 minutos: cuatro lecturas al día por reserva.
 */
export const LIFECYCLE_RECHECK_MS = 6 * HOUR_MS;

/**
 * Hasta cuándo se sigue leyendo, contado desde el plazo vencido o la salida (la más reciente). Pasado
 * eso el GDS ya purgó el PNR o la reserva ya no importa: la orden queda como está y la lista la
 * muestra «Vencida». Acota las lecturas de una reserva a ~120.
 */
export const LIFECYCLE_WINDOW_MS = 30 * DAY_MS;

/** Desde cuándo una orden `pending` cuenta como atascada: el mismo umbral que el aviso de Inicio. */
export const PENDING_READ_AFTER_MS = 30 * MINUTE_MS;

/**
 * Cuándo se cierra una creación sin localizador. Es la creación en duda: la llamada pudo salir y la
 * respuesta no llegó, así que del otro lado PUEDE haber una reserva. Se espera a que, aun si existe,
 * ya no sirva: una reserva sin tiquete la cancela la aerolínea al vencer su plazo de emisión, que en
 * la práctica no pasa de 72 h. Antes, si el primer vuelo ya salió.
 */
export const PENDING_ABANDON_AFTER_MS = 72 * HOUR_MS;

/** Lecturas al proveedor por tenant y corrida: un tenant con muchas no acapara el proveedor. */
export const LIFECYCLE_READ_BATCH = 10;

/** Órdenes pendientes que mira el barrido por tenant y corrida. */
export const LIFECYCLE_PENDING_BATCH = 25;

/** Pausa entre lecturas al proveedor, como el barrido de autos: una a la vez y espaciadas. */
export const LIFECYCLE_CALL_GAP_MS = 500;

/**
 * El `error_message` de la orden que el barrido cerró sin localizador. Cerrado y sin datos del
 * proveedor ni del pasajero, como los marcadores de `order-create-intent.store.ts`.
 */
export const CREATE_ABANDONED_MARKER =
  'La creación no se confirmó con el proveedor y se cerró automáticamente. Si el cliente pagó o tiene un localizador, verifícalo en el proveedor antes de volver a reservar.';

/** Por qué una orden confirmada entra en la conciliación. */
export type LifecycleTrigger = 'departed' | 'deadline-passed';

/** Qué hacer con una orden pendiente en creación. */
export type PendingLifecyclePlan =
  | { readonly kind: 'read' }
  | { readonly kind: 'abandon'; readonly trigger: 'departed' | 'stuck' }
  | { readonly kind: 'wait' };

/**
 * Lo que dijo una lectura, en el vocabulario de la conciliación:
 * - `unavailable`: la lectura falló; no se sabe nada y nada cambia.
 * - `not-found`: el proveedor dice que no existe. Tampoco cambia nada: una lectura degradada o un PNR
 *   ya purgado después de la salida dan lo mismo, y marcar cancelada una reserva viva es peor.
 * - `ticketed-elsewhere`: hay tiquetes emitidos (se emitió por otro canal): la orden queda para una
 *   persona, nunca se cancela.
 * - `cancelled`: el proveedor la da por cancelada. Lo único que mueve la orden.
 * - `alive`: sigue viva del otro lado.
 */
export type LifecycleReadVerdict =
  | 'unavailable'
  | 'not-found'
  | 'ticketed-elsewhere'
  | 'cancelled'
  | 'alive';

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'string') {
    try {
      return asRecord(JSON.parse(value) as unknown);
    } catch {
      return undefined;
    }
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * El instante de la primera salida de la reserva: el más temprano de los segmentos de la oferta
 * guardada (ISO con offset, el modelo canónico). Si la oferta no lo trae, la fecha de ida de la
 * búsqueda, tomada al final de ese día en la zona más atrasada (UTC-12): sin hora ni zona, así nunca
 * se da por salida una reserva que todavía no salió. `undefined` si no hay ninguna de las dos.
 */
export function firstDepartureAt(
  selectedOffer: unknown,
  searchCriteria: unknown,
): number | undefined {
  let earliest: number | undefined;
  for (const itinerary of asArray(asRecord(selectedOffer)?.['itineraries'])) {
    for (const segment of asArray(asRecord(itinerary)?.['segments'])) {
      const raw = asRecord(segment)?.['departureAt'];
      if (typeof raw !== 'string') continue;
      const at = Date.parse(raw);
      if (Number.isNaN(at)) continue;
      if (earliest === undefined || at < earliest) earliest = at;
    }
  }
  if (earliest !== undefined) return earliest;

  const date = asRecord(searchCriteria)?.['departureDate'];
  if (typeof date !== 'string') return undefined;
  const match = ISO_DATE.exec(date);
  if (match === null) return undefined;
  const startUtc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(startUtc)) return undefined;
  return startUtc + DAY_MS + 12 * HOUR_MS;
}

/**
 * ¿Una orden confirmada sin emitir entra en la conciliación, y por qué? `null` si ni el plazo ni la
 * salida pasaron (con su margen), o si lo que pasó quedó fuera de la ventana de lectura. La salida
 * manda sobre el plazo: es lo que el vendedor ve en la lista.
 */
export function confirmedLifecycleTrigger(
  order: { readonly deadlineAt: number | undefined; readonly departureAt: number | undefined },
  now: number,
): LifecycleTrigger | null {
  const passedAt = (at: number | undefined): number | undefined =>
    at !== undefined && at + LIFECYCLE_GRACE_MS <= now ? at : undefined;
  const departed = passedAt(order.departureAt);
  const deadline = passedAt(order.deadlineAt);
  if (departed === undefined && deadline === undefined) return null;
  const latest = Math.max(departed ?? -Infinity, deadline ?? -Infinity);
  if (latest + LIFECYCLE_WINDOW_MS < now) return null;
  return departed !== undefined ? 'departed' : 'deadline-passed';
}

/**
 * Qué hacer con una orden `pending` de vuelo, que ya se sabe libre de operaciones (ni una cancelación
 * ni nada en curso: eso lo filtra la consulta).
 */
export function pendingLifecyclePlan(
  order: {
    readonly createdAt: number;
    readonly locator: string | null;
    readonly departureAt: number | undefined;
  },
  now: number,
): PendingLifecyclePlan {
  const age = now - order.createdAt;
  if (!(age >= PENDING_READ_AFTER_MS)) return { kind: 'wait' };
  if (order.locator !== null && order.locator.trim().length > 0) {
    return age <= LIFECYCLE_WINDOW_MS ? { kind: 'read' } : { kind: 'wait' };
  }
  if (order.departureAt !== undefined && order.departureAt + LIFECYCLE_GRACE_MS <= now) {
    return { kind: 'abandon', trigger: 'departed' };
  }
  return age >= PENDING_ABANDON_AFTER_MS ? { kind: 'abandon', trigger: 'stuck' } : { kind: 'wait' };
}

/**
 * La lectura, en el vocabulario de {@link LifecycleReadVerdict}. `null` es que la lectura no se pudo
 * hacer. Los tiquetes van primero: una reserva con tiquetes emitidos que además figura cancelada
 * (anulada a medias, reembolsada) es para una persona, no para el barrido.
 */
export function lifecycleReadVerdict(view: OrderView | null): LifecycleReadVerdict {
  if (view === null) return 'unavailable';
  if (!view.found) return 'not-found';
  const issued =
    view.documents !== undefined
      ? view.documents.some((doc) => doc.kind === 'TICKET' && doc.status === 'ISSUED')
      : (view.ticketNumbers?.length ?? 0) > 0;
  if (issued) return 'ticketed-elsewhere';
  const status = view.status?.trim().toUpperCase();
  if (status !== undefined && CANCELLED_STATUSES.includes(status)) return 'cancelled';
  return 'alive';
}

/**
 * El estado del proveedor para el `domain_event`: sólo si es uno de los de cancelación que se
 * reconocen (vocabulario cerrado), nunca un texto libre del proveedor.
 */
export function cancelledProviderStatus(view: OrderView | null): string | undefined {
  const status = view?.status?.trim().toUpperCase();
  return status !== undefined && CANCELLED_STATUSES.includes(status) ? status : undefined;
}

/** `YYYY-MM-DD` (UTC) de un instante: para comparar con la fecha de ida guardada en la búsqueda. */
export function utcDateOf(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

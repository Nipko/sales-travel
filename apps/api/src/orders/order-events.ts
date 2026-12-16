import type { OrderCreateResult, ProviderIssue } from '@sales-travel/domain';

/**
 * Vocabulario de `domain_events` para las operaciones con dinero de una orden (RNF-08).
 *
 * Los nombres son constantes y no literales sueltos por un motivo práctico: el panel de red los
 * consulta por `event_type`, y un evento con el nombre mal escrito no falla — desaparece.
 *
 * Todo evento de esta familia lleva `tenant_id` y `actor_user_id` (los pone `AuditService` desde
 * el contexto de request si no se le pasan) y un `payload` con **vocabulario cerrado**: códigos
 * nuestros, códigos del proveedor de enums declarados, y conteos. Nunca texto libre del
 * proveedor, nunca PII, nunca datos de tarjeta. `domain_events` es append-only: lo que entra ahí
 * no se puede quitar después.
 */
export const ORDER_EVENTS = {
  /** Se va a llamar al proveedor. Se emite ANTES para que un timeout deje rastro igualmente. */
  createRequested: 'OrderCreateRequested',
  /** El proveedor contestó. Lleva la `errorHandlingPolicy` con la que se pidió. */
  created: 'OrderCreated',
  /** El proveedor LANZÓ: puede haber reserva del otro lado y no lo sabemos. */
  createFailed: 'OrderCreateFailed',
  /** La lectura de cierre obligatoria. */
  verified: 'OrderCreationVerified',
  /** Hay que deshacer parte de lo creado; se encoló la compensación selectiva. */
  compensationScheduled: 'OrderCompensationScheduled',
  /** Necesita una persona. Es la rama que impide que un desenlace desconocido pase por bueno. */
  escalated: 'OrderEscalated',
  /**
   * El proveedor confirmó la reserva a otro precio que el cotizado (LATAM 70K). La orden guarda el
   * total nuevo. `{ provider, currency, fromMinor, toMinor }`.
   */
  repricedAtCreate: 'OrderRepricedAtCreate',
  /**
   * La reserva quedó confirmada con todos sus vuelos, pero la aerolínea no confirmó uno o más de los
   * asientos elegidos (SAB-16). `{ provider, seats }`: cuántos, nunca cuáles ni de quién.
   */
  seatsNotConfirmed: 'OrderSeatsNotConfirmed',
  /** Cancelación ejecutada contra el proveedor (exitosa o rechazada). */
  cancelled: 'OrderCancellationAttempted',

  // Emisión de tiquetes (SAB-08). El pedido sale del request a la cola de post-venta: el primer
  // evento dice que se pidió, y el último en qué quedó. Conteos y vocabulario cerrado: nunca los
  // números de tiquete, que el panel de red muestra a cualquier admin del subárbol.

  /** Un vendedor pidió emitir: hay una operación `issue` pendiente y un job en la cola. */
  issueRequested: 'OrderTicketIssueRequested',
  /** La reserva quedó emitida: la orden pasó a `ticketed`, con sus documentos guardados. */
  ticketed: 'OrderTicketed',
  /**
   * La emisión no terminó en `ticketed`: rechazada sin emitir (se puede volver a pedir), o en duda
   * (parcial, sin confirmar o para revisar), que se concilia releyendo la reserva y nunca reemitiendo.
   */
  issueFailed: 'OrderTicketIssueFailed',
  /**
   * Los tiquetes de la reserva quedaron anulados (VOID) y la reserva, cancelada (SAB-09). Va además
   * del `OrderCancellationAttempted` de la misma operación, que lleva `ticketOperation: 'VOID'`.
   * Conteos, nunca los números.
   */
  ticketsVoided: 'OrderTicketsVoided',
  /**
   * El plazo de emisión de una reserva confirmada y sin tiquete vence pronto, y el barrido cerró el
   * aviso al vendedor (SAB-14). `threshold` es `24h` o `2h`; uno por orden, umbral e instante del
   * plazo: sale cuando el aviso tomado (`deadline_alerted_*`, 0084) se cierra, no en cada intento.
   * `outcome`: `mailed`, `no-recipient` (el vendedor ya no está activo) o `mail-failed` (se agotaron
   * los intentos, 0085), con `attempts`. Lleva el instante, la zona del plazo, si es de prueba y si
   * retiene cartera; nunca a quién se escribió.
   */
  ticketingDeadlineApproaching: 'OrderTicketingDeadlineApproaching',
  /**
   * El barrido de post-venta concilió el estado de una reserva de vuelo vencida o atascada
   * (CAMP-08). `{ provider, source: 'lifecycle-sweep', previous, current, reason, trigger,
   * testContent }` y, si la movió una lectura, `providerStatus` (sólo uno de los estados de
   * cancelación reconocidos). `reason`: `provider-cancelled` (la lectura la dio por cancelada) o
   * `create-unresolved` (creación sin localizador cerrada sin llamar al proveedor, con
   * `reconciliationRequired`). `trigger`: `departed`, `deadline-passed` o `stuck`. Nunca el
   * localizador ni datos del pasajero.
   */
  lifecycleReconciled: 'OrderLifecycleReconciled',

  // Maletas y servicios adicionales antes de emitir (SAB-20). Conteos, montos en unidades menores de
  // la moneda de la orden y vocabulario cerrado: nunca ids del proveedor ni datos del pasajero.

  /**
   * Un vendedor pidió agregar (`kind: 'add'`) o quitar (`'remove'`) servicios: la operación quedó
   * pendiente y el total (y la retención, `hold`) ya reflejan lo pedido si es un alta. Se emite
   * ANTES de llamar al proveedor, para que un pedido sin respuesta deje rastro.
   */
  servicesRequested: 'OrderServicesRequested',
  /** Quedaron servicios en la reserva: `{ count, totalMinor, failed }`. Se emiten con el tiquete. */
  servicesAdded: 'OrderServicesAdded',
  /** Se quitaron servicios de la reserva y se liberó su parte de la retención. */
  servicesRemoved: 'OrderServicesRemoved',
  /**
   * El cambio no terminó como se pidió: rechazado sin cambiar nada (`retryable`), o en duda
   * (`reconciliationRequired`), que se concilia con la aerolínea y nunca se repite a ciegas.
   */
  servicesChangeFailed: 'OrderServicesChangeFailed',

  // Datos de los pasajeros de una reserva hecha: documento, viajero frecuente y servicios especiales
  // (SAB-25). Sólo NOMBRES de campo (`identityDocuments`, `loyalty`, `specialServices`) y conteos:
  // nunca el número de un documento ni cuál servicio especial (son datos de salud y religión).

  /**
   * Un vendedor pidió corregir datos de pasajeros: la operación `modify` quedó pendiente. Se emite
   * ANTES de llamar al proveedor. `{ operationId, fields, travelers, testContent }`.
   */
  travelersModifyRequested: 'OrderTravelersModifyRequested',
  /**
   * La reserva muestra todo lo pedido. `{ operationId, fields, travelers, unchanged, attempts,
   * testContent }`; `unchanged`: ya lo tenía y no se mandó nada.
   */
  travelersModified: 'OrderTravelersModified',
  /**
   * No quedó como se pidió: rechazado (`FAILED`, `retryable`), sin salir (`NOT_SENT`) o en duda
   * (`UNVERIFIED`, `reconciliationRequired`, con los campos que sí quedaron y los que no).
   */
  travelersModifyFailed: 'OrderTravelersModifyFailed',

  // Post-venta de una reserva leída al proveedor (docs/tbo/04 §6.5). Los emite quien observa: la
  // consulta manual, la verificación, el seguimiento del HCN o la conciliación, con su `source`.

  /**
   * Una lectura vio un estado del proveedor distinto del guardado. `previous` y `current` son el
   * código del enum del proveedor o `'unknown'`, nunca un valor que no se reconoce: ese se queda en
   * la fila de seguimiento para que lo revise una persona.
   */
  providerStatusChanged: 'OrderProviderStatusChanged',
  /**
   * Una lectura de una reserva de vuelo vio documentos (tiquetes o EMD) nuevos o con otro estado
   * (0082). El `payload` lleva conteos (`added`, `statusChanged`) y la fuente de la lectura, nunca
   * los números: el panel de red lo muestra a cualquier admin del subárbol.
   */
  flightDocumentsChanged: 'OrderFlightDocumentsChanged',
  /** El número de confirmación del HOTEL apareció o cambió. Es un localizador, como el PNR. */
  hotelConfirmationNumberReceived: 'HotelConfirmationNumberReceived',
  /** Se agotaron el SLA y los reintentos sin HCN: hay tarea de operaciones (RF-27). */
  hotelConfirmationNumberMissing: 'HotelConfirmationNumberMissing',
  /**
   * El proveedor tiene la reserva en otro estado que la orden (`kind` R1 a R8 de 04 §9.4). Va al
   * tenant de la orden: es SU reserva la que diverge.
   */
  reconciliationDiscrepancy: 'OrderReconciliationDiscrepancy',
  /**
   * Una reserva de la cuenta que no es de ninguna orden (R2). Va al tenant DUEÑO de la cuenta, con
   * `aggregateType: 'provider_account'`: una agencia de la red no ve reservas que no son suyas.
   */
  providerBookingUnmatched: 'ProviderBookingUnmatched',
} as const;

export type OrderEventType = (typeof ORDER_EVENTS)[keyof typeof ORDER_EVENTS];

/**
 * Motivos de `OrderEscalated` que suma la post-venta (04 §6.5), además de los de la saga de
 * creación (`EscalationReason`) y de la verificación de un Book incierto. Vocabulario cerrado: el
 * panel filtra por él.
 */
export const POST_SALE_ESCALATION_REASONS = [
  /** La verificación agotó su calendario sin encontrar la reserva; la cierra la conciliación. */
  'create-not-found',
  /** La cancelación sigue en un estado intermedio después del último intento de lectura. */
  'cancellation-stuck',
  /** El proveedor devolvió un estado que no está en su propio vocabulario. */
  'provider-status-unknown',
] as const;
export type PostSaleEscalationReason = (typeof POST_SALE_ESCALATION_REASONS)[number];

/** Motivos de `OrderEscalated` de la emisión de tiquetes. Vocabulario cerrado: el panel filtra. */
export const TICKET_ISSUE_ESCALATION_REASONS = [
  /** Una emisión en duda y las relecturas se agotaron sin ver todos los tiquetes emitidos. */
  'issue-unverified',
  /** El proveedor declaró una emisión parcial o ambigua: una persona tiene que mirar la reserva. */
  'issue-needs-human',
  /** Se emitió y la orden ya no estaba confirmada al cerrarla (otra operación la cambió). */
  'issue-order-state-conflict',
] as const;
export type TicketIssueEscalationReason = (typeof TICKET_ISSUE_ESCALATION_REASONS)[number];

/**
 * Motivos de `OrderEscalated` de la anulación de tiquetes, además de `cancellation-unverified` (el
 * proveedor no dijo qué pasó). Vocabulario cerrado: el panel filtra por él.
 */
export const TICKET_VOID_ESCALATION_REASONS = [
  /** El proveedor anuló unos tiquetes y otros no: la reserva quedó a medias. */
  'void-partial',
  /** La anulación fue rechazada y no se pudo releer la reserva para ver si algo quedó anulado. */
  'void-unverified',
] as const;
export type TicketVoidEscalationReason = (typeof TICKET_VOID_ESCALATION_REASONS)[number];

/** Motivos de `OrderEscalated` de los servicios adicionales (SAB-20). Vocabulario cerrado. */
export const SERVICES_ESCALATION_REASONS = [
  /** El proveedor no confirmó si agregó o quitó lo pedido. */
  'services-unverified',
  /** El cambio quedó pendiente más de lo razonable (el proceso murió con la llamada en vuelo). */
  'services-stale',
  /** El proveedor contestó y no se pudo guardar el desenlace. */
  'services-settle-failed',
] as const;
export type ServicesEscalationReason = (typeof SERVICES_ESCALATION_REASONS)[number];

/** Motivos de `OrderEscalated` de los datos de los pasajeros (SAB-25). Vocabulario cerrado. */
export const TRAVELERS_ESCALATION_REASONS = [
  /** El proveedor no confirmó el cambio, o confirmó sólo una parte: alguien mira la reserva. */
  'travelers-unverified',
  /** El cambio quedó pendiente más de lo razonable (el proceso murió con la llamada en vuelo). */
  'travelers-stale',
  /** El proveedor contestó y no se pudo guardar el desenlace. */
  'travelers-settle-failed',
] as const;
export type TravelersEscalationReason = (typeof TRAVELERS_ESCALATION_REASONS)[number];

/** Clasificación de una divergencia con el proveedor (04 §9.4). */
export const RECONCILIATION_DISCREPANCY_KINDS = [
  'R1',
  'R2',
  'R3',
  'R4',
  'R5',
  'R6',
  'R7',
  'R8',
] as const;
export type ReconciliationDiscrepancyKind = (typeof RECONCILIATION_DISCREPANCY_KINDS)[number];

export const DISCREPANCY_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type DiscrepancySeverity = (typeof DISCREPANCY_SEVERITIES)[number];

/**
 * Un estado del proveedor como puede quedar en un `domain_event` o salir por la API: un código de
 * letras y dígitos (el enum del proveedor, `Confirmed`, `CxlRequestSentToHotel`…), o `'unknown'`.
 *
 * `known` lo dice quien leyó: un valor fuera del enum del proveedor sale como `'unknown'` aunque
 * tenga forma de código. La forma se comprueba igual, porque un valor guardado antes puede venir de
 * cualquier lado, y lo que no la cumple podría ser texto libre del proveedor.
 */
export function publicProviderStatus(raw: string | null | undefined, known: boolean): string {
  if (!known || raw === null || raw === undefined) return 'unknown';
  return /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(raw) ? raw : 'unknown';
}

/**
 * Incidencias del proveedor en la forma que puede vivir en un `domain_event`.
 *
 * `message` y `fieldValue` NO entran. `fieldValue` es el valor que mandamos devuelto tal cual —el
 * documento del pasajero— y `message` es texto libre del proveedor; los dos acabarían en una
 * tabla append-only que el panel de red muestra a cualquier admin del subárbol.
 */
export function auditableIssues(issues: readonly ProviderIssue[]): Record<string, unknown>[] {
  return issues.map((issue) => ({
    severity: issue.severity,
    category: issue.category,
    type: issue.type,
    ...(issue.fieldPath === undefined ? {} : { fieldPath: issue.fieldPath }),
  }));
}

/**
 * Resumen del desenlace de una creación, sin PII.
 *
 * El PNR sí entra: es el localizador de la reserva, se imprime en el billete y sin él el evento
 * no sirve para investigar nada. No es un dato personal ni un secreto.
 */
export function createdSummary(result: OrderCreateResult): Record<string, unknown> {
  return {
    outcome: result.outcome,
    ...(result.pnr === undefined ? {} : { pnr: result.pnr }),
    ...(result.orderId === undefined ? {} : { orderId: result.orderId }),
    items: result.items.map((item) => ({
      kind: item.kind,
      status: item.status,
      ...(item.providerItemId === undefined ? {} : { providerItemId: item.providerItemId }),
      ...(item.statusCode === undefined ? {} : { statusCode: item.statusCode }),
    })),
    issues: auditableIssues(result.issues),
  };
}

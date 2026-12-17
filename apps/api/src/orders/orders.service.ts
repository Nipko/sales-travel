import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import {
  OrderCreateDeclinedError,
  OrderCreateNotSentError,
  searchLegs,
  type BookingContactInfo,
  type FlightSearchCriteria,
  type HotelCancelRequestOptions,
  type OrderCancelResult,
  type OrderCreateResult,
  type OrderPayResult,
  type PaymentLinkResult,
  type OrderReshopRequest,
  type OrderReshopResult,
  type OrderView,
  type Passenger,
  type PaymentInfo,
  type ProviderIssue,
  type SeatMapPort,
  type SeatSelection,
  type ServiceListResult,
  type TicketCheckResult,
} from '@sales-travel/domain';
import { ageOnDate, type Money, type Offer } from '@sales-travel/canonical';
import { DatabaseService } from '../database/database.service.js';
import {
  PROVIDER_WRITE_OPERATION_TYPES,
  type DB,
  type OrderOperationStatus,
  type OrderOperationType,
  type OrderStatus,
} from '../database/database.types.js';
import { AuditService } from '../audit/audit.service.js';
import type { HotelCancellationEstimate } from '../hotels/hotel-cancellation.js';
import { BookingHoldPolicyService } from '../portfolios/booking-hold-policy.service.js';
import { BookingHoldLedger } from '../portfolios/booking-hold.ledger.js';
import {
  PricingService,
  applyCascade,
  rulesForCurrency,
  toTenantView,
} from '../pricing/pricing.service.js';
import { AgentCarsProviderFactory } from '../providers-agent-cars/agent-cars.factory.js';
import { FlightProviderRegistry } from '../providers/flight-provider.registry.js';
import { stampProviderEnvironment } from '../providers/provider-environment.js';
import {
  SeatSelectionNotAvailableError,
  TicketVoidNotAvailableError,
  supportsAuditedCancel,
  supportsAuditedCreate,
  supportsSeatMap,
  supportsTicketing,
  type FlightProviderAdapter,
  type OrderCancelScope,
  type ResolvedProvider,
  type TicketOperation,
} from '../providers/provider.types.js';
import { PostSaleQueueService } from '../queue/post-sale-queue.service.js';
import { assertSeatRequestShape, bindSeatsToMap } from './seat-selection.js';
import {
  ORDER_STATUS_BY_OUTCOME,
  compensationTargets,
  decideAfterCreateThrew,
  decideAfterVerify,
  fallbackProviderRaw,
  planVerification,
  seatsNotConfirmed,
  verificationSummary,
  type SagaDecision,
} from './order-create.saga.js';
import {
  HotelOrderCancellationService,
  type HotelCancelAttempt,
} from './hotel-order-cancellation.service.js';
import { FlightOrderTrackingStore, flightReadOf } from './flight-order-tracking.store.js';
import { HotelOrderReadsService, type HotelOrderReadResult } from './hotel-order-reads.service.js';
import {
  OrderCreateIntentStore,
  createRequestKey,
  uniqueViolationConstraint,
} from './order-create-intent.store.js';
import { isTestContentOrder } from './order-confirmation-mail.js';
import { ORDER_EVENTS, createdSummary, type TicketVoidEscalationReason } from './order-events.js';
import { issueOperationPolicy } from './ticket-issue.plan.js';
import { FlightServicesService } from './order-services.service.js';
import { servicesOperationPolicy, type PublicServicesCatalog } from './order-services.plan.js';
import { travelersOperationPolicy } from './order-travelers.plan.js';
import {
  TICKET_VOID_MESSAGES,
  VOID_REJECTED_LAST_ERROR,
  VOID_UNVERIFIED_LAST_ERROR,
  persistedTicketOperation,
  settleTicketVoid,
  ticketVoidAvailability,
  ticketVoidRefusal,
  type TicketVoidOutcome,
  type TicketVoidReply,
  type TicketVoidSettlement,
} from './ticket-void.plan.js';
import {
  CANCEL_REJECTED_POLICY,
  CANCEL_SUCCESS_POLICY,
  CANCEL_UNVERIFIED_MESSAGE,
  CANCEL_UNVERIFIED_POLICY,
  classifyCancelThrownFailure,
  persistedCancelRetryPolicy,
  type CancelOperationOutcome,
  type CancelRetryPolicy,
} from './cancel-retry-policy.js';

/**
 * Resumen legible de las incidencias del proveedor para `orders.error_message`.
 *
 * Persiste únicamente campos estructurados. Tanto `fieldValue` como `message` son texto libre del
 * proveedor y pueden incluir datos que enviamos (documento, email o incluso un PAN si algún día se
 * habilitara tarjeta); ninguno puede terminar en una columna durable ni volver al navegador.
 */
const CAMPO_LEGIBLE: ReadonlyArray<readonly [RegExp, string]> = [
  [/documentNumber/i, 'número de documento'],
  [/expiryDate/i, 'vencimiento del documento'],
  [/givenName/i, 'nombre'],
  [/surname/i, 'apellido'],
  [/birthDate/i, 'fecha de nacimiento'],
  [/phone/i, 'teléfono'],
  [/email/i, 'email'],
];

/**
 * El motivo de un rechazo ANTES de salir al proveedor, en palabras del vendedor.
 *
 * El detalle trae rutas de campo (`travelers.0.givenName:invalid_string`), nunca valores: de ahí
 * se sacan el pasajero y el campo. Si no se reconoce ninguno, el problema está en la oferta y no
 * en lo que el vendedor tecleó.
 */
/**
 * Qué decirle al vendedor cuando el proveedor rechazó la reserva sin crearla. Los códigos conocidos
 * llevan su explicación; el resto, el código tal cual para que soporte lo ubique.
 */
const DECLINED_EXPLANATIONS: Readonly<Record<string, string>> = {
  UNABLE_TO_ADD_TRAVELER_PASSENGER_TYPE_NOT_ENABLED:
    'La oficina de Sabre no tiene activado «Store Passenger Type In PNR». Es configuración de la cuenta en Sabre: pídele a Sabre que la active.',
  'TP-PRICE-CHANGED': 'El precio cambió al confirmar.',
  'TP-SCHEDULE-CHANGED': 'El horario cambió al confirmar.',
  'TP-NOT-COMMITTED': 'Travelport no confirmó la reserva.',
};

/** Códigos con los que reintentar la misma cotización vuelve a fallar: hay que cotizar de nuevo. */
const REQUOTE_CODES = new Set(['TP-PRICE-CHANGED', 'TP-SCHEDULE-CHANGED']);

export function declinedMessage(codes: readonly string[]): string {
  const known = codes.map((c) => DECLINED_EXPLANATIONS[c]).filter((m): m is string => Boolean(m));
  const detail =
    known.length > 0 ? known.join(' ') : codes.length > 0 ? `Motivo: ${codes.join(', ')}.` : '';
  const next = codes.some((c) => REQUOTE_CODES.has(c))
    ? 'Vuelve a cotizar para ver el precio y el horario vigentes.'
    : 'La cotización sigue disponible.';
  return `El proveedor rechazó la reserva y no se creó nada. ${detail} ${next}`
    .replace(/\s+/g, ' ')
    .trim();
}

export function notSentMessage(detail: string): string {
  const partes = new Set<string>();
  for (const match of detail.matchAll(/travelers\.(\d+)\.([\w.]+)/g)) {
    const campo = CAMPO_LEGIBLE.find(([re]) => re.test(match[2] ?? ''))?.[1];
    if (campo !== undefined) partes.add(`pasajero ${Number(match[1]) + 1}: ${campo}`);
  }
  if (/contactInfo\.phones/.test(detail)) partes.add('teléfono de contacto');
  if (/contactInfo\.emails/.test(detail)) partes.add('email de contacto');
  if (partes.size === 0 && /selecci[oó]n de asientos/i.test(detail)) {
    return 'La reserva no se envió a la aerolínea: con este proveedor todavía no se pueden elegir asientos al reservar. Quita la selección de asientos y vuelve a intentar.';
  }
  if (partes.size === 0) {
    return 'La reserva no se envió a la aerolínea: los datos de esta oferta no alcanzan para reservar. Revalida el precio y vuelve a intentar.';
  }
  return `La reserva no se envió a la aerolínea. Revisa ${[...partes].join('; ')}. La cotización sigue disponible para reintentar.`;
}

/**
 * ¿Quien lanzó afirma que la llamada NO salió al proveedor? Sólo `false` explícito: ausente o
 * cualquier otro valor es «no se sabe», y eso sigue siendo una creación incierta.
 */
function sentNothing(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { sentToProvider?: unknown }).sentToProvider === false
  );
}

export function summarizeIssues(issues: ProviderIssue[]): string | null {
  const relevantes = issues.filter((i) => i.severity === 'ERROR');
  if (relevantes.length === 0) return null;
  return relevantes
    .map((i) =>
      [
        i.category,
        i.type,
        i.fieldPath === undefined ? undefined : `path=${i.fieldPath}`,
        i.fieldName === undefined ? undefined : `field=${i.fieldName}`,
      ]
        .filter(Boolean)
        .join(': '),
    )
    .join(' | ');
}

/**
 * El precio de venta de una oferta: el final de la cascada si se calculó, o el neto si no hay
 * reglas. Es lo que la orden guarda como `total_amount` y lo que retiene la cartera.
 */
function saleTotalOf(offer: Offer): Money {
  return {
    amountMinor: offer.pricing?.finalMinor ?? offer.total.amountMinor,
    currency: offer.total.currency,
  };
}

/** Identidad comercial estable; no incluye precio, TTL ni ids opacos del proveedor. */
function fareSelection(offer: Offer): string | null {
  if (!offer.fareComponents || offer.fareComponents.length === 0) return null;
  const components = offer.fareComponents.map((component) => ({
    segmentRefs: [...component.segmentRefs].sort((a, b) => a - b),
    // Flight Check puede añadir `programId` o dejar de repetir `programCode` sin cambiar el
    // producto. Código de marca (o nombre como fallback) + fare basis + RBD sí lo identifican.
    brand:
      component.brand?.code?.trim().toUpperCase() ??
      component.brand?.name?.trim().toUpperCase() ??
      null,
    fareBasisCode: component.fareBasisCode?.trim().toUpperCase(),
    cabin: component.cabin?.trim().toUpperCase() ?? null,
    bookingClasses: component.bookingClasses
      ? [...component.bookingClasses].map((value) => value.trim().toUpperCase()).sort()
      : null,
  }));
  components.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return JSON.stringify(components);
}

function fareSelectionChanged(before: Offer, after: Offer): boolean {
  const selected = fareSelection(before);
  if (selected !== null) return selected !== fareSelection(after);

  // Ofertas anteriores a `fareComponents` sí tenían una selección comercial: la etiqueta
  // global. Ignorarla permite que Flight Check cambie LIGHT por FLEX al mismo precio y que el
  // servidor reserve sin una nueva aceptación. Se compara como fallback, normalizada.
  const legacySelection = (offer: Offer): string | null => {
    const family = offer.fareFamily;
    if (!family) return null;
    return JSON.stringify({
      name: family.name.trim().toUpperCase(),
      cabin: family.cabin.trim().toUpperCase(),
    });
  };
  const selectedLegacy = legacySelection(before);
  return selectedLegacy !== null && selectedLegacy !== legacySelection(after);
}

/**
 * El índice de 0037 que hace de CAS entre dos cancelaciones de la misma orden. Un 23505 de otro
 * índice no es "ya hay una cancelación pendiente": sale tal cual y no se disfraza de 409.
 */
const PENDING_CANCEL_CONSTRAINT = 'uq_order_operations_pending_cancel';

/** Quién espera una cancelación: una persona en el panel o un job. */
type CancelRequestPurpose = NonNullable<HotelCancelRequestOptions['purpose']>;

interface CreatedOrderResult {
  result: OrderCreateResult;
  audit: Record<string, unknown>;
  providerRaw: Record<string, unknown>;
}

interface CancellationClaim {
  operationId: string;
  /** Estado que se restaura sólo cuando se demostró que el write no ocurrió o fue rechazado. */
  priorStatus: OrderStatus;
}

/** Lo que deja una cancelación ejecutada. `voidOutcome` sólo en una anulación de tiquetes. */
interface CancelRun {
  result: OrderCancelResult;
  order?: OrderRow;
  voidOutcome?: TicketVoidOutcome;
}

/** El ámbito que se le pide al proveedor: ítems de una compensación, o anular los tiquetes. */
function cancelScopeOf(
  itemIds: readonly string[] | undefined,
  ticketOperation: TicketOperation | undefined,
): OrderCancelScope | undefined {
  if (ticketOperation !== undefined) return { ticketOperation };
  return itemIds === undefined ? undefined : { itemIds };
}

/** Una anulación que lanzó: en duda si pudo llegar al proveedor; si no, no anuló nada. */
function thrownVoidOutcome(failure: CancelRetryPolicy): TicketVoidOutcome {
  if (failure.reconciliationRequired) return 'UNVERIFIED';
  return failure.retryable ? 'NOT_SENT' : 'REJECTED';
}

/**
 * Lo que lee el vendedor cuando una anulación lanzó. Nuestras excepciones HTTP (la ventana ya
 * cerrada, la cuenta de la reserva que ya no está) salen tal cual; del resto sólo se dice qué se
 * puede hacer, nunca el error del proveedor.
 */
function voidFailure(err: unknown, policy: CancelRetryPolicy): HttpException {
  if (err instanceof HttpException) return err;
  if (policy.reconciliationRequired) return new ConflictException(ticketVoidRefusal('unverified'));
  if (policy.retryable) return new ServiceUnavailableException(ticketVoidRefusal('notSent'));
  return new ConflictException(ticketVoidRefusal('rejected'));
}

/** Lo que se escribe junto con el cierre de la operación `cancel`, en su misma transacción. */
interface CancellationCompletion {
  /** Se suma al resultado durable de la operación (vocabulario cerrado). */
  readonly result?: Readonly<Record<string, unknown>>;
  readonly inTransaction?: (trx: Transaction<DB>) => Promise<void>;
}

/** El texto durable de un intento que lanzó: dice qué se puede hacer después, nunca el error. */
/** Una cancelación de hotel que no llegó a enviarse y quedó en la cola de reintentos. */
export const HOTEL_CANCEL_QUEUED_MESSAGE =
  'La cancelación no se envió: el proveedor no está disponible en este momento. La reintentamos automáticamente en unos minutos; no la vuelvas a cancelar y revisa el estado de la reserva más tarde.';

function thrownCancelMessage(failure: CancelRetryPolicy): string {
  if (failure.reconciliationRequired) return CANCEL_UNVERIFIED_MESSAGE;
  return failure.retryable
    ? 'Cancelación fallida antes de enviar el write.'
    : 'Cancelación rechazada antes de completarse.';
}

export interface OrderOperationRow {
  id: string;
  type: OrderOperationType;
  status: OrderOperationStatus;
  attempts: number;
  last_error: string | null;
  created_at: Date;
  /** Sólo `true` si se demostró que el fallo ocurrió antes de enviar la cancelación. */
  retryable: boolean;
  outcome: CancelOperationOutcome | null;
  reconciliationRequired: boolean;
  /** Sólo en una cancelación que anuló (o intentó anular) los tiquetes de la reserva. */
  ticketOperation?: TicketOperation;
}

export interface CreateOrderDto {
  offer: Offer;
  searchCriteria: FlightSearchCriteria;
  passengers: Passenger[];
  contactInfo: BookingContactInfo;
  quotationId?: string;
  /** Asientos sin cargo a reservar con el vuelo (SAB-16). Ver `seat-selection.ts`. */
  seats?: SeatSelection[];
}

/**
 * Persiste una orden cuya reserva YA ocurrió contra el proveedor (no se llama a ningún
 * proveedor en `recordExternalOrder`). Usado por verticales que confirman fuera de OrdersService
 * (p.ej. autos vía CarsService.book). Montos en unidades menores; el discriminador es `provider`.
 */
export interface RecordExternalOrderInput {
  provider: string;
  providerOrderId: string | null;
  status: OrderStatus;
  searchCriteria: unknown;
  selectedOffer: unknown;
  passengers: unknown;
  contactInfo: unknown;
  totalAmountMinor: number;
  currency: string;
  errorMessage?: string | null;
}

export interface OrderRow {
  id: string;
  tenant_id: string;
  user_id: string;
  quotation_id: string | null;
  provider: string;
  provider_order_id: string | null;
  status: OrderStatus;
  search_criteria: unknown;
  selected_offer: unknown;
  passengers: unknown;
  contact_info: unknown;
  total_amount: number;
  currency: string;
  order_number: number;
  provider_raw: unknown;
  error_message: string | null;
  create_request_key: string | null;
  /** 0042. Sólo las verticales que mandan su propia referencia al proveedor la escriben. */
  provider_booking_ref: string | null;
  /** 0042. Cuenta BYOC con la que se reservó; la post-venta usa ésta y no la vigente. */
  provider_account_id: string | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * Lo que la post-venta de una orden necesita leer de su fila para salir al proveedor: de quién es y
 * con qué cuenta se hizo. La cuenta es obligatoria en el tipo: un llamador que la olvidara operaría
 * con la cuenta vigente del tenant, que puede no ser la de la reserva.
 */
export type FlightOrderAccountRef = Pick<OrderRow, 'id' | 'provider' | 'provider_account_id'>;

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);
  private readonly intents: OrderCreateIntentStore;

  constructor(
    private readonly db: DatabaseService,
    private readonly registry: FlightProviderRegistry,
    private readonly queue: PostSaleQueueService,
    private readonly agentCars: AgentCarsProviderFactory,
    private readonly audit: AuditService,
    private readonly pricing: PricingService,
    /**
     * La post-venta de las órdenes de hotel (PR-5.2). Opcional sólo para los dobles de las suites
     * de vuelos, que no la necesitan: en la app siempre está.
     */
    @Optional() private readonly hotelReads?: HotelOrderReadsService,
    /** La cancelación de las órdenes de hotel (PR-5.3). Opcional por el mismo motivo. */
    @Optional() private readonly hotelCancellations?: HotelOrderCancellationService,
    /**
     * La retención de cartera de la orden (0060), que se libera al cancelar un vuelo o un auto.
     * Opcional por el mismo motivo: en la app siempre está (`OrdersModule` la provee).
     */
    @Optional() private readonly holds?: BookingHoldLedger,
    /**
     * Localizadores de la aerolínea, documentos y plazo de emisión de las órdenes de vuelo (0082).
     * Opcional por el mismo motivo: en la app siempre está, y sin él las lecturas no se guardan.
     */
    @Optional() private readonly flightTracking?: FlightOrderTrackingStore,
    /**
     * La retención de cartera ANTES de reservar con un proveedor que liquida la red (SAB-10). Es la
     * misma de los hoteles (0060). Opcional por el mismo motivo: en la app siempre está, y sin ella
     * ninguna reserva de vuelo retiene.
     */
    @Optional() private readonly walletHolds?: BookingHoldPolicyService,
    /**
     * Maletas y servicios sobre una reserva confirmada (SAB-20), para los proveedores que los venden
     * por el puerto de ancillares. Opcional por el mismo motivo: en la app siempre está.
     */
    @Optional() private readonly services?: FlightServicesService,
  ) {
    // Se construye acá y no se inyecta: la saga de vuelos y la de las verticales externas tienen
    // que compartir los primitivos, no la instancia, y la firma pública del servicio no cambia.
    this.intents = new OrderCreateIntentStore(db);
  }

  /**
   * Proveedor QUE HIZO la reserva, con la CUENTA con la que la hizo. Antes se inyectaba el factory
   * de un proveedor concreto y toda la post-venta salía por ahí sin mirar de quién era la orden: con
   * dos proveedores eso es cancelar el billete de otro, o no encontrarlo. Y con la cuenta vigente
   * del tenant pasa lo mismo un nivel más abajo: una agencia que después cargó su propia cuenta lee
   * "no existe" en las reservas que hizo con la heredada, y no las puede cancelar (RF-29).
   *
   * Recibe la FILA y no el código a propósito: es la única puerta de la post-venta de vuelos, y un
   * llamador que sólo tuviera el código no podría pasar la cuenta.
   *
   * @throws ProviderOrderAccountUnavailableError (409) si la orden guarda una cuenta que el tenant ya
   *   no puede usar: no cae a otra.
   */
  private async flightProviderForOrder(
    tenantId: string,
    order: FlightOrderAccountRef,
  ): Promise<ResolvedProvider<FlightProviderAdapter>> {
    if (!order.provider) {
      throw new NotFoundException('La reserva no existe o no tiene proveedor asociado.');
    }
    return this.registry.forOrder(tenantId, {
      orderId: order.id,
      provider: order.provider,
      // Una fila leída sin la columna (un doble, una consulta vieja) cuenta como sin cuenta.
      providerAccountId: order.provider_account_id ?? null,
    });
  }

  /**
   * Guarda lo que una lectura del proveedor dijo de una reserva de vuelo: localizadores de la
   * aerolínea, documentos y plazo de emisión (0082). Si algún documento apareció o cambió de
   * estado, lo dice un `domain_event` con conteos.
   *
   * Best-effort de verdad: la lectura ya ocurrió y su resultado es lo que importa a quien llamó
   * (cerrar la creación, verificarla, contestar la consulta). Un fallo de la base o del canal de
   * auditoría se registra en el log, por nombre y nunca con el mensaje, y el flujo sigue.
   */
  private async recordFlightRead(
    tenantId: string,
    order: Pick<OrderRow, 'id' | 'provider'>,
    view: OrderView,
    source: 'verify' | 'retrieve' | 'void',
    actorUserId?: string,
  ): Promise<void> {
    if (this.flightTracking === undefined || !view.found) return;
    try {
      const changes = await this.flightTracking.recordRead(
        tenantId,
        order.id,
        flightReadOf(view, new Date()),
      );
      if (changes.added + changes.statusChanged === 0) return;
      await this.audit.emit({
        eventType: ORDER_EVENTS.flightDocumentsChanged,
        tenantId,
        actorUserId,
        aggregateType: 'order',
        aggregateId: order.id,
        payload: {
          provider: order.provider,
          source,
          added: changes.added,
          statusChanged: changes.statusChanged,
        },
      });
    } catch (error) {
      this.logger.warn(
        `flights.tracking.record_failed provider=${order.provider} order=${order.id} source=${source} error=${error instanceof Error ? error.name.slice(0, 64) : 'UnknownError'}`,
      );
    }
  }

  /** ¿La cancelación de esta orden sale por el factory de autos y no por el registry de vuelos? */
  private isCarOrder(order: Pick<OrderRow, 'provider'>): boolean {
    return order.provider === 'agent-cars';
  }

  /**
   * Inserta una fila `orders` para una reserva que YA fue confirmada por el proveedor (no se llama
   * a ningún proveedor aquí). Reusa la asignación de `order_number` por tenant. Devuelve la fila.
   */
  async recordExternalOrder(
    tenantId: string,
    userId: string,
    input: RecordExternalOrderInput,
  ): Promise<OrderRow> {
    return this.db.withTenant(tenantId, async (trx) => {
      // Serializa MAX(order_number)+1 por tenant. El índice único de 0038 queda como defensa final.
      await trx
        .selectFrom('tenants')
        .select('id')
        .where('id', '=', tenantId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      const nextNumber = await trx
        .selectFrom('orders')
        .select(sql<number>`COALESCE(MAX(order_number), 0) + 1`.as('next'))
        .where('tenant_id', '=', tenantId)
        .executeTakeFirstOrThrow();

      const row = await trx
        .insertInto('orders')
        .values({
          tenant_id: tenantId,
          user_id: userId,
          quotation_id: null,
          provider: input.provider,
          provider_order_id: input.providerOrderId,
          status: input.status,
          search_criteria: JSON.stringify(input.searchCriteria),
          selected_offer: JSON.stringify(input.selectedOffer),
          passengers: JSON.stringify(input.passengers),
          contact_info: JSON.stringify(input.contactInfo),
          total_amount: input.totalAmountMinor,
          currency: input.currency,
          order_number: nextNumber.next,
          provider_raw: null,
          error_message: input.errorMessage ?? null,
          create_request_key: null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();

      return row as unknown as OrderRow;
    });
  }

  /**
   * SAGA DE CREACIÓN (D9, sobre el BullMQ que ya existe).
   *
   * Tres pasos, y el segundo NO es opcional:
   *
   *  1. **crear** contra el proveedor de LA OFERTA (nunca una constante: reservar una oferta de
   *     un proveedor contra el adapter de otro devuelve "no existe ese vuelo" en el mejor caso).
   *  2. **verificar** con una lectura de cierre. Es el criterio de salida de la fase y no es
   *     telemetría: con Sabre, `createBooking` no devuelve `bookingSignature`, así que sin esta
   *     lectura no hay forma de modificar ni de compensar nada después.
   *  3. **compensar** lo que quedó a medias, cancelando por `itemId` y nunca en bloque.
   *
   * Las DECISIONES viven en `order-create.saga.ts`, sin I/O: este método sólo las ejecuta. Es lo
   * que hace que migrar a Temporal sea cambiar el ejecutor y no reescribir la lógica que decide
   * si se cancela una reserva.
   *
   * Ninguna rama termina en silencio: lo que no se pudo comprobar sale como `escalate` y deja su
   * `domain_event`, en vez de persistirse como confirmado.
   */
  async createOrder(
    tenantId: string,
    userId: string,
    requested: CreateOrderDto,
    clientRequestId?: string,
  ): Promise<{ order: OrderRow; providerResult: OrderCreateResult; saga: SagaDecision }> {
    if (requested.offer.tenantId !== tenantId) {
      throw new BadRequestException('La oferta no pertenece a la agencia activa.');
    }
    this.assertCreateRequestConsistency(requested);
    // SAB-16: la forma de los asientos pedidos, antes de tocar credenciales o la base.
    assertSeatRequestShape(requested);
    const requestKey = createRequestKey(requested.quotationId, clientRequestId);

    const providerCode = requested.offer.provider.name;
    // Es la única venta de este servicio: si la plataforma apagó el proveedor para el tenant, no se
    // abre la orden. El resto (leer, cancelar, pagar, verificar) es post-venta y sigue por
    // `flightProviderForOrder`, que no mira la habilitación.
    const provider = await this.registry.byCodeForOffer(tenantId, providerCode);
    // Con asientos, el proveedor tiene que saber reservarlos (capacidad `seatMap`, que cada factory
    // enciende por despliegue). Si no, no se abre la orden: el vendedor reserva sin asiento.
    if ((requested.seats?.length ?? 0) > 0 && !this.reservesSeats(provider)) {
      throw new SeatSelectionNotAvailableError();
    }
    // El entorno de la cuenta con la que se va a reservar, no el que mandó el navegador: es lo que
    // decide si la orden es una reserva de prueba (sin correo automático al pasajero, marcada en
    // Reservas). Se escribe ANTES del claim para que la fila `pending` ya nazca marcada.
    const dto: CreateOrderDto = {
      ...requested,
      offer: stampProviderEnvironment(requested.offer, provider.environment),
    };

    // El claim se inserta antes de priceOffer/createOrder. Una colisión termina aquí, sin tocar el
    // proveedor. La transacción también valida que la cotización pertenezca al tenant.
    const intent = await this.insertCreateIntent(tenantId, userId, dto, provider, requestKey);

    // SAB-10: lo que la red liquida retiene la cartera, como un hotel. Primero el aviso, que sólo
    // lee: sin cartera en la moneda, sin saldo ni cupo, o con un nivel de la red que no la cubre,
    // no se le pregunta nada al proveedor. Va después de abrir la orden, como en hoteles, para que
    // un reenvío con la misma clave siga siendo un 409 de duplicado.
    const retains = this.retainsWallet(provider);
    if (retains) {
      try {
        await this.assertWalletCovers(tenantId, provider, dto, intent);
      } catch (error) {
        await this.intents.failBeforeProvider(tenantId, intent);
        throw error;
      }
    }

    // La verificación de la pantalla es UX; ésta es la puerta de integridad. Un cliente puede
    // saltarse el botón, reenviar una cotización vieja o modificar el JSON. El servidor vuelve
    // a consultar al proveedor justo antes del write y reconstruye el precio de venta con las
    // reglas de la BD. Nunca se confía en `offer.pricing` recibido del navegador.
    let verifiedDto: CreateOrderDto;
    try {
      verifiedDto = await this.bindSeats(
        tenantId,
        provider,
        await this.revalidateForCreate(tenantId, provider, dto),
      );
    } catch (error) {
      await this.intents.failBeforeProvider(tenantId, intent);
      throw error;
    }

    // La retención que vale, con las carteras bloqueadas y sobre lo revalidado, antes del write:
    // si no alcanza, la reserva no sale. Con la cuenta propia del nodo la base no retiene a nadie.
    let held = false;
    if (retains) {
      try {
        held = await this.holdWallet(tenantId, userId, provider, verifiedDto, intent);
      } catch (error) {
        await this.closeBeforeProviderWithHold(tenantId, userId, provider.code, intent);
        throw error;
      }
    }

    // Antes de llamar, no después: si el proveedor no contesta, este evento es lo único que
    // demuestra que hubo un intento contra el que buscar una reserva fantasma en el PCC.
    try {
      await this.audit.emit({
        eventType: ORDER_EVENTS.createRequested,
        tenantId,
        actorUserId: userId,
        aggregateType: 'order',
        aggregateId: intent.id,
        payload: {
          provider: providerCode,
          // Una reserva contra una cuenta de pruebas no es una venta: el evento lo dice para que
          // nadie la concilie ni la cuente como tal.
          environment: provider.environment,
          offerRef: verifiedDto.offer.provider.offerRef ?? null,
          amountMinor: verifiedDto.offer.pricing?.finalMinor ?? verifiedDto.offer.total.amountMinor,
          currency: verifiedDto.offer.total.currency,
          passengers: verifiedDto.passengers.length,
          // Cuántos asientos se piden con el vuelo (SAB-16). El número, no cuáles: el detalle va en
          // los ítems del resultado.
          seats: verifiedDto.seats?.length ?? 0,
          quotationId: verifiedDto.quotationId ?? null,
        },
      });
    } catch (error) {
      if (held) {
        await this.closeBeforeProviderWithHold(tenantId, userId, provider.code, intent);
      } else {
        await this.intents.failBeforeProvider(tenantId, intent);
      }
      throw error;
    }

    let created: CreatedOrderResult;
    try {
      created = await this.callCreate(tenantId, userId, provider, verifiedDto, intent);
    } catch (error) {
      // Lo que no salió ya dejó la orden `failed`, y la retención se libera; una creación incierta
      // la deja `pending`, y la retención sigue hasta que se concilie (D-TBO-24 A).
      if (held) await this.settleWalletHold(tenantId, intent.id, provider.code, userId, 'create');
      throw error;
    }

    // Tras el write externo, un fallo del audit log no puede convertir la respuesta en un 500 que
    // invite a reservar otra vez. El intent durable sigue siendo la fuente de conciliación.
    try {
      await this.audit.emit({
        eventType: ORDER_EVENTS.created,
        tenantId,
        actorUserId: userId,
        aggregateType: 'order',
        aggregateId: intent.id,
        payload: {
          provider: providerCode,
          ...createdSummary(created.result),
          // La política con la que se pidió la reserva. Es lo que convierte un `PARTIAL` en algo
          // explicable tres semanas después: el éxito parcial es un modo que se ELIGE.
          ...created.audit,
        },
      });
    } catch {
      // Fail-closed: nunca se repite el write por una caída del canal de auditoría.
    }

    let order: OrderRow | undefined;
    try {
      order = await this.settleCreateIntent(tenantId, intent, verifiedDto, created);
    } catch {
      order = undefined;
    }

    const repriced = repricedAtCreate(verifiedDto.offer, created.result.repricedTotal);
    if (order !== undefined && repriced.change) {
      await this.audit
        .emit({
          eventType: ORDER_EVENTS.repricedAtCreate,
          tenantId,
          actorUserId: userId,
          aggregateType: 'order',
          aggregateId: intent.id,
          payload: { provider: providerCode, ...repriced.change },
        })
        .catch(() => undefined);
    }

    if (order === undefined) {
      const saga: SagaDecision = {
        kind: 'escalate',
        reason: 'result-persistence-unavailable',
        status: 'pending',
      };
      try {
        await this.audit.emit({
          eventType: ORDER_EVENTS.escalated,
          tenantId,
          actorUserId: userId,
          aggregateType: 'order',
          aggregateId: intent.id,
          payload: {
            provider: providerCode,
            reason: saga.reason,
            ...createdSummary(created.result),
            retryForbidden: true,
            reconciliationRequired: true,
          },
        });
      } catch {
        // La fila pending ya quedó comprometida antes del proveedor. No se oculta esa referencia
        // al cliente sólo porque el canal secundario de auditoría también esté degradado.
      }
      // No se relee ni se compensa: antes hay que conciliar el resultado con ESTA fila.
      return { order: intent, providerResult: created.result, saga };
    }

    let closed: { finalOrder: OrderRow; saga: SagaDecision } | undefined;
    try {
      const saga = await this.closeCreation(tenantId, userId, provider, order, created);
      const finalOrder = await this.applyDecision(tenantId, userId, order, created, saga);
      closed = { finalOrder, saga };
    } catch {
      closed = undefined;
    }

    if (closed !== undefined) {
      // Confirmada, la base ya la cobró (el trigger de 0060). Si el proveedor no la hizo o ya la da
      // por cancelada, se libera; pendiente, se conserva hasta que se concilie.
      if (
        held &&
        (closed.finalOrder.status === 'failed' || closed.finalOrder.status === 'cancelled')
      ) {
        await this.settleWalletHold(tenantId, order.id, providerCode, userId, 'create');
      }
      return { order: closed.finalOrder, providerResult: created.result, saga: closed.saga };
    }

    // La reserva existe del otro lado y su cierre falló: queda pendiente con su retención.
    const saga: SagaDecision = {
      kind: 'escalate',
      reason: 'post-create-finalization-unavailable',
      status: 'pending',
    };
    const marked = await this.intents.markPending(tenantId, order);
    try {
      await this.audit.emit({
        eventType: ORDER_EVENTS.escalated,
        tenantId,
        actorUserId: userId,
        aggregateType: 'order',
        aggregateId: order.id,
        payload: {
          provider: providerCode,
          reason: saga.reason,
          ...createdSummary(created.result),
          retryForbidden: true,
          reconciliationRequired: true,
        },
      });
    } catch {
      // El locator ya está en la fila consolidada; nunca se transforma esta caída secundaria en
      // otro 500 que permita repetir el write.
    }
    return {
      order: marked ?? { ...order, status: 'pending' },
      providerResult: created.result,
      saga,
    };
  }

  /** Invariantes que deben fallar antes de resolver credenciales o llamar al proveedor. */
  private assertCreateRequestConsistency(dto: CreateOrderDto): void {
    const passengers = {
      adults: dto.passengers.filter((passenger) => passenger.paxType === 'ADT').length,
      children: dto.passengers.filter((passenger) => passenger.paxType === 'CHD').length,
      infants: dto.passengers.filter((passenger) => passenger.paxType === 'INF').length,
    };
    const requested = dto.searchCriteria.paxCount;
    if (
      passengers.adults !== requested.adults ||
      passengers.children !== requested.children ||
      passengers.infants !== requested.infants
    ) {
      throw new BadRequestException(
        'Los pasajeros no coinciden con la cantidad de adultos, niños e infantes de la búsqueda.',
      );
    }

    // Cada pasajero tiene que tener, el día del viaje, la edad de su tipo: si no, la aerolínea le
    // cobra otra tarifa o rechaza el embarque (docs/qa/01 QA-H-13). ADT 12+, CHD 2–11, INF 0–1.
    dto.passengers.forEach((passenger, index) => {
      const age = ageOnDate(passenger.birthdate, dto.searchCriteria.departureDate);
      const fits =
        age !== null &&
        (passenger.paxType === 'ADT'
          ? age >= 12
          : passenger.paxType === 'CHD'
            ? age >= 2 && age <= 11
            : age >= 0 && age <= 1);
      if (!fits) {
        throw new BadRequestException({
          message: `El pasajero ${index + 1} no tiene la edad de su tipo (${passenger.paxType}) el día del viaje.`,
          fields: [
            {
              field: `passengers.${index}.birthdate`,
              message: 'la edad no corresponde al tipo de pasajero',
            },
          ],
        });
      }
    });

    // La edad de cada niño se cotizó en la búsqueda (`C08`, docs/sabre/16) y la aerolínea la
    // controla por la fecha de nacimiento. Si no coinciden, el precio de la oferta no es el que
    // la aerolínea va a cobrar: se corta antes de llamar a nadie y el vendedor vuelve a buscar.
    const childAges = requested.childAges;
    if (childAges !== undefined) {
      const fromBirthdates = dto.passengers
        .filter((passenger) => passenger.paxType === 'CHD')
        .map((passenger) => ageOnDate(passenger.birthdate, dto.searchCriteria.departureDate));
      const sorted = (ages: readonly (number | null)[]) =>
        [...ages].sort((a, b) => (a ?? -1) - (b ?? -1)).join(',');
      if (sorted(fromBirthdates) !== sorted(childAges)) {
        throw new BadRequestException(
          'La edad de un niño según su fecha de nacimiento no coincide con la de la búsqueda. ' +
            'Vuelve a buscar con la edad que tendrá el día del viaje.',
        );
      }
    }

    if (dto.searchCriteria.currency !== dto.offer.total.currency) {
      throw new BadRequestException(
        'La moneda de la búsqueda no coincide con la moneda total de la oferta.',
      );
    }

    const itineraries = dto.offer.itineraries;
    if (!itineraries || itineraries.length === 0) {
      throw new BadRequestException(
        'La oferta de vuelo no contiene un itinerario reservable que se pueda contrastar con la búsqueda.',
      );
    }

    // Un documento que vence antes de terminar el viaje se reservaba y emitía igual, y la
    // aerolínea niega el embarque. Se compara con el último día del itinerario (fecha local).
    const lastTravelDay = itineraries
      .flatMap((itinerary) => itinerary.segments)
      .map((segment) => (segment.arrivalAt ?? segment.departureAt).slice(0, 10))
      .reduce<string | undefined>(
        (max, day) => (max === undefined || day > max ? day : max),
        undefined,
      );
    if (lastTravelDay !== undefined) {
      dto.passengers.forEach((passenger, index) => {
        const expiry = passenger.identityDoc.expiryDate;
        if (expiry !== undefined && expiry < lastTravelDay) {
          throw new BadRequestException({
            message: `El documento del pasajero ${index + 1} vence antes de terminar el viaje (${lastTravelDay}). Usa un documento vigente para todo el viaje.`,
            fields: [
              {
                field: `passengers.${index}.identityDoc.expiryDate`,
                message: 'vence antes de terminar el viaje',
              },
            ],
          });
        }
      });
    }

    const itineraryMatches = (
      index: number,
      origin: string,
      destination: string,
      departureDate: string,
    ): boolean => {
      const segments = itineraries[index]?.segments;
      const first = segments?.[0];
      const last = segments?.at(-1);
      return (
        first?.origin === origin &&
        last?.destination === destination &&
        first.departureAt.slice(0, 10) === departureDate
      );
    };

    // Un itinerario por tramo pedido —solo ida, ida y vuelta o multidestino—, en el mismo orden.
    const legs = searchLegs(dto.searchCriteria);
    const legsMatch = legs.every((leg, index) =>
      itineraryMatches(index, leg.origin, leg.destination, leg.departureDate),
    );

    if (itineraries.length !== legs.length || !legsMatch) {
      throw new BadRequestException(
        'La ruta, las fechas o el tipo de viaje de la oferta no coinciden con la búsqueda.',
      );
    }
  }

  /**
   * Revalida disponibilidad/precio y fija la oferta exacta que cruza a `createOrder`.
   *
   * Un cambio de precio o de identidad tarifaria requiere una aceptación nueva del vendedor.
   * Reservar automáticamente una alternativa `Same cabin` o un fare basis distinto, aunque
   * cueste lo mismo, sería cambiar el producto después de la selección.
   */
  private async revalidateForCreate(
    tenantId: string,
    provider: ResolvedProvider<FlightProviderAdapter>,
    dto: CreateOrderDto,
  ): Promise<CreateOrderDto> {
    const checked = await provider.adapter.priceOffer(dto.offer, dto.searchCriteria, { tenantId });

    if (checked.offer.provider.name !== provider.code || checked.offer.tenantId !== tenantId) {
      throw new BadRequestException(
        'El proveedor devolvió una oferta que no corresponde a la solicitud.',
      );
    }

    const revalidatedExpiry = Date.parse(checked.offer.expiresAt);
    if (!Number.isFinite(revalidatedExpiry) || revalidatedExpiry <= Date.now()) {
      throw new ConflictException(
        'La oferta revalidada ya venció o no tiene una vigencia válida. Vuelve a buscar antes de reservar.',
      );
    }

    const changedMoney =
      checked.offer.total.amountMinor !== dto.offer.total.amountMinor ||
      checked.offer.total.currency !== dto.offer.total.currency;
    const changedFare = fareSelectionChanged(dto.offer, checked.offer);

    if (checked.priceChanged || changedMoney || changedFare) {
      throw new ConflictException(
        changedFare
          ? 'La familia o la base tarifaria cambió. Revalida la oferta y acepta la nueva opción antes de reservar.'
          : 'El precio cambió. Revalida la oferta y acepta el nuevo precio antes de reservar.',
      );
    }

    // El adapter puede construir su respuesta sobre la oferta de entrada y, por tanto, arrastrar
    // un `pricing` manipulado por el cliente. Se quita siempre y se vuelve a calcular desde BD.
    // El entorno, por lo mismo, se vuelve a escribir desde la cuenta resuelta.
    const { pricing: _untrustedPricing, ...checkedOffer } = checked.offer;
    const providerOffer = stampProviderEnvironment(checkedOffer, provider.environment);
    return { ...dto, offer: await this.withTenantPricing(tenantId, providerOffer) };
  }

  /** ¿El proveedor resuelto sabe reservar asientos y lo tiene encendido? (SAB-16) */
  private reservesSeats(
    provider: ResolvedProvider<FlightProviderAdapter>,
  ): provider is ResolvedProvider<FlightProviderAdapter & SeatMapPort> {
    return provider.capabilities.seatMap === true && supportsSeatMap(provider.adapter);
  }

  /**
   * Los asientos pedidos, atados al mapa de la oferta YA revalidada (SAB-16). Se lee el mapa una
   * vez, justo antes de reservar: otro vendedor puede haberse quedado el asiento desde que se pintó
   * la pantalla, y la oferta de cada asiento (`offerRef`) es de este mapa, nunca del navegador. El
   * mapa se pide con la oferta revalidada porque sus ofertas de asiento cuelgan de ella.
   *
   * Cuesta una llamada más al reservar, y sólo cuando hay asientos. Un rechazo aquí es un 400 con el
   * motivo y no sale nada hacia la aerolínea: el vendedor elige otro asiento o reserva sin él.
   */
  private async bindSeats(
    tenantId: string,
    provider: ResolvedProvider<FlightProviderAdapter>,
    dto: CreateOrderDto,
  ): Promise<CreateOrderDto> {
    if ((dto.seats?.length ?? 0) === 0) return dto;
    if (!this.reservesSeats(provider)) throw new SeatSelectionNotAvailableError();
    const seatMap = await provider.adapter.getSeatMap(dto.offer, dto.searchCriteria, { tenantId });
    return { ...dto, seats: bindSeatsToMap(dto, seatMap) };
  }

  /** La oferta con el precio de venta del tenant, calculado con las reglas de la BD sobre el neto. */
  private async withTenantPricing(tenantId: string, providerOffer: Offer): Promise<Offer> {
    const rules = await this.pricing.getApplicableRules(tenantId, 'flights');
    if (rules.length === 0) return providerOffer;
    // Las mismas reglas que vio el vendedor en la búsqueda y la revalidación: a una tarifa en otra
    // moneda (LATAM en BRL para una agencia en COP) no se le suma el markup fijo, que está escrito
    // en la moneda de la agencia. Sin esto, la orden y la retención de cartera salían más caras
    // que el precio aceptado. Sólo un markup no porcentual depende de la moneda.
    const currency = providerOffer.total.currency;
    const applicable = rules.every((r) => r.ruleType === 'percentage')
      ? rules
      : rulesForCurrency(rules, currency, await this.homeCurrencyOf(tenantId));
    return {
      ...providerOffer,
      pricing: toTenantView(
        applyCascade(providerOffer.total.amountMinor, applicable),
        tenantId,
        currency,
      ),
    };
  }

  /** La moneda de la agencia (`tenants.default_currency`), si es un ISO-4217 válido. */
  private async homeCurrencyOf(tenantId: string): Promise<string | undefined> {
    const row = await this.db.db
      .selectFrom('tenants')
      .select('default_currency')
      .where('id', '=', tenantId)
      .executeTakeFirst();
    const raw = row?.default_currency;
    if (typeof raw !== 'string') return undefined;
    const code = raw.trim().toUpperCase();
    return /^[A-Z]{3}$/.test(code) ? code : undefined;
  }

  // ─────────────── Retención de cartera de lo que liquida la red (SAB-10) ───────────────

  /**
   * ¿Esta reserva retiene la cartera? Sólo si el proveedor liquida por la red (`network-wallet`:
   * el tiquete lo paga por BSP el dueño de la cuenta) y la cuenta no es de pruebas: una reserva de
   * certificación no se factura (SAB-FD-2 A). Si la cuenta es la propia del nodo, lo decide la base
   * y no retiene a nadie (decisión del founder del 2026-09-30).
   *
   * Hacen falta las dos mitades: sin el ledger, una reserva que no sale dejaría tomada una retención
   * que nadie libera.
   */
  private retainsWallet(provider: ResolvedProvider<FlightProviderAdapter>): boolean {
    return (
      this.walletHolds !== undefined &&
      this.holds !== undefined &&
      provider.environment !== 'test' &&
      this.registry.settlementOf(provider.code) === 'network-wallet'
    );
  }

  /**
   * El aviso, antes de revalidar con el proveedor: la venta que se pide, con el precio que le dan
   * las reglas de la BD al neto de la oferta (nunca el `pricing` del navegador), y la cuenta con la
   * que se va a reservar. Sólo lee; la retención vuelve a decidir con las carteras bloqueadas.
   *
   * @throws BookingHoldRejectedError si la cartera del nodo o la de un nivel de su red no alcanza.
   */
  private async assertWalletCovers(
    tenantId: string,
    provider: ResolvedProvider<FlightProviderAdapter>,
    dto: CreateOrderDto,
    intent: OrderRow,
  ): Promise<void> {
    if (this.walletHolds === undefined) return;
    const { pricing: _untrustedPricing, ...requested } = dto.offer;
    const priced = await this.withTenantPricing(tenantId, requested);
    await this.walletHolds.assertBookingHoldAffordable(
      tenantId,
      {
        amount: saleTotalOf(priced),
        // En vuelos el neto es el total de la oferta canónica: el mismo que la base lee de la orden.
        netMinor: priced.total.amountMinor,
        vertical: 'flights',
        providerCode: provider.code,
        providerAccountId: this.orderAccountOf(provider) ?? null,
      },
      { reportOrderId: intent.id },
    );
  }

  /**
   * La retención sobre el intent abierto, con lo revalidado. La base lee la venta y el neto de la
   * orden, así que primero la orden tiene que decir lo que se va a reservar y no lo que mandó el
   * navegador. `true` si retuvo; `false` con la cuenta propia del nodo, que no retiene nada.
   *
   * @throws BookingHoldRejectedError si la cartera del nodo o la de un nivel de su red no alcanza.
   * @throws ConflictException si otro camino ya cerró la orden.
   */
  private async holdWallet(
    tenantId: string,
    userId: string,
    provider: ResolvedProvider<FlightProviderAdapter>,
    dto: CreateOrderDto,
    intent: OrderRow,
  ): Promise<boolean> {
    if (this.walletHolds === undefined) return false;
    const total = saleTotalOf(dto.offer);
    const revised = await this.intents.revise(tenantId, intent.id, {
      selectedOffer: dto.offer,
      totalAmountMinor: total.amountMinor,
      currency: total.currency,
    });
    if (!revised) {
      throw new ConflictException(
        'La reserva cambió antes de retener el saldo de la cartera. No se envió a la aerolínea.',
      );
    }
    const outcome = await this.walletHolds.holdBookingIntent(tenantId, intent.id, userId, total);
    if (outcome.status === 'own-account') {
      this.logger.log(
        `flights.create.hold_own_account provider=${provider.code} order=${intent.id}`,
      );
    }
    return outcome.status === 'held';
  }

  /**
   * Nada salió hacia el proveedor: la orden se cierra como no enviada, la clave se libera y, si la
   * orden se cerró, se libera la retención que pudo quedar (un COMMIT que se confirmó con la
   * respuesta perdida). Sin retención no hace nada. Nunca lanza.
   */
  private async closeBeforeProviderWithHold(
    tenantId: string,
    userId: string,
    providerCode: string,
    intent: OrderRow,
  ): Promise<void> {
    const closed = await this.intents.failBeforeProvider(tenantId, intent);
    if (closed) await this.settleWalletHold(tenantId, intent.id, providerCode, userId, 'create');
  }

  /**
   * Paso 1. Usa la vista auditada si el proveedor la ofrece; si no, la del puerto del dominio y
   * lo DICE (`audited: false`), en vez de fingir una política vacía.
   */
  private async callCreate(
    tenantId: string,
    userId: string,
    provider: ResolvedProvider<FlightProviderAdapter>,
    dto: CreateOrderDto,
    intent: OrderRow,
  ): Promise<CreatedOrderResult> {
    const intentId = intent.id;
    const request = {
      offer: dto.offer,
      criteria: dto.searchCriteria,
      passengers: dto.passengers,
      contactInfo: dto.contactInfo,
      ...((dto.seats?.length ?? 0) > 0 ? { seats: dto.seats } : {}),
    };

    try {
      if (supportsAuditedCreate(provider.adapter)) {
        const audited = await provider.adapter.createOrderAudited(request, {
          tenantId,
          requestId: intentId,
        });
        return {
          result: audited.result,
          audit: { ...audited.audit, hasVersionStamp: audited.hasVersionStamp },
          providerRaw: { ...audited.providerRaw },
        };
      }
      const result = await provider.adapter.createOrder(request, {
        tenantId,
        requestId: intentId,
      });
      return {
        result,
        audit: { audited: false, hasVersionStamp: result.revision !== undefined },
        providerRaw: fallbackProviderRaw(provider.code, result),
      };
    } catch (err) {
      if (err instanceof OrderCreateNotSentError) {
        await this.rejectNotSent(tenantId, userId, provider.code, intent, err);
      }
      if (err instanceof OrderCreateDeclinedError) {
        await this.rejectDeclined(tenantId, userId, provider.code, intent, err);
      }
      if (sentNothing(err)) {
        await this.rejectNotDispatched(tenantId, userId, provider.code, intent, err);
      }
      // Una excepción NO es un `FAILED`. Un `FAILED` es el proveedor diciendo "no reservé nada";
      // un timeout es el proveedor no diciendo nada, y la reserva puede existir.
      const decision = decideAfterCreateThrew();
      try {
        await this.audit.emit({
          eventType: ORDER_EVENTS.createFailed,
          tenantId,
          actorUserId: userId,
          aggregateType: 'order',
          aggregateId: intentId,
          payload: {
            provider: provider.code,
            reason: decision.kind === 'escalate' ? decision.reason : 'unknown',
            // El NOMBRE de la clase de error, nunca su mensaje: el mensaje puede arrastrar el eco
            // de lo que mandamos, y `domain_events` es append-only.
            errorName: err instanceof Error ? err.name : 'UnknownError',
            uncertain: true,
          },
        });
      } catch {
        // El intent durable ya existe; una segunda caída no autoriza a repetir la creación.
      }
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        message:
          'La creación quedó pendiente de conciliación con el proveedor. No vuelvas a reservar.',
        orderId: intentId,
        retryForbidden: true,
        reconciliationRequired: true,
      });
    }
  }

  /**
   * El proveedor recibió la creación y la rechazó SIN crear nada (`OrderCreateDeclinedError`): no
   * hay reserva que conciliar, así que la cotización se libera como en {@link rejectNotSent}. Antes
   * esto salía como «creación incierta», bloqueaba la cotización con «No vuelvas a reservar» y
   * mandaba a buscar en el PCC un PNR que no existe.
   */
  private async rejectDeclined(
    tenantId: string,
    userId: string,
    providerCode: string,
    intent: OrderRow,
    err: OrderCreateDeclinedError,
  ): Promise<never> {
    await this.intents.failBeforeProvider(tenantId, intent);
    try {
      await this.audit.emit({
        eventType: ORDER_EVENTS.createFailed,
        tenantId,
        actorUserId: userId,
        aggregateType: 'order',
        aggregateId: intent.id,
        payload: {
          provider: providerCode,
          reason: 'provider-declined',
          errorName: err.name,
          codes: err.codes,
          uncertain: false,
        },
      });
    } catch {
      // El proveedor no creó nada: perder este evento no abre ninguna reserva fantasma.
    }
    throw new UnprocessableEntityException({
      statusCode: 422,
      error: 'Unprocessable Entity',
      message: declinedMessage(err.codes),
      orderId: intent.id,
      retryForbidden: false,
    });
  }

  /**
   * La petición no salió: no hay reserva que conciliar. Se libera la clave para que el vendedor
   * corrija el dato y vuelva a reservar la MISMA cotización, y se le dice qué campo mirar.
   */
  private async rejectNotSent(
    tenantId: string,
    userId: string,
    providerCode: string,
    intent: OrderRow,
    err: OrderCreateNotSentError,
  ): Promise<never> {
    await this.intents.failBeforeProvider(tenantId, intent);
    try {
      await this.audit.emit({
        eventType: ORDER_EVENTS.createFailed,
        tenantId,
        actorUserId: userId,
        aggregateType: 'order',
        aggregateId: intent.id,
        payload: {
          provider: providerCode,
          reason: 'rejected-before-send',
          errorName: err.name,
          uncertain: false,
        },
      });
    } catch {
      // Nada salió al proveedor: perder este evento no abre ninguna reserva fantasma.
    }
    throw new BadRequestException({
      statusCode: 400,
      error: 'Bad Request',
      message: notSentMessage(err.message),
      orderId: intent.id,
      retryForbidden: false,
    });
  }

  /**
   * La llamada se cortó ANTES de salir (`sentToProvider: false`): el cupo de concurrencia de la
   * cuenta seguía lleno al vencer la espera, o el breaker la frenó. Es el mismo contrato neutral
   * que ya leen la política de reintento de cancelaciones y la reserva de hoteles.
   *
   * No hay reserva que conciliar, así que la cotización se libera como en {@link rejectNotSent}.
   * Escalarla como `create-uncertain` mandaba a buscar en el PCC un PNR que no existe y bloqueaba
   * la cotización con «No vuelvas a reservar». Sale como 429 y no como 503: el navegador lee
   * cualquier 5xx como desenlace desconocido (`isAmbiguousCreateHttpStatus`), y aquí sí se sabe.
   */
  private async rejectNotDispatched(
    tenantId: string,
    userId: string,
    providerCode: string,
    intent: OrderRow,
    err: unknown,
  ): Promise<never> {
    await this.intents.failBeforeProvider(tenantId, intent);
    try {
      await this.audit.emit({
        eventType: ORDER_EVENTS.createFailed,
        tenantId,
        actorUserId: userId,
        aggregateType: 'order',
        aggregateId: intent.id,
        payload: {
          provider: providerCode,
          reason: 'not-dispatched',
          errorName: err instanceof Error ? err.name : 'UnknownError',
          uncertain: false,
        },
      });
    } catch {
      // Nada salió al proveedor: perder este evento no abre ninguna reserva fantasma.
    }
    throw new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        error: 'Too Many Requests',
        message:
          'La reserva no se envió a la aerolínea: el proveedor está atendiendo otras consultas de tu red. La cotización sigue disponible; intenta nuevamente en unos segundos.',
        orderId: intent.id,
        retryForbidden: false,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /**
   * Inserta y compromete el intent `pending` antes de tocar el proveedor.
   *
   * Con un proveedor que opera su post-venta por cuenta, la fila nace con la cuenta con la que se va
   * a reservar (`provider_account_id`), y el intent sólo se compromete si esa cuenta sigue en la
   * versión con que se resolvió (`ProviderAccountChangedError`): reservar con una credencial que
   * cambió en el medio dejaría una reserva que la cuenta nueva no reconoce. El resto de los
   * proveedores no la guarda y su post-venta sigue con la cuenta vigente, como hasta ahora.
   */
  private insertCreateIntent(
    tenantId: string,
    userId: string,
    dto: CreateOrderDto,
    provider: ResolvedProvider<FlightProviderAdapter>,
    requestKey: string,
  ): Promise<OrderRow> {
    const accountId = this.orderAccountOf(provider);
    const version = accountId === undefined ? undefined : provider.accountUpdatedAt?.toISOString();
    return this.intents.insert(
      tenantId,
      {
        userId,
        quotationId: dto.quotationId ?? null,
        provider: provider.code,
        searchCriteria: dto.searchCriteria,
        selectedOffer: dto.offer,
        passengers: dto.passengers,
        contactInfo: dto.contactInfo,
        // El cliente paga el precio final (con la cascada de markup); el proveedor
        // recibe el neto (dto.offer.total). Si no hay pricing, final = neto.
        totalAmountMinor: dto.offer.pricing?.finalMinor ?? dto.offer.total.amountMinor,
        currency: dto.offer.total.currency,
        requestKey,
        ...(accountId === undefined ? {} : { providerAccountId: accountId }),
        ...(version === undefined ? {} : { providerAccountVersion: version }),
      },
      'pnr',
    );
  }

  /** La cuenta que la orden guarda: sólo la de un proveedor que sabe volver a operar con ella. */
  private orderAccountOf(provider: ResolvedProvider<FlightProviderAdapter>): string | undefined {
    return this.registry.recordsOrderAccount(provider.code) ? provider.accountId : undefined;
  }

  /** Consolida con CAS sobre el intent; `undefined` si otro camino ya lo cerró. */
  private settleCreateIntent(
    tenantId: string,
    intent: OrderRow,
    dto: CreateOrderDto,
    created: CreatedOrderResult,
  ): Promise<OrderRow | undefined> {
    const priced = repricedAtCreate(dto.offer, created.result.repricedTotal);
    return this.intents.settle(tenantId, intent.id, {
      status: ORDER_STATUS_BY_OUTCOME[created.result.outcome],
      providerOrderId: created.result.pnr ?? created.result.orderId ?? null,
      // Lista BLANCA del adapter (o la nuestra si no la ofrece). Nunca un volcado.
      providerRaw: created.providerRaw,
      errorMessage: summarizeIssues(created.result.issues),
      selectedOffer: priced.offer,
      searchCriteria: dto.searchCriteria,
      totalAmountMinor: priced.totalAmountMinor,
      currency: dto.offer.total.currency,
    });
  }

  /**
   * Paso 2: la lectura de cierre. Best-effort en el sentido de que NO tumba la reserva —ya existe
   * del otro lado— pero jamás en el sentido de "si falla, da igual": si falla, el saga escala.
   */
  private async closeCreation(
    tenantId: string,
    userId: string,
    provider: ResolvedProvider<FlightProviderAdapter>,
    order: OrderRow,
    created: { result: OrderCreateResult },
  ): Promise<SagaDecision> {
    const plan = planVerification(created.result, provider.capabilities);

    if (plan.kind === 'skip') return { kind: 'settled', status: plan.status };
    if (plan.kind === 'escalate') return plan;

    let view: OrderView | null = null;
    try {
      view = await provider.adapter.retrieveForDisplay(plan.locator, {
        tenantId,
        requestId: order.id,
      });
    } catch {
      // El motivo no se copia al evento: `verificationSummary(null)` ya dice `read-failed`, y el
      // mensaje del proveedor no entra en `domain_events`.
      view = null;
    }

    // Antes que el resto del cierre: si el log o la auditoría fallan después, el vendedor igual ve
    // el localizador de la aerolínea en Reservas.
    if (view !== null) await this.recordFlightRead(tenantId, order, view, 'verify', userId);

    await this.logOperation(
      tenantId,
      order.id,
      'retrieve',
      view === null ? 'failed' : 'success',
      view === null ? 'la lectura de cierre de la creación falló' : null,
      userId,
    );

    await this.audit.emit({
      eventType: ORDER_EVENTS.verified,
      tenantId,
      actorUserId: userId,
      aggregateType: 'order',
      aggregateId: order.id,
      payload: { provider: provider.code, ...verificationSummary(view) },
    });

    return decideAfterVerify({ created: created.result, view });
  }

  /**
   * Paso 3: ejecuta la decisión. Encolar y actualizar el estado son lo único que ocurre aquí; el
   * QUÉ hacer ya lo decidió el saga puro.
   */
  private async applyDecision(
    tenantId: string,
    userId: string,
    order: OrderRow,
    created: { result: OrderCreateResult },
    decision: SagaDecision,
  ): Promise<OrderRow> {
    if (decision.kind === 'compensate') {
      const queued = await this.queue.enqueueCompensation({
        tenantId,
        orderId: order.id,
        cancellableItemIds: [...decision.cancellableItemIds],
        reason: decision.reason,
        // El actor viaja en el job para que el `domain_event` de la compensación —que ocurre
        // minutos después y en otro proceso— siga sabiendo quién originó la reserva (RNF-08).
        actorUserId: userId,
      });
      await this.audit.emit({
        eventType: ORDER_EVENTS.compensationScheduled,
        tenantId,
        actorUserId: userId,
        aggregateType: 'order',
        aggregateId: order.id,
        payload: {
          provider: order.provider,
          reason: decision.reason,
          cancellableItemIds: [...decision.cancellableItemIds],
          // Sin Redis no hay reintento automático. Decirlo es la diferencia entre una
          // degradación elegante y creer que hay una compensación en marcha que no existe.
          queued,
        },
      });
    }

    if (decision.kind === 'escalate') {
      // `verification-unavailable` es lo único reintentable de forma automática: la reserva está
      // creada y sólo falta releerla. El resto necesita a una persona.
      const queued =
        decision.reason === 'verification-unavailable'
          ? await this.queue.enqueueVerifyCreation({
              tenantId,
              orderId: order.id,
              actorUserId: userId,
            })
          : false;

      await this.audit.emit({
        eventType: ORDER_EVENTS.escalated,
        tenantId,
        actorUserId: userId,
        aggregateType: 'order',
        aggregateId: order.id,
        payload: {
          provider: order.provider,
          reason: decision.reason,
          outcome: created.result.outcome,
          compensationTargets: [...compensationTargets(created.result)],
          queued,
        },
      });
    }

    // Confirmada con asientos fuera (SAB-16): no necesita a nadie más que al vendedor que la está
    // mirando, pero queda dicho. Best-effort, como el resto de la auditoría de este paso.
    const missingSeats = seatsNotConfirmed(created.result);
    if (decision.kind === 'settled' && missingSeats > 0) {
      try {
        await this.audit.emit({
          eventType: ORDER_EVENTS.seatsNotConfirmed,
          tenantId,
          actorUserId: userId,
          aggregateType: 'order',
          aggregateId: order.id,
          payload: { provider: order.provider, seats: missingSeats },
        });
      } catch {
        // El asiento ya se ve en el resultado de la reserva; no se tumba el cierre por el registro.
      }
    }

    // Sólo se escribe si el estado CAMBIA. Un UPDATE que no cambia nada mueve `updated_at` y
    // hace creer que alguien tocó la reserva.
    if (decision.status === order.status) return order;

    const updated = await this.db.withTenant(tenantId, async (trx) => {
      const row = await trx
        .updateTable('orders')
        .set({ status: decision.status })
        .where('id', '=', order.id)
        .returningAll()
        .executeTakeFirst();
      return row as unknown as OrderRow | undefined;
    });

    return updated ?? order;
  }

  /** Las `limit` más nuevas y si hay más detrás (QA-H-15). */
  async findAll(tenantId: string, limit = 100): Promise<{ rows: OrderRow[]; hasMore: boolean }> {
    return this.db.withTenant(tenantId, async (trx) => {
      const rows = await trx
        .selectFrom('orders')
        .selectAll()
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(limit + 1)
        .execute();
      return {
        rows: rows.slice(0, limit) as unknown as OrderRow[],
        hasMore: rows.length > limit,
      };
    });
  }

  /**
   * La orden del tenant con ese localizador del proveedor. Para lo que llega por código y no por
   * id (la gestión de autos por apellido + código): sin esto, el código de otra agencia que comparte
   * la cuenta del consolidador abría su reserva.
   */
  async findByProviderOrderId(
    tenantId: string,
    provider: string,
    providerOrderId: string,
  ): Promise<OrderRow | undefined> {
    return this.db.withTenant(tenantId, async (trx) => {
      const row = await trx
        .selectFrom('orders')
        .selectAll()
        .where('tenant_id', '=', tenantId)
        .where('provider', '=', provider)
        .where(sql<string>`upper(provider_order_id)`, '=', providerOrderId.trim().toUpperCase())
        .orderBy('created_at', 'desc')
        .executeTakeFirst();
      return row as unknown as OrderRow | undefined;
    });
  }

  async findById(tenantId: string, id: string): Promise<OrderRow | undefined> {
    return this.db.withTenant(tenantId, async (trx) => {
      const row = await trx
        .selectFrom('orders')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row as unknown as OrderRow | undefined;
    });
  }

  /**
   * La consulta manual de una orden, por su vertical (docs/tbo/09 PR-5.2). `row` es la fila que el
   * controlador ya leyó con el tenant fijado; una orden de hotel se vuelve a leer con su
   * seguimiento dentro de su servicio, antes de llamar al proveedor, y sale con la cuenta que hizo
   * la reserva.
   */
  async retrieveOrder(
    tenantId: string,
    row: FlightOrderAccountRef & Pick<OrderRow, 'provider_order_id'>,
    actorUserId?: string,
  ): Promise<OrderView | HotelOrderReadResult> {
    if (this.hotelReads?.handles(row.provider) === true) {
      return this.hotelReads.retrieve(tenantId, row.id, actorUserId);
    }
    return this.retrieveFlightOrder(tenantId, row, actorUserId);
  }

  /**
   * «Consultar estado» de una reserva de vuelo: lo que la consulta trajo queda guardado en la
   * reserva (0082), y la respuesta es la misma lectura. La usa también la conciliación automática de
   * reservas vencidas (CAMP-08), para que el barrido lea exactamente lo mismo que la persona.
   */
  async retrieveFlightOrder(
    tenantId: string,
    row: FlightOrderAccountRef & Pick<OrderRow, 'provider_order_id'>,
    actorUserId?: string,
  ): Promise<OrderView> {
    const view = await this.retrieveFromProvider(tenantId, row);
    await this.recordFlightRead(tenantId, row, view, 'retrieve', actorUserId);
    return view;
  }

  /**
   * Lectura de SÓLO VISUALIZACIÓN, con la cuenta con la que se hizo la reserva. No sirve —ni puede
   * servir— como paso previo de una modificación: su tipo de retorno no lleva firma de concurrencia.
   * Ver RF-09.
   */
  async retrieveFromProvider(
    tenantId: string,
    order: FlightOrderAccountRef & Pick<OrderRow, 'provider_order_id'>,
  ): Promise<OrderView> {
    if (!order.provider_order_id) {
      throw new NotFoundException('La reserva no existe o no tiene localizador.');
    }
    const { adapter } = await this.flightProviderForOrder(tenantId, order);
    return adapter.retrieveForDisplay(order.provider_order_id, { tenantId });
  }

  /**
   * Claim durable PRE-WRITE. El índice parcial de la migración 0037 hace que el INSERT sea el
   * CAS entre requests concurrentes; el UPDATE condicional protege además contra una transición
   * de estado ocurrida entre la lectura y el claim. Ambos viven en la misma transacción.
   *
   * `error_message` se conserva intacto: puede contener un error previo que no pertenece a esta
   * cancelación y no se debe perder para fabricar un marcador.
   */
  private async beginCancellationOperation(
    tenantId: string,
    order: OrderRow,
    actorUserId?: string,
    /** Una anulación de tiquetes lo deja escrito en el claim: el historial y el barrido lo leen. */
    ticketOperation?: TicketOperation,
  ): Promise<CancellationClaim> {
    this.assertGenericCancellationAllowed(order, ticketOperation);
    const hotels = this.hotelCancellationsFor(order);
    try {
      return await this.db.withTenant(tenantId, async (trx) => {
        const operation = await trx
          .insertInto('order_operations')
          .values({
            tenant_id: tenantId,
            order_id: order.id,
            type: 'cancel',
            status: 'pending',
            last_error: null,
            result: JSON.stringify({
              ...(ticketOperation === undefined ? {} : { ticketOperation }),
              status: 'pending',
              ...CANCEL_UNVERIFIED_POLICY,
              priorOrderStatus: order.status,
            }),
            actor_user_id: actorUserId ?? null,
          })
          .returning('id')
          .executeTakeFirst();

        const claimedOrder = await trx
          .updateTable('orders')
          .set({ status: 'pending' as OrderStatus })
          .where('id', '=', order.id)
          .where('status', '=', order.status)
          .returning('id')
          .executeTakeFirst();

        if (!operation || !claimedOrder) {
          throw new ConflictException(
            'Otra ejecución cambió la reserva antes de adquirir el claim de cancelación.',
          );
        }
        await this.assertNoPendingProviderWrite(trx, order.id);
        await hotels?.markRequested(trx, tenantId, order.id);
        return { operationId: operation.id, priorStatus: order.status };
      });
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      if (uniqueViolationConstraint(error) === PENDING_CANCEL_CONSTRAINT) {
        throw new ConflictException(
          'Ya hay una cancelación pendiente. Hay que consultar y conciliar su estado antes de reenviar el write.',
        );
      }
      throw error;
    }
  }

  /**
   * Una cancelación no corre con una escritura pendiente en el proveedor (emitir, modificar o
   * agregar servicios, 0083): cancelar una reserva mientras se emiten sus tiquetes deja tiquetes
   * sobre una reserva caída. Se mira DESPUÉS de bloquear la fila de la orden, dentro del claim: la
   * emisión toma el mismo lock y exige la orden `confirmed`, así que una de las dos ve a la otra.
   * Lanzar deshace el claim entero.
   */
  private async assertNoPendingProviderWrite(trx: Transaction<DB>, orderId: string): Promise<void> {
    const pending = await trx
      .selectFrom('order_operations')
      .select('id')
      .where('order_id', '=', orderId)
      .where('status', '=', 'pending')
      .where('type', 'in', [...PROVIDER_WRITE_OPERATION_TYPES])
      .executeTakeFirst();
    if (pending) {
      throw new ConflictException(
        'Hay una emisión o un cambio de servicios o de datos de pasajeros en curso para esta reserva. Espera a que termine antes de cancelarla.',
      );
    }
    // Una emisión en duda (sin confirmar, parcial o ambigua) pudo dejar tiquetes emitidos y
    // cobrados por BSP. Cancelar encima liberaba la cartera sobre tiquetes vivos; se concilia antes,
    // igual que la emisión misma se niega a repetirse (`previous-unverified`).
    const lastIssue = await trx
      .selectFrom('order_operations')
      .select(['status', 'result'])
      .where('order_id', '=', orderId)
      .where('type', '=', 'issue')
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (
      lastIssue?.status === 'failed' &&
      issueOperationPolicy('failed', lastIssue.result).reconciliationRequired
    ) {
      throw new ConflictException(
        'La última emisión de esta reserva quedó sin confirmar: puede haber tiquetes emitidos. Hay que conciliarla antes de cancelar; pídeselo a soporte.',
      );
    }
  }

  /** Completa exactamente el claim adquirido; nunca crea un segundo intento post-write. */
  private async completeCancellationOperation(
    tenantId: string,
    orderId: string,
    claim: CancellationClaim,
    status: 'success' | 'failed',
    lastError: string | null,
    policy: CancelRetryPolicy,
    actorUserId?: string,
    finalOrderStatus?: OrderStatus,
    completion: CancellationCompletion = {},
  ): Promise<OrderRow | undefined> {
    return this.db.withTenant(tenantId, async (trx) => {
      const completed = await trx
        .updateTable('order_operations')
        .set({
          status,
          last_error: lastError,
          result: JSON.stringify({
            ...completion.result,
            status,
            ...policy,
            priorOrderStatus: claim.priorStatus,
          }),
          actor_user_id: actorUserId ?? null,
        })
        .where('id', '=', claim.operationId)
        .where('status', '=', 'pending')
        .returning('id')
        .executeTakeFirst();
      if (!completed) {
        throw new ConflictException(
          'Se perdió el claim durable de cancelación. No se puede reenviar el write hasta conciliar.',
        );
      }
      await completion.inTransaction?.(trx);

      if (finalOrderStatus === undefined) return undefined;
      const order = await trx
        .updateTable('orders')
        .set({ status: finalOrderStatus })
        .where('id', '=', orderId)
        .where('status', '=', 'pending')
        .returningAll()
        .executeTakeFirst();
      if (!order) {
        throw new ConflictException(
          'La reserva cambió mientras se completaba la cancelación. Se requiere conciliación.',
        );
      }
      return order as unknown as OrderRow;
    });
  }

  /**
   * Ejecuta la cancelación contra el proveedor y registra la operación. LANZA sólo en fallo
   * TRANSITORIO (el proveedor lanzó: red/timeout/5xx) — un rechazo de negocio devuelve `success:false`
   * sin lanzar. No encola reintentos (lo decide el caller). Usado por la API y por el worker.
   *
   * Con `ticketOperation` (SAB-09) la reserva emitida se cancela anulando sus tiquetes, y antes de
   * cerrar la operación se relee la reserva: un rechazo con tiquetes anulados es una anulación a
   * medias, y una anulación a medias o sin confirmar se concilia, nunca se repite.
   */
  private async runCancel(
    tenantId: string,
    id: string,
    pnr: string,
    claim: CancellationClaim,
    actorUserId?: string,
    /** Compensación selectiva: sólo estos `itemId`. Sin ellos, la cancelación es de la reserva. */
    cancellableItemIds?: readonly string[],
    /** `interactive` si una persona espera la respuesta; los jobs van por el cupo de fondo. */
    purpose: CancelRequestPurpose = 'background',
    /** Qué se hace con los tiquetes de una reserva emitida. Sólo la pide la anulación. */
    ticketOperation?: TicketOperation,
  ): Promise<CancelRun> {
    const existing = await this.findById(tenantId, id);
    if (!existing?.provider_order_id) {
      throw new NotFoundException('La reserva no existe o no tiene localizador.');
    }
    if (existing.status === 'cancelled') {
      throw new ConflictException('La reserva ya está cancelada.');
    }
    const hotels = this.hotelCancellationsFor(existing);
    if (hotels !== undefined) {
      return this.runHotelCancel(hotels, tenantId, existing, claim, actorUserId, purpose);
    }

    let result: OrderCancelResult;
    /** Lo que el proveedor cuenta de la cancelación además del booleano. */
    let audit: Record<string, unknown> = { audited: false };
    /** `false` ⇒ el proveedor no dijo qué pasó: PROHIBIDO reintentar. */
    let verified = true;
    /** `true` ⇒ el proveedor aplicó una parte. Se concilia; tampoco se reintenta. */
    let partial = false;
    /** El adapter de la reserva, para releerla después de anular. */
    let flightAdapter: FlightProviderAdapter | undefined;
    const voidTag = ticketOperation === undefined ? {} : { ticketOperation };

    try {
      if (this.isCarOrder(existing)) {
        result = await this.cancelAgentCarsOrder(tenantId, existing, pnr);
      } else {
        // La cuenta de la reserva, no la vigente: cancelar con otra no la cancela. Si ya no está
        // disponible, el 409 es determinista y la orden vuelve a su estado (nada salió).
        const { adapter } = await this.flightProviderForOrder(tenantId, existing);
        flightAdapter = adapter;
        if (supportsAuditedCancel(adapter)) {
          const outcome = await adapter.cancelOrderAudited(
            pnr,
            { tenantId },
            cancelScopeOf(cancellableItemIds, ticketOperation),
          );
          result = outcome.result;
          audit = {
            ...outcome.audit,
            verified: outcome.verified,
            ...(outcome.idempotencyKey === undefined
              ? {}
              : { idempotencyKey: outcome.idempotencyKey }),
          };
          verified = outcome.verified;
          partial = outcome.partial === true;
        } else if (ticketOperation !== undefined) {
          // La cancelación genérica no sabe anular: cancelaría la reserva y dejaría los tiquetes
          // emitidos a su suerte. Se para antes de mandar nada.
          throw new BadRequestException(TICKET_VOID_MESSAGES.unsupported);
        } else {
          result = await adapter.cancelOrder(pnr, { tenantId });
        }
      }
    } catch (err) {
      const failure = classifyCancelThrownFailure(err);
      await this.completeCancellationOperation(
        tenantId,
        id,
        claim,
        'failed',
        thrownCancelMessage(failure),
        failure,
        actorUserId,
        failure.reconciliationRequired ? undefined : claim.priorStatus,
        ticketOperation === undefined
          ? {}
          : { result: { ...voidTag, voidOutcome: thrownVoidOutcome(failure) } },
      );
      await this.audit.emit({
        eventType: ORDER_EVENTS.cancelled,
        tenantId,
        actorUserId,
        aggregateType: 'order',
        aggregateId: id,
        payload: {
          provider: existing?.provider ?? null,
          success: false,
          threw: true,
          errorName: err instanceof Error ? err.name : 'UnknownError',
          outcome: failure.outcome,
          retryable: failure.retryable,
          reconciliationRequired: failure.reconciliationRequired,
          ...(cancellableItemIds === undefined
            ? {}
            : { cancellableItemIds: [...cancellableItemIds] }),
          ...voidTag,
        },
      });
      if (failure.reconciliationRequired) {
        await this.emitCancellationEscalation(tenantId, id, existing?.provider, actorUserId, {
          reason: failure.reason,
          threw: true,
          ...voidTag,
        });
      }
      throw err;
    }

    // Una anulación se contrasta con la reserva antes de cerrar nada (docs/sabre/06 §5.2).
    const voided: TicketVoidSettlement | undefined =
      ticketOperation === undefined
        ? undefined
        : settleTicketVoid({
            success: result.success,
            verified,
            partial,
            read:
              verified && flightAdapter !== undefined
                ? await this.readAfterVoid(tenantId, existing, pnr, flightAdapter)
                : undefined,
          });
    const reconcile =
      !verified || voided?.outcome === 'PARTIAL' || voided?.outcome === 'UNVERIFIED';

    if (reconcile) {
      result = {
        ...result,
        success: false,
        error:
          ticketOperation === undefined
            ? 'El proveedor no confirmó si la cancelación se aplicó. No la reintentes: primero hay que consultar y conciliar la reserva.'
            : TICKET_VOID_MESSAGES.unverified,
      };
    }

    await this.audit.emit({
      eventType: ORDER_EVENTS.cancelled,
      tenantId,
      actorUserId,
      aggregateType: 'order',
      aggregateId: id,
      payload: {
        provider: existing?.provider ?? null,
        success: result.success,
        ...(cancellableItemIds === undefined
          ? {}
          : { cancellableItemIds: [...cancellableItemIds] }),
        ...audit,
        ...(voided === undefined ? {} : { ...voidTag, voidOutcome: voided.outcome }),
      },
    });

    // `UNVERIFIED` no es un fallo reintentable: el proveedor no dijo si la cancelación se
    // ejecutó. Reintentar a ciegas puede cancelar lo que sobrevivió, así que esto necesita a una
    // persona que relea la reserva y compare. Una anulación a medias, lo mismo.
    if (!verified) {
      await this.emitCancellationEscalation(tenantId, id, existing?.provider, actorUserId, voidTag);
    } else if (voided?.outcome === 'PARTIAL' || voided?.outcome === 'UNVERIFIED') {
      const reason: TicketVoidEscalationReason =
        voided.outcome === 'PARTIAL' ? 'void-partial' : 'void-unverified';
      await this.emitCancellationEscalation(tenantId, id, existing.provider, actorUserId, {
        reason,
        ...voidTag,
        ...(voided.voidedTickets === undefined ? {} : { voidedTickets: voided.voidedTickets }),
      });
    }

    const operationPolicy = reconcile
      ? CANCEL_UNVERIFIED_POLICY
      : result.success
        ? CANCEL_SUCCESS_POLICY
        : CANCEL_REJECTED_POLICY;

    const finalizedOrder = await this.completeCancellationOperation(
      tenantId,
      id,
      claim,
      result.success ? 'success' : 'failed',
      result.success
        ? null
        : operationPolicy.reconciliationRequired
          ? ticketOperation === undefined
            ? CANCEL_UNVERIFIED_MESSAGE
            : VOID_UNVERIFIED_LAST_ERROR
          : ticketOperation === undefined
            ? 'Cancelación rechazada por el proveedor.'
            : VOID_REJECTED_LAST_ERROR,
      operationPolicy,
      actorUserId,
      operationPolicy.reconciliationRequired
        ? undefined
        : result.success
          ? 'cancelled'
          : claim.priorStatus,
      voided === undefined
        ? {}
        : {
            result: {
              ...voidTag,
              voidOutcome: voided.outcome,
              ...(voided.voidedTickets === undefined
                ? {}
                : { voidedTickets: voided.voidedTickets }),
            },
          },
    );

    // Los documentos quedan como los dejó la anulación (VOIDED), con su evento de cambio.
    if (voided?.read !== undefined) {
      await this.recordFlightRead(tenantId, existing, voided.read, 'void', actorUserId);
    }
    const voidOutcome = voided === undefined ? {} : { voidOutcome: voided.outcome };

    if (result.success) {
      if (finalizedOrder?.status === 'cancelled') {
        await this.settleWalletHold(
          tenantId,
          id,
          existing.provider,
          actorUserId ?? existing.user_id,
        );
      }
      if (voided !== undefined) {
        await this.emitTicketsVoided(tenantId, existing, claim.operationId, actorUserId, voided);
      }
      return { result, order: finalizedOrder, ...voidOutcome };
    }

    return { result, ...voidOutcome };
  }

  /**
   * La relectura de la reserva después de una anulación que el proveedor contestó. Best-effort:
   * `undefined` si falla o si la reserva no aparece, y quien decide lo trata como "no se sabe".
   */
  private async readAfterVoid(
    tenantId: string,
    order: Pick<OrderRow, 'id' | 'provider'>,
    pnr: string,
    adapter: FlightProviderAdapter,
  ): Promise<OrderView | undefined> {
    try {
      const view = await adapter.retrieveForDisplay(pnr, { tenantId });
      return view.found ? view : undefined;
    } catch (error) {
      this.logger.warn(
        `orders.void.read_failed provider=${order.provider} order=${order.id} error=${error instanceof Error ? error.name.slice(0, 64) : 'UnknownError'}`,
      );
      return undefined;
    }
  }

  /**
   * `OrderTicketsVoided`, además del `OrderCancellationAttempted` de la misma operación. No rompe la
   * anulación, que ya ocurrió: si el evento no se guarda, queda el intento con su `ticketOperation`.
   */
  private async emitTicketsVoided(
    tenantId: string,
    order: OrderRow,
    operationId: string,
    actorUserId: string | undefined,
    voided: TicketVoidSettlement,
  ): Promise<void> {
    try {
      await this.audit.emit({
        eventType: ORDER_EVENTS.ticketsVoided,
        tenantId,
        actorUserId,
        aggregateType: 'order',
        aggregateId: order.id,
        payload: {
          provider: order.provider,
          operationId,
          ticketOperation: 'VOID',
          ...(voided.voidedTickets === undefined ? {} : { documents: voided.voidedTickets }),
          testContent: isTestContentOrder(order),
        },
      });
    } catch (error) {
      this.logger.warn(
        `orders.void.event_unsaved provider=${order.provider} order=${order.id} error=${error instanceof Error ? error.name.slice(0, 64) : 'UnknownError'}`,
      );
    }
  }

  /**
   * Una cancelación de vuelo o de auto confirmada por el proveedor libera la retención de cartera
   * de la orden, la del nodo y la de cada nivel de su red (0060), como el rechazo desde Carteras.
   * Antes sólo la liberaba ese rechazo. Best-effort: la cancelación ya ocurrió y no se deshace; si
   * la liberación falla o la retención está en conflicto, se escala y la retoma el rechazo.
   *
   * La reserva de un vuelo que liquida la red (SAB-10) la cierra igual (`create`) cuando el
   * proveedor no la hizo: la orden `failed` o `cancelled` libera, una `pending` la conserva. Se
   * cierra según el estado de la orden, nunca recalculando la red.
   */
  private async settleWalletHold(
    tenantId: string,
    orderId: string,
    provider: string,
    actorUserId: string,
    stage: 'cancel' | 'create' = 'cancel',
  ): Promise<void> {
    if (this.holds === undefined) return;
    let reason: 'portfolio-hold-state-conflict' | 'portfolio-hold-release-failed' | undefined;
    let failure: string | undefined;
    try {
      const outcome = await this.holds.settle(tenantId, orderId, actorUserId);
      if (outcome === 'conflict') reason = 'portfolio-hold-state-conflict';
    } catch (err) {
      reason = 'portfolio-hold-release-failed';
      failure = err instanceof Error ? err.name.slice(0, 64) : 'UnknownError';
    }
    if (reason === undefined) return;

    this.logger.warn(
      `orders.${stage}.hold_${reason === 'portfolio-hold-state-conflict' ? 'conflict' : 'release_failed'} provider=${provider} order=${orderId}${failure === undefined ? '' : ` error=${failure}`}`,
    );
    try {
      await this.audit.emit({
        eventType: ORDER_EVENTS.escalated,
        tenantId,
        actorUserId,
        aggregateType: 'order',
        aggregateId: orderId,
        payload: {
          provider,
          reason,
          queued: false,
          ...(failure === undefined ? {} : { errorName: failure }),
        },
      });
    } catch {
      // La cancelación ya está confirmada (o la reserva ya se cerró): que falte el aviso no la
      // vuelve un error.
      this.logger.warn(
        `orders.${stage}.hold_escalation_unsaved provider=${provider} order=${orderId}`,
      );
    }
  }

  /**
   * Antes de tomar el claim: el proveedor de la reserva se puede resolver con la cuenta con que se
   * hizo. Así el vendedor recibe el motivo real (409 si la cuenta ya no está disponible, 400 si el
   * proveedor no lo está) y no queda en el historial una cancelación fallida por algo que nunca salió
   * al proveedor. Las de hotel lo comprueban en su servicio; las de autos no pasan por el registry.
   */
  private async assertCancellable(
    tenantId: string,
    order: OrderRow,
    hotels: HotelOrderCancellationService | undefined,
  ): Promise<void> {
    if (hotels !== undefined) return hotels.assertCancellable(tenantId, order);
    if (this.isCarOrder(order)) return;
    await this.flightProviderForOrder(tenantId, order);
  }

  /** El servicio de cancelación de hoteles, si la orden es de un proveedor de hoteles. */
  private hotelCancellationsFor(
    order: Pick<OrderRow, 'provider'>,
  ): HotelOrderCancellationService | undefined {
    return this.hotelCancellations?.handles(order.provider) === true
      ? this.hotelCancellations
      : undefined;
  }

  /**
   * La cancelación de una orden de hotel (docs/tbo/09 PR-5.3; 04 §4.4). Mismo claim, misma
   * política y mismo `OrderCancellationAttempted` que la de vuelos; cambia qué queda de la orden:
   * una cancelación aceptada que el proveedor todavía procesa la deja `pending` ("Cancelación en
   * curso") con una lectura agendada que la cierra, y el seguimiento se escribe en la misma
   * transacción que cierra la operación.
   */
  private async runHotelCancel(
    hotels: HotelOrderCancellationService,
    tenantId: string,
    order: OrderRow,
    claim: CancellationClaim,
    actorUserId: string | undefined,
    purpose: CancelRequestPurpose,
  ): Promise<{ result: OrderCancelResult; order?: OrderRow }> {
    let attempt: HotelCancelAttempt;
    try {
      attempt = await hotels.send(tenantId, order, { purpose });
    } catch (err) {
      const failure = classifyCancelThrownFailure(err);
      const tracking = hotels.thrownTracking(failure, Date.now());
      const verifyScheduled = tracking.openCalendar !== undefined;
      await this.completeCancellationOperation(
        tenantId,
        order.id,
        claim,
        'failed',
        thrownCancelMessage(failure),
        failure,
        actorUserId,
        failure.reconciliationRequired ? undefined : claim.priorStatus,
        {
          result: { vertical: 'hotels', verifyScheduled },
          inTransaction: (trx) => hotels.writeTracking(trx, tenantId, order.id, tracking),
        },
      );
      await this.audit.emit({
        eventType: ORDER_EVENTS.cancelled,
        tenantId,
        actorUserId,
        aggregateType: 'order',
        aggregateId: order.id,
        payload: {
          provider: order.provider,
          vertical: 'hotels',
          success: false,
          threw: true,
          errorName: err instanceof Error ? err.name : 'UnknownError',
          outcome: failure.outcome,
          retryable: failure.retryable,
          reconciliationRequired: failure.reconciliationRequired,
        },
      });
      if (failure.reconciliationRequired) {
        await this.emitCancellationEscalation(tenantId, order.id, order.provider, actorUserId, {
          reason: failure.reason,
          threw: true,
          vertical: 'hotels',
          verifyScheduled,
        });
      }
      await hotels.afterThrow(tenantId, order, tracking, actorUserId ?? order.user_id);
      throw err;
    }

    const settled = hotels.settle(attempt, claim.priorStatus, Date.now());
    const { success } = settled.result;
    const finalized = await this.completeCancellationOperation(
      tenantId,
      order.id,
      claim,
      success ? 'success' : 'failed',
      success ? null : 'Cancelación rechazada por el proveedor.',
      success ? CANCEL_SUCCESS_POLICY : CANCEL_REJECTED_POLICY,
      actorUserId,
      settled.outcome.orderStatus,
      {
        result: settled.record,
        inTransaction: (trx) => hotels.writeTracking(trx, tenantId, order.id, settled.tracking),
      },
    );
    await this.audit.emit({
      eventType: ORDER_EVENTS.cancelled,
      tenantId,
      actorUserId,
      aggregateType: 'order',
      aggregateId: order.id,
      payload: { provider: order.provider, success, ...settled.record },
    });
    await hotels.afterSettled(tenantId, settled, actorUserId);
    return success ? { result: settled.result, order: finalized } : { result: settled.result };
  }

  /**
   * Un resultado ambiguo nunca se convierte en un retry. Queda en la cola humana con una señal
   * cerrada y sin copiar texto libre del proveedor al evento durable.
   */
  private async emitCancellationEscalation(
    tenantId: string,
    orderId: string,
    provider: string | undefined,
    actorUserId?: string,
    detail: Readonly<Record<string, unknown>> = {},
  ): Promise<void> {
    await this.audit.emit({
      eventType: ORDER_EVENTS.escalated,
      tenantId,
      actorUserId,
      aggregateType: 'order',
      aggregateId: orderId,
      payload: {
        provider: provider ?? null,
        reason: 'cancellation-unverified',
        retryForbidden: true,
        reconciliationRequired: true,
        ...detail,
      },
    });
  }

  /**
   * Cancela una reserva de auto contra AgentCars (no LATAM). `confirmationCode` = provider_order_id;
   * `lastName` sale del primer pasajero (DRIVER). Mapea el CancelResult del proveedor al
   * OrderCancelResult del dominio.
   */
  private async cancelAgentCarsOrder(
    tenantId: string,
    order: OrderRow,
    confirmationCode: string,
  ): Promise<OrderCancelResult> {
    const passengers = (order.passengers as { surname?: unknown }[] | null) ?? [];
    const surname = passengers[0]?.surname;
    const lastName = typeof surname === 'string' ? surname : '';
    const adapter = await this.agentCars.forTenant(tenantId);
    const res = await adapter.cancel({ lastName, confirmationCode });
    return {
      success: res.success,
      warnings: [],
      ...(res.success ? {} : { error: res.message ?? 'cancelación rechazada' }),
    };
  }

  /** Último intento durable: es la compuerta tanto del endpoint como de jobs antiguos. */
  private async latestCancelOperation(
    tenantId: string,
    orderId: string,
  ): Promise<
    { id: string; status: OrderOperationStatus; result: unknown; created_at: Date } | undefined
  > {
    return this.db.withTenant(tenantId, async (trx) => {
      const row = await trx
        .selectFrom('order_operations')
        .select(['id', 'status', 'result', 'created_at'])
        .where('order_id', '=', orderId)
        .where('type', '=', 'cancel')
        .orderBy('created_at', 'desc')
        .limit(1)
        .executeTakeFirst();
      return row as
        | { id: string; status: OrderOperationStatus; result: unknown; created_at: Date }
        | undefined;
    });
  }

  /**
   * Consume una autorización de retry de forma condicional. Desde este UPDATE y hasta que se
   * persista el nuevo intento, la operación queda UNVERIFIED/no-retryable. Así, si el proceso cae
   * o falla el INSERT posterior, ni otro worker ni el endpoint manual pueden reutilizar el permiso
   * viejo para enviar un segundo write.
   */
  private async claimCancelRetry(
    tenantId: string,
    operationId: string,
    order: OrderRow,
  ): Promise<CancellationClaim | undefined> {
    const hotels = this.hotelCancellationsFor(order);
    try {
      return await this.db.withTenant(tenantId, async (trx) => {
        const claimed = await trx
          .updateTable('order_operations')
          .set({
            status: 'pending' as OrderOperationStatus,
            last_error: null,
            result: JSON.stringify({
              status: 'pending',
              ...CANCEL_UNVERIFIED_POLICY,
              priorOrderStatus: order.status,
            }),
          })
          .where('id', '=', operationId)
          .where('status', '=', 'failed')
          .returning('id')
          .executeTakeFirst();
        if (!claimed) return undefined;

        const claimedOrder = await trx
          .updateTable('orders')
          .set({ status: 'pending' as OrderStatus })
          .where('id', '=', order.id)
          .where('status', '=', order.status)
          .returning('id')
          .executeTakeFirst();
        if (!claimedOrder) {
          throw new ConflictException(
            'La reserva cambió antes de adquirir el claim de reintento de cancelación.',
          );
        }
        await this.assertNoPendingProviderWrite(trx, order.id);
        await hotels?.markRequested(trx, tenantId, order.id);
        return { operationId, priorStatus: order.status };
      });
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      if (uniqueViolationConstraint(error) === PENDING_CANCEL_CONSTRAINT) {
        throw new ConflictException('Otra ejecución ya tomó la cancelación pendiente.');
      }
      throw error;
    }
  }

  /**
   * Sólo encola cuando la evidencia dice que el write NO empezó (p.ej. falló el get/check previo).
   * Un timeout del endpoint de cancelación se registra como UNVERIFIED y nunca llega a BullMQ.
   * Lo llaman sólo los endpoints: una persona espera, y en hoteles la lectura previa al Cancel sale
   * por el cupo de ventas en vez del de fondo (04 §14.3).
   *
   * Una anulación de tiquetes NUNCA se encola: la ventana de la aerolínea corre, y un reintento que
   * la cruce deja de ser una anulación gratis (docs/sabre/06 §5.3). Se vuelve a pedir desde Reservas,
   * con una consulta nueva de las condiciones.
   */
  private async attemptCancelAndMaybeQueue(
    tenantId: string,
    id: string,
    pnr: string,
    claim: CancellationClaim,
    actorUserId?: string,
    ticketOperation?: TicketOperation,
  ): Promise<CancelRun> {
    try {
      return await this.runCancel(
        tenantId,
        id,
        pnr,
        claim,
        actorUserId,
        undefined,
        'interactive',
        ticketOperation,
      );
    } catch (err) {
      const policy = classifyCancelThrownFailure(err);
      if (ticketOperation !== undefined) throw voidFailure(err, policy);
      if (policy.retryable) {
        await this.queue.enqueueCancelRetry({
          tenantId,
          orderId: id,
          operationId: claim.operationId,
          type: 'cancel',
        });
        throw err;
      }
      throw new ConflictException(
        policy.reconciliationRequired
          ? 'El proveedor no confirmó si la cancelación se aplicó. No la reintentes: primero hay que consultar y conciliar la reserva.'
          : 'La cancelación fue rechazada de forma definitiva y no se reintentará automáticamente.',
      );
    }
  }

  /**
   * Cancelación desde la API. Un intento anterior fallido se continúa por el endpoint de retry,
   * que valida su política durable; el endpoint principal nunca sirve como segundo write ciego.
   *
   * `ticketOperation` es la única forma de cancelar una reserva emitida (SAB-09). Una anulación
   * nueva puede seguir a un intento anterior que falló sin dejar nada que conciliar: viene con su
   * propia consulta de las condiciones y su propio claim. Uno pendiente o en duda la bloquea igual.
   */
  async cancelOrder(
    tenantId: string,
    id: string,
    pnr: string,
    actorUserId?: string,
    options: { readonly ticketOperation?: TicketOperation } = {},
  ): Promise<CancelRun> {
    const { ticketOperation } = options;
    const startedAt = Date.now();
    const current = await this.findById(tenantId, id);
    if (!current?.provider_order_id) {
      throw new NotFoundException('La reserva no existe o no tiene localizador.');
    }
    if (current.status === 'cancelled') {
      throw new ConflictException('La reserva ya está cancelada.');
    }
    this.assertGenericCancellationAllowed(current, ticketOperation);
    const hotels = this.hotelCancellationsFor(current);
    if (ticketOperation !== undefined && (hotels !== undefined || this.isCarOrder(current))) {
      throw new BadRequestException(TICKET_VOID_MESSAGES.unsupported);
    }

    const previous = await this.latestCancelOperation(tenantId, id);
    if (previous) {
      const policy = persistedCancelRetryPolicy(previous.result);
      if (previous.status === 'success' || policy.outcome === 'SUCCEEDED') {
        throw new ConflictException('La reserva ya registra una cancelación exitosa.');
      }
      if (
        previous.status === 'failed' &&
        (ticketOperation === undefined || policy.reconciliationRequired)
      ) {
        throw new ConflictException(
          policy.reconciliationRequired
            ? 'La cancelación anterior quedó sin verificar. No se puede enviar otra cancelación hasta conciliar el estado con el proveedor.'
            : policy.retryable
              ? 'La cancelación anterior sólo puede continuarse desde su operación de reintento.'
              : 'La cancelación anterior no es reintentable. Revisa el motivo antes de continuar.',
        );
      }
      if (previous.status === 'pending') {
        throw new ConflictException(
          'Ya hay una cancelación pendiente. Hay que consultar y conciliar antes de reenviar el write.',
        );
      }
    }
    await this.assertCancellable(tenantId, current, hotels);
    const claim = await this.beginCancellationOperation(
      tenantId,
      current,
      actorUserId,
      ticketOperation,
    );
    const work = this.attemptCancelAndMaybeQueue(
      tenantId,
      id,
      pnr,
      claim,
      actorUserId,
      ticketOperation,
    );
    if (hotels === undefined) return work;
    // Un fallo previo al envío ya quedó en la cola de reintentos: el vendedor tiene que leer que
    // no salió y que se reintenta, no el error del proveedor (que la web muestra como "no sabemos
    // si se envió").
    const hotelWork = work.catch((err: unknown) => {
      if (classifyCancelThrownFailure(err).retryable) {
        throw new ConflictException(HOTEL_CANCEL_QUEUED_MESSAGE);
      }
      throw err;
    });
    return this.hotelCancelWithinBudget(hotels, current, startedAt, hotelWork);
  }

  /**
   * Las condiciones de los tiquetes emitidos, leídas en vivo del proveedor con la cuenta de la
   * reserva (SAB-09). Es una lectura: no cambia nada y no se guarda, porque la ventana de anulación
   * cambia con el reloj. `row` es la fila que el controlador ya leyó con el tenant fijado.
   */
  async checkTickets(
    tenantId: string,
    row: FlightOrderAccountRef & Pick<OrderRow, 'provider_order_id'>,
  ): Promise<TicketCheckResult> {
    return this.ticketCheckOf(tenantId, row, 'ticketCheck');
  }

  /**
   * Anula los tiquetes de una reserva emitida y la deja cancelada (SAB-09).
   *
   *  1. Consulta en vivo las condiciones: si el proveedor no dice que se puede anular sin costo, 409
   *     sin tocar nada.
   *  2. La cancelación durable de siempre con `ticketOperation: 'VOID'`: claim (0037), eventos y la
   *     liberación de la retención de cartera. El adapter vuelve a comprobar justo antes de mandar.
   *  3. El desenlace para el vendedor: anulada, o en conciliación (a medias o sin confirmar). Un
   *     rechazo con la reserva intacta es un 409.
   */
  async voidTickets(
    tenantId: string,
    row: OrderRow,
    actorUserId: string,
  ): Promise<TicketVoidReply> {
    if (!row.provider_order_id) throw new NotFoundException(TICKET_VOID_MESSAGES.notFound);
    if (row.status !== 'ticketed') throw new ConflictException(TICKET_VOID_MESSAGES.notTicketed);
    const check = await this.ticketCheckOf(tenantId, row, 'void');
    if (ticketVoidAvailability(check, new Date()).status !== 'available') {
      throw new TicketVoidNotAvailableError();
    }

    const run = await this.cancelOrder(tenantId, row.id, row.provider_order_id, actorUserId, {
      ticketOperation: 'VOID',
    });
    if (run.voidOutcome === 'VOIDED') {
      return {
        outcome: 'VOIDED',
        message: TICKET_VOID_MESSAGES.voided,
        orderStatus: run.order?.status ?? 'cancelled',
      };
    }
    if (run.voidOutcome === 'REJECTED') {
      throw new ConflictException(ticketVoidRefusal('rejected'));
    }
    // A medias, sin confirmar o sin desenlace conocido: se concilia y no se repite.
    return {
      outcome: run.voidOutcome === 'PARTIAL' ? 'PARTIAL' : 'UNVERIFIED',
      message: TICKET_VOID_MESSAGES.unverified,
      orderStatus: 'pending',
    };
  }

  /**
   * La comprobación de los tiquetes con la cuenta de la reserva, si el proveedor declara la
   * capacidad que se pide y sabe hacerla. Sin eso, 400 sin llamar a nadie.
   */
  private async ticketCheckOf(
    tenantId: string,
    row: FlightOrderAccountRef & Pick<OrderRow, 'provider_order_id'>,
    capability: 'ticketCheck' | 'void',
  ): Promise<TicketCheckResult> {
    if (!row.provider_order_id) throw new NotFoundException(TICKET_VOID_MESSAGES.notFound);
    // Post-venta: sale con la cuenta de la reserva aunque la plataforma haya apagado el proveedor
    // para ventas nuevas. Anular es deshacer lo vendido, no vender.
    const { adapter, capabilities } = await this.flightProviderForOrder(tenantId, row);
    if (capabilities[capability] !== true || !supportsTicketing(adapter)) {
      throw new BadRequestException(
        `La operación no está disponible para reservas de proveedor '${row.provider}'.`,
      );
    }
    return adapter.checkTickets(row.provider_order_id, { tenantId });
  }

  /**
   * HARD-1: la petición que cancela una orden de hotel responde dentro de su presupuesto aunque el
   * proveedor tarde (lecturas con reintentos, un Cancel de 60 s, el cupo de la cuenta). Agotado,
   * la respuesta es "Cancelación en curso" y la cancelación sigue en el proceso con su mismo claim:
   * al terminar escribe la operación y agenda `verify-cancellation` como siempre, y si el proceso
   * muere con ella en vuelo, el barrido vence el claim y la agenda igual
   * (`StaleCancelClaimService`). Nunca se manda un segundo Cancel.
   */
  private async hotelCancelWithinBudget<T extends { result: OrderCancelResult }>(
    hotels: HotelOrderCancellationService,
    order: OrderRow,
    startedAt: number,
    work: Promise<T>,
  ): Promise<T | { result: OrderCancelResult }> {
    const done = await hotels.withinBudget(work, startedAt, {
      orderId: order.id,
      provider: order.provider,
    });
    return done.settled ? done.value : { result: hotels.stillRunning(order) };
  }

  /**
   * La penalidad estimada de cancelar una orden de hotel, para mostrarla antes de confirmar (RF-25;
   * D-TBO-26 A). `row` es la fila que el controlador ya leyó con el tenant fijado.
   */
  cancellationEstimate(
    row: Pick<OrderRow, 'provider' | 'selected_offer'>,
  ): HotelCancellationEstimate {
    const hotels = this.hotelCancellationsFor(row);
    if (hotels === undefined) {
      throw new BadRequestException(
        'La penalidad estimada sólo existe para reservas de hotel: el resto la informa el proveedor al cancelar.',
      );
    }
    return hotels.estimate(row);
  }

  /**
   * Reintento desde el worker. Jobs viejos o carreras contra un UNVERIFIED terminan sin write.
   * BullMQ sólo recibe de vuelta excepciones que siguen siendo pre-write y por tanto seguras.
   */
  async runCancelById(tenantId: string, orderId: string): Promise<void> {
    const order = await this.findById(tenantId, orderId);
    if (!order?.provider_order_id) return;
    if (order.status === 'cancelled') return;
    if (order.status === 'ticketed') return;
    const previous = await this.latestCancelOperation(tenantId, orderId);
    if (
      !previous ||
      previous.status !== 'failed' ||
      !persistedCancelRetryPolicy(previous.result).retryable ||
      // Una anulación no se reintenta sola: la ventana de la aerolínea corre (SAB-09).
      persistedTicketOperation(previous.result) !== undefined
    ) {
      return;
    }
    const claim = await this.claimCancelRetry(tenantId, previous.id, order);
    if (!claim) return;

    try {
      await this.runCancel(tenantId, orderId, order.provider_order_id, claim);
    } catch (err) {
      if (classifyCancelThrownFailure(err).retryable) throw err;
      // El intento alcanzó el write o dejó de ser reintentable: runCancel ya lo registró y, si
      // corresponde, lo escaló. Devolver cierra este job para que BullMQ no haga otro write.
    }
  }

  /**
   * Paso 2 del saga, reintentado desde el worker: la lectura de cierre que no se pudo hacer en
   * línea. Propaga el error transitorio para que BullMQ reintente.
   *
   * No es una consulta de cortesía: mientras esta lectura no ocurra, la creación **no está
   * cerrada** y no hay forma de modificar ni compensar la reserva.
   */
  async verifyCreationById(tenantId: string, orderId: string, actorUserId?: string): Promise<void> {
    const order = await this.findById(tenantId, orderId);
    if (!order?.provider_order_id) return;
    if (order.status === 'cancelled') return;
    if (order.status === 'ticketed') return;

    const provider = await this.flightProviderForOrder(tenantId, order);
    const view = await provider.adapter.retrieveForDisplay(order.provider_order_id, { tenantId });
    await this.recordFlightRead(tenantId, order, view, 'verify', actorUserId);

    await this.logOperation(tenantId, orderId, 'retrieve', 'success', null, actorUserId);
    await this.audit.emit({
      eventType: ORDER_EVENTS.verified,
      tenantId,
      actorUserId,
      aggregateType: 'order',
      aggregateId: orderId,
      payload: { provider: order.provider, deferred: true, ...verificationSummary(view) },
    });

    // La reserva del proveedor manda sobre lo que creíamos: si la relectura dice que no existe,
    // dejarla en `confirmed` es sostener una reserva que no está.
    // Sólo sobre la `confirmed` que se leyó y sin una operación en curso: mientras el proveedor
    // contestaba, el vendedor pudo cancelar (por eso «no existe») o emitir, y bajarla a `pending`
    // revivía una cancelada o devolvía a `held` la retención de una emitida.
    if (!view.found && order.status === 'confirmed') {
      const moved = await this.db.withTenant(tenantId, async (trx) => {
        const inFlight = await trx
          .selectFrom('order_operations')
          .select('id')
          .where('order_id', '=', orderId)
          .where('status', '=', 'pending')
          .executeTakeFirst();
        if (inFlight) return false;
        const row = await trx
          .updateTable('orders')
          .set({ status: 'pending' as OrderStatus })
          .where('id', '=', orderId)
          .where('status', '=', 'confirmed')
          .returning('id')
          .executeTakeFirst();
        return row !== undefined;
      });
      if (moved) {
        await this.audit.emit({
          eventType: ORDER_EVENTS.escalated,
          tenantId,
          actorUserId,
          aggregateType: 'order',
          aggregateId: orderId,
          payload: { provider: order.provider, reason: 'verified-not-found' },
        });
      }
    }
  }

  /**
   * Paso 3 del saga desde el worker: compensación SELECTIVA por `itemId`.
   *
   * Los ids vienen en el job y no se recalculan aquí a propósito: son los que el proveedor
   * declaró cancelables en el momento de la creación, y volver a derivarlos horas después contra
   * un estado que ya cambió es como se cancela lo que sí estaba bien. Una lista vacía no
   * degrada a "cancelar todo": no hace nada, porque un `cancelAll` ciego en un éxito parcial
   * cancela también lo que quedó confirmado.
   */
  async runCompensation(
    tenantId: string,
    orderId: string,
    cancellableItemIds: readonly string[],
    actorUserId?: string,
  ): Promise<void> {
    if (cancellableItemIds.length === 0) return;
    const order = await this.findById(tenantId, orderId);
    if (!order?.provider_order_id) return;
    if (order.status === 'cancelled') return;
    // Una reserva de hotel no tiene ítems que compensar por separado: se cancela entera o nada.
    if (this.hotelCancellationsFor(order) !== undefined) return;

    const previous = await this.latestCancelOperation(tenantId, orderId);
    let claim: CancellationClaim | undefined;
    if (!previous) {
      claim = await this.beginCancellationOperation(tenantId, order, actorUserId);
    } else if (
      previous.status === 'failed' &&
      persistedCancelRetryPolicy(previous.result).retryable
    ) {
      claim = await this.claimCancelRetry(tenantId, previous.id, order);
    }
    if (!claim) return;

    try {
      await this.runCancel(
        tenantId,
        orderId,
        order.provider_order_id,
        claim,
        actorUserId,
        cancellableItemIds,
      );
    } catch (error) {
      const policy = classifyCancelThrownFailure(error);
      if (policy.retryable) throw error;
      if (policy.reconciliationRequired) {
        await this.emitCancellationEscalation(tenantId, orderId, order.provider, actorUserId, {
          reason: 'compensation-unverified',
        });
      }
      // Nunca devolver un error no reintentable a BullMQ: sus `attempts: 5` convertirían un
      // resultado ambiguo en hasta cuatro writes selectivos adicionales.
    }
  }

  /**
   * Los servicios que se le pueden agregar a la reserva. Un proveedor con el puerto de ancillares
   * (capacidad `addServices`) devuelve su catálogo con lo ya agregado (SAB-20); el resto, el listado
   * de equipaje de siempre.
   */
  async listServices(
    tenantId: string,
    row: OrderRow,
  ): Promise<ServiceListResult | PublicServicesCatalog> {
    if (this.services?.handles(row) === true) return this.services.catalog(tenantId, row);
    const passengers = (row.passengers as { paxId: string; paxType: string }[]) ?? [];
    const { adapter } = await this.flightProviderForOrder(tenantId, row);
    return adapter.listServices(
      { orderId: row.provider_order_id!, passengers, itemType: 'BAGGAGE' },
      { tenantId },
    );
  }

  async reshopOrder(
    tenantId: string,
    row: OrderRow,
    body: OrderReshopRequest,
    actorUserId?: string,
  ): Promise<OrderReshopResult> {
    const orderId = row.id;
    const { adapter } = await this.flightProviderForOrder(tenantId, row);
    let result: OrderReshopResult;
    try {
      result = await adapter.reshopWithTickets(body, { tenantId });
    } catch (err) {
      await this.logOperation(
        tenantId,
        orderId,
        'reshop',
        'failed',
        (err as Error).message,
        actorUserId,
      );
      throw err;
    }
    await this.logOperation(
      tenantId,
      orderId,
      'reshop',
      result.success ? 'success' : 'failed',
      result.success ? null : (result.error ?? 'reshop rechazado'),
      actorUserId,
    );
    return result;
  }

  /** Inserta un registro durable de una operación de post-venta (trazabilidad + reintento). */
  private async logOperation(
    tenantId: string,
    orderId: string,
    type: OrderOperationType,
    status: OrderOperationStatus,
    lastError: string | null,
    actorUserId?: string,
    retryPolicy?: CancelRetryPolicy,
  ): Promise<void> {
    try {
      await this.db.withTenant(tenantId, async (trx) => {
        await trx
          .insertInto('order_operations')
          .values({
            tenant_id: tenantId,
            order_id: orderId,
            type,
            status,
            last_error: lastError,
            result: JSON.stringify({ status, ...retryPolicy }),
            actor_user_id: actorUserId ?? null,
          })
          .execute();
      });
    } catch (error) {
      // Cancel usa begin/completeCancellationOperation y no debe llegar a este helper. Este guard
      // conserva el fail-closed si una regresión futura intentara registrar el write por aquí.
      if (type === 'cancel') throw error;
      // El resto de operaciones conserva el comportamiento best-effort histórico.
    }
  }

  /** Historial de operaciones de post-venta de una orden (más reciente primero). */
  async listOperations(tenantId: string, orderId: string): Promise<OrderOperationRow[]> {
    return this.db.withTenant(tenantId, async (trx) => {
      const rows = await trx
        .selectFrom('order_operations')
        .select(['id', 'type', 'status', 'attempts', 'last_error', 'result', 'created_at'])
        .where('order_id', '=', orderId)
        .orderBy('created_at', 'desc')
        .execute();
      return rows.map((row) => {
        const base = {
          id: row.id,
          type: row.type,
          status: row.status,
          attempts: row.attempts,
          last_error: row.last_error,
          created_at: row.created_at,
        };
        if (row.type === 'issue') {
          // La emisión: fallida sin emitir se puede volver a pedir (desde Reservas, no desde aquí);
          // en duda, se concilia y nunca se reemite.
          return {
            ...base,
            ...issueOperationPolicy(row.status, row.result),
            outcome: null,
          } as unknown as OrderOperationRow;
        }
        if (row.type === 'add-services' || row.type === 'remove-services') {
          // Un cambio de servicios no se reintenta desde el historial: se vuelve a pedir con el
          // catálogo de ahora. En duda, se concilia y nunca se repite.
          return {
            ...base,
            ...servicesOperationPolicy(row.status, row.result),
            outcome: null,
          } as unknown as OrderOperationRow;
        }
        if (row.type === 'modify') {
          // Datos de pasajeros (SAB-25): no se reintenta desde el historial —se vuelve a pedir desde
          // la reserva, con una lectura nueva—. En duda, alguien mira la reserva.
          return {
            ...base,
            ...travelersOperationPolicy(row.status, row.result),
            outcome: null,
          } as unknown as OrderOperationRow;
        }
        if (row.type !== 'cancel') {
          return {
            ...base,
            retryable: false,
            outcome: null,
            reconciliationRequired: false,
          } as unknown as OrderOperationRow;
        }
        const policy =
          row.status === 'success' ? CANCEL_SUCCESS_POLICY : persistedCancelRetryPolicy(row.result);
        // Una anulación no se reintenta desde el historial: se vuelve a pedir con una consulta nueva
        // de las condiciones de los tiquetes.
        const ticketOperation = persistedTicketOperation(row.result);
        return {
          ...base,
          retryable: row.status === 'failed' && policy.retryable && ticketOperation === undefined,
          outcome: policy.outcome,
          reconciliationRequired: policy.reconciliationRequired,
          ...(ticketOperation === undefined ? {} : { ticketOperation }),
        } as unknown as OrderOperationRow;
      });
    });
  }

  /**
   * Reintenta una operación fallida. Hoy soporta 'cancel' (re-ejecuta el void con el PNR de la
   * orden). Para 'pay' no aplica (no guardamos datos de tarjeta por PCI).
   */
  async retryOperation(
    tenantId: string,
    orderId: string,
    opId: string,
    actorUserId?: string,
  ): Promise<{ result: OrderCancelResult }> {
    const startedAt = Date.now();
    const op = await this.db.withTenant(tenantId, async (trx) =>
      trx
        .selectFrom('order_operations')
        .select(['type', 'status', 'result'])
        .where('id', '=', opId)
        .where('order_id', '=', orderId)
        .executeTakeFirst(),
    );
    if (!op) throw new NotFoundException('La operación no existe.');
    if (op.type !== 'cancel') {
      throw new BadRequestException('Sólo las cancelaciones se pueden reintentar automáticamente.');
    }
    if (op.status !== 'failed') {
      throw new ConflictException('Sólo se puede reintentar una cancelación fallida.');
    }
    if (persistedTicketOperation(op.result) !== undefined) {
      throw new ConflictException(TICKET_VOID_MESSAGES.noRetry);
    }
    const policy = persistedCancelRetryPolicy(op.result);
    if (!policy.retryable) {
      throw new ConflictException(
        policy.reconciliationRequired
          ? 'La cancelación quedó sin verificar. Hay que conciliarla con el proveedor; está prohibido reenviar el write.'
          : 'Esta cancelación no es reintentable.',
      );
    }

    const latest = await this.latestCancelOperation(tenantId, orderId);
    if (!latest || latest.id !== opId) {
      throw new ConflictException(
        'Esta operación ya no es el último intento de cancelación y no se puede reejecutar.',
      );
    }
    const order = await this.findById(tenantId, orderId);
    if (!order?.provider_order_id) {
      throw new NotFoundException('La reserva no existe o no tiene localizador.');
    }
    if (order.status === 'cancelled') {
      throw new ConflictException('La reserva ya está cancelada.');
    }
    this.assertGenericCancellationAllowed(order);
    const hotels = this.hotelCancellationsFor(order);
    await this.assertCancellable(tenantId, order, hotels);
    const claim = await this.claimCancelRetry(tenantId, opId, order);
    if (!claim) {
      throw new ConflictException('Otra ejecución ya tomó esta operación de cancelación.');
    }
    const work = this.attemptCancelAndMaybeQueue(
      tenantId,
      orderId,
      order.provider_order_id,
      claim,
      actorUserId,
    );
    const { result } = await (hotels === undefined
      ? work
      : this.hotelCancelWithinBudget(hotels, order, startedAt, work));
    return { result };
  }

  /**
   * Una reserva emitida sólo se cancela diciendo qué pasa con sus tiquetes (`ticketOperation`): la
   * cancelación genérica eliminaría la reserva y dejaría los tiquetes emitidos, cobrados por BSP. Y
   * al revés: anular tiquetes sólo tiene sentido en una reserva emitida.
   */
  private assertGenericCancellationAllowed(
    order: Pick<OrderRow, 'status'>,
    ticketOperation?: TicketOperation,
  ): void {
    if (order.status === 'ticketed' && ticketOperation === undefined) {
      throw new BadRequestException(TICKET_VOID_MESSAGES.ticketedCancel);
    }
    if (ticketOperation !== undefined && order.status !== 'ticketed') {
      throw new ConflictException(TICKET_VOID_MESSAGES.notTicketed);
    }
  }

  /**
   * Le pide al proveedor que mande al pagador un enlace para pagar la reserva en su sitio (LATAM:
   * `/order/change/send/payment/link`). La tarjeta nunca pasa por la plataforma. La orden sigue
   * `confirmed`: la relectura la pasa a `ticketed` cuando el proveedor cierra el pago.
   *
   * La habilitación de la forma de pago la valida el controlador (gobierno, 0089).
   */
  async sendPaymentLink(
    tenantId: string,
    row: OrderRow,
    email: string,
    actorUserId?: string,
  ): Promise<PaymentLinkResult> {
    const { adapter } = await this.flightProviderForOrder(tenantId, row);
    if (typeof adapter.sendPaymentLink !== 'function') {
      throw new BadRequestException(
        `El proveedor '${row.provider}' no ofrece enlace de pago para sus reservas.`,
      );
    }
    let result: PaymentLinkResult;
    try {
      result = await adapter.sendPaymentLink(
        { orderId: row.provider_order_id!, email },
        { tenantId },
      );
    } catch (err) {
      await this.logOperation(
        tenantId,
        row.id,
        'payment-link',
        'failed',
        (err as Error).message,
        actorUserId,
      );
      throw err;
    }
    await this.logOperation(
      tenantId,
      row.id,
      'payment-link',
      result.success ? 'success' : 'failed',
      result.success ? null : (result.error ?? 'el proveedor no envió el enlace'),
      actorUserId,
    );
    if (result.success) {
      // Sin el correo en el evento: es dato personal del pagador. Basta con saber que se envió.
      await this.audit.emit({
        eventType: 'OrderPaymentLinkSent',
        tenantId,
        actorUserId: actorUserId ?? null,
        aggregateType: 'order',
        aggregateId: row.id,
        payload: { provider: row.provider },
      });
    }
    return result;
  }

  /**
   * Paga una reserva aérea ya hecha (LATAM: efectivo, GOV o tarjeta).
   *
   * El monto y la moneda los pone el servidor, nunca el navegador: es el total del PROVEEDOR que la
   * orden guardó (`selected_offer.total`), en unidades mayores. El panel mandaba `total_amount`
   * —en centavos y con los márgenes de la red— y LATAM recibía 100 veces el precio de venta.
   *
   * Un pago que no contesta (timeout, 5xx) puede haberse cobrado: queda registrado `UNVERIFIED` y
   * bloquea otro intento por PAY_IN_DOUBT_MINUTES, igual que un pago que LATAM deja «en proceso».
   * El `pending` dura sólo lo que dura la llamada: los barridos leen `pending` como operación en
   * curso, y un pago dudoso no debe frenar la relectura que justamente dice si se cobró.
   */
  async payOrder(
    tenantId: string,
    id: string,
    row: OrderRow,
    payment: PaymentInfo,
    actorUserId?: string,
  ): Promise<OrderPayResult> {
    const contactInfo = (row.contact_info as BookingContactInfo) ?? {
      email: '',
      phone: '',
    };
    const passengers = (row.passengers as { paxId: string; paxType: string }[]) ?? [];
    const due = providerAmountDue(row.selected_offer);
    if (!due) {
      throw new BadRequestException(
        'La reserva no guarda el precio del proveedor, así que no se puede pagar desde aquí. Actualiza la reserva o págala con el enlace de pago.',
      );
    }

    const { adapter } = await this.flightProviderForOrder(tenantId, row);
    const operationId = await this.claimPayment(tenantId, id, actorUserId);
    let result: OrderPayResult;
    try {
      result = await adapter.payOrder(
        {
          orderId: row.provider_order_id!,
          payment: { ...payment, amount: due.amount, currency: due.currency },
          contactInfo,
          passengers,
        },
        { tenantId },
      );
    } catch (err) {
      const sent = (err as { sentToProvider?: unknown }).sentToProvider !== false;
      await this.settlePayment(
        tenantId,
        operationId,
        'failed',
        (err as Error).message,
        sent ? 'UNVERIFIED' : 'NOT_SENT',
      );
      if (!sent) throw err;
      throw new ConflictException(PAY_IN_DOUBT_MESSAGE);
    }

    // Pagada es sólo la que vuelve emitida. LATAM contesta `OPENED` («el pago sigue en proceso») y
    // el ACL lo lee como `confirmed`: tomarlo por pagado dejaba ofrecer «Pagar» otra vez.
    const inProcess = result.success && result.status !== 'ticketed';
    await this.settlePayment(
      tenantId,
      operationId,
      result.success ? 'success' : 'failed',
      result.success ? null : (result.error ?? 'pago rechazado'),
      !result.success ? 'REJECTED' : inProcess ? 'IN_PROCESS' : 'PAID',
    );

    if (result.success && !inProcess) {
      // Sólo un estado de la plataforma entra en `orders.status`. El de LATAM llegaba tal cual
      // (`CLOSED`) y una orden emitida quedaba, para todo lo demás, «sin emitir».
      const status: OrderStatus = 'ticketed';
      await this.db.withTenant(tenantId, async (trx) => {
        // Sólo sobre la confirmada que se pagó: nunca revive una cancelada ni baja una emitida.
        await trx
          .updateTable('orders')
          .set({ status })
          .where('id', '=', id)
          .where('status', '=', 'confirmed')
          .execute();
      });
    }

    return result;
  }

  /**
   * Reserva el intento de pago: un `pending` que nadie más puede abrir. Uno reciente sin confirmar
   * (o «en proceso») bloquea: otro clic, u otra pestaña, cobraría dos veces. Uno viejo se da por
   * vencido para que la reserva no quede sin poder pagarse para siempre.
   */
  private async claimPayment(
    tenantId: string,
    orderId: string,
    actorUserId?: string,
  ): Promise<string> {
    return this.db.withTenant(tenantId, async (trx) => {
      const previous = await trx
        .selectFrom('order_operations')
        .select(['id', 'status', 'result', 'created_at'])
        .where('order_id', '=', orderId)
        .where('type', '=', 'pay')
        .orderBy('created_at', 'desc')
        .limit(1)
        .executeTakeFirst();
      if (previous) {
        const ageMs = Date.now() - new Date(previous.created_at as unknown as Date).getTime();
        const recent = ageMs < PAY_IN_DOUBT_MINUTES * 60_000;
        const outcome = payOutcomeOf(previous.result);
        if (recent && (previous.status === 'pending' || PAY_IN_DOUBT.has(outcome))) {
          throw new ConflictException(PAY_IN_DOUBT_MESSAGE);
        }
        if (previous.status === 'pending') {
          // Un intento que murió a mitad de la llamada (el proceso se reinició): no bloquea para
          // siempre ni frena los barridos que leen `pending` como «operación en curso».
          await trx
            .updateTable('order_operations')
            .set({
              status: 'failed',
              last_error: 'pago sin respuesta, vencido',
              result: JSON.stringify({ status: 'failed', outcome: 'UNVERIFIED' }),
            })
            .where('id', '=', previous.id)
            .where('status', '=', 'pending')
            .execute();
        }
      }
      try {
        const op = await trx
          .insertInto('order_operations')
          .values({
            tenant_id: tenantId,
            order_id: orderId,
            type: 'pay',
            status: 'pending',
            last_error: null,
            result: JSON.stringify({ status: 'pending' }),
            actor_user_id: actorUserId ?? null,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        return op.id;
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw new ConflictException(PAY_IN_DOUBT_MESSAGE);
        }
        throw error;
      }
    });
  }

  private async settlePayment(
    tenantId: string,
    operationId: string,
    status: OrderOperationStatus,
    lastError: string | null,
    outcome: 'PAID' | 'IN_PROCESS' | 'REJECTED' | 'UNVERIFIED' | 'NOT_SENT',
  ): Promise<void> {
    await this.db.withTenant(tenantId, async (trx) => {
      await trx
        .updateTable('order_operations')
        .set({ status, last_error: lastError, result: JSON.stringify({ status, outcome }) })
        .where('id', '=', operationId)
        .execute();
    });
  }
}

/** Resultados de un pago que pudo cobrarse o se está cobrando: bloquean otro intento un rato. */
const PAY_IN_DOUBT: ReadonlySet<string> = new Set(['UNVERIFIED', 'IN_PROCESS']);

function payOutcomeOf(result: unknown): string {
  const parsed: unknown =
    typeof result === 'string'
      ? (() => {
          try {
            return JSON.parse(result) as unknown;
          } catch {
            return null;
          }
        })()
      : result;
  const outcome = (parsed as { outcome?: unknown } | null)?.outcome;
  return typeof outcome === 'string' ? outcome : '';
}

/**
 * La oferta y el total de venta que guarda una orden que el proveedor confirmó a otro precio (LATAM
 * 70K). El total del proveedor pasa a ser el nuevo —es el que se le paga— y el de venta se corre en
 * la misma diferencia: el margen de la red no cambia, el cliente paga lo que subió o bajó la tarifa.
 * Sin total nuevo, o en otra moneda, la orden guarda lo cotizado.
 */
export function repricedAtCreate(
  offer: CreateOrderDto['offer'],
  repricedTotal: { amountMinor: number; currency: string } | undefined,
): {
  offer: CreateOrderDto['offer'];
  totalAmountMinor: number;
  change?: { currency: string; fromMinor: number; toMinor: number };
} {
  const quotedSale = offer.pricing?.finalMinor ?? offer.total.amountMinor;
  if (
    repricedTotal === undefined ||
    repricedTotal.currency !== offer.total.currency ||
    repricedTotal.amountMinor === offer.total.amountMinor
  ) {
    return { offer, totalAmountMinor: quotedSale };
  }
  const delta = repricedTotal.amountMinor - offer.total.amountMinor;
  const sale = Math.max(0, quotedSale + delta);
  return {
    offer: {
      ...offer,
      total: { ...offer.total, amountMinor: repricedTotal.amountMinor },
      // El costo y el precio de venta se corren igual; el margen propio queda como estaba.
      ...(offer.pricing
        ? {
            pricing: {
              ...offer.pricing,
              costMinor: offer.pricing.costMinor + delta,
              finalMinor: sale,
            },
          }
        : {}),
    },
    totalAmountMinor: sale,
    change: {
      currency: repricedTotal.currency,
      fromMinor: offer.total.amountMinor,
      toMinor: repricedTotal.amountMinor,
    },
  };
}

/** Cuánto bloquea un pago sin confirmar antes de dejar intentar otra vez. */
export const PAY_IN_DOUBT_MINUTES = 15;

export const PAY_IN_DOUBT_MESSAGE =
  'Hay un pago de esta reserva que el proveedor todavía no confirma y puede haberse cobrado. Actualiza la reserva en unos minutos para ver si quedó pagada antes de intentar otra vez.';

/**
 * El total que cobra el proveedor, en unidades mayores como lo pide LATAM (`1160400.00`). Los ACL
 * guardan centavos (`amountMinor`) para toda moneda, también COP.
 */
export function providerAmountDue(
  selectedOffer: unknown,
): { amount: number; currency: string } | null {
  const total = (selectedOffer as { total?: { amountMinor?: unknown; currency?: unknown } } | null)
    ?.total;
  const minor = total?.amountMinor;
  const currency = total?.currency;
  if (typeof minor !== 'number' || !Number.isInteger(minor) || minor <= 0) return null;
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return null;
  return { amount: Number((minor / 100).toFixed(2)), currency };
}

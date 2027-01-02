import { ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
  DespegarApiError,
  DespegarReservationNotFoundError,
  type BookRequest,
  type BookResult,
  type CancelPreview,
  type CancelReservationRequest,
  type CancelReservationResult,
  type CommissionUpdateRequest,
  type CommissionUpdateResult,
  type DespegarHotelsAdapter,
  type PriceJumpInfo,
  type SpecialRequestCatalogItem,
  type SpecialRequestResult,
  type PaymentModality,
  type PaymentOptionsQuery,
  type PrebookQuery,
  type PrebookResult,
  type RecoveryRequest,
  type RecoveryResult,
} from '@sales-travel/despegar-hotels';
import { GovernancePaymentsService } from '../governance/governance-payments.service.js';
import { HotelProviderRegistry } from '../providers/hotel-provider.registry.js';
import {
  supportsHotelPaymentOptions,
  supportsHotelPriceJumpRecovery,
  type HotelProviderAdapter,
  type HotelProviderCapability,
} from '../providers/hotel-provider.types.js';
import { DespegarHotelsProviderFactory } from '../providers-despegar/despegar-hotels.factory.js';
import {
  DESPEGAR_HOTELS_PROVIDER_CODE,
  DESPEGAR_PAYMENT_METHOD,
} from '../providers-despegar/despegar-hotel-provider.adapter.js';
import { CircuitBreakerService, type CallScope } from '../search/circuit-breaker.service.js';
import { DespegarReservationOwnership } from './despegar-reservation-ownership.js';
import { HotelProviderCapabilityError } from './hotel-provider-errors.js';

const CODE = DESPEGAR_HOTELS_PROVIDER_CODE;

/** `option_type` → código del catálogo de gobierno, o `undefined` si no lo conocemos. */
function paymentMethodOf(optionType: string): string | undefined {
  return (DESPEGAR_PAYMENT_METHOD as Readonly<Record<string, string | undefined>>)[optionType];
}

/** Qué tiene que saber hacer Despegar para servir cada ruta. */
type Requirement =
  | { readonly capability: HotelProviderCapability; readonly operation: string }
  | {
      readonly supports: (adapter: HotelProviderAdapter) => boolean;
      readonly operation: string;
    };

/** Lo que devolvió Despegar, o su rechazo, sin que el rechazo cuente como caída. */
type Answer<T> = { readonly value: T } | { readonly rejection: DespegarApiError };

/**
 * Un 4xx es Despegar RESPONDIENDO que no: tarifa vencida, reserva que no existe, datos que no
 * acepta, credencial o cupo de UNA cuenta. El circuito mide si Despegar está caído y es uno por
 * código para todos los tenants: si esto contara, cinco reintentos de un vendedor cortarían 30 s
 * la búsqueda de hoteles de toda la red. Sí cuentan la red (status 0), los 5xx y lo que no es de
 * Despegar. Es el criterio de 06 §5.6. El breaker ya lee el efecto que declara cada error
 * (`failure.circuit`, PR-0.6), pero `DespegarApiError` no lo trae y el ACL de Despegar no se toca:
 * por eso el rechazo se sigue apartando acá.
 */
function isRejection(err: unknown): err is DespegarApiError {
  return err instanceof DespegarApiError && err.status >= 400 && err.status < 500;
}

/**
 * Las rutas de reserva de `/hotels` que todavía hablan los DTOs de Despegar: prebook por
 * `choiceId`, medios de pago, book con token de checkout alojado, lectura, cancelación y salto de
 * precio.
 *
 * Son el flujo actual de Despegar y siguen como están hasta que la reserva de hoteles pase a
 * órdenes con el contrato neutral (PR-4.x). Lo que cambia es cómo se llega a Despegar:
 *
 * - por el registry: si Despegar no está habilitado para el tenant con las mismas reglas que la
 *   búsqueda (cuenta propia, heredada o fallback de plataforma), la ruta responde 400 en vez de
 *   salir con las credenciales de la plataforma; y si la plataforma lo apagó para el tenant, las
 *   rutas de venta responden 400 y las de post-venta siguen;
 * - por capacidad: lectura y cancelación, según lo que declara el factory; medios de pago y salto
 *   de precio, según los puertos opcionales que implementa su adapter;
 * - por el circuito, como la búsqueda: `PROVIDERS_DISABLED=despegar-hotels` apaga también la
 *   reserva y un Despegar caído falla al instante. Sus rechazos (4xx) no abren el circuito:
 *   ver {@link isRejection}. `despegar-hotels:ventas` frena prebook, medios de pago, book y salto
 *   de precio, pero deja leer y cancelar lo ya vendido: esas dos rutas son post-venta.
 *
 * Pedido y respuesta de cada llamada pasan intactos, como antes.
 *
 * **Propiedad** (QA-H-30, 0103): las rutas con id de reserva sólo atienden una reserva del tenant,
 * la de una orden suya o la que hizo por el Book directo (que se anota en
 * `despegar_direct_reservations`). Cualquier otra responde 404 sin llegar a Despegar: con la cuenta
 * del consolidador compartida, el id solo no prueba de quién es la reserva.
 */
@Injectable()
export class DespegarHotelReservationsService {
  constructor(
    private readonly registry: HotelProviderRegistry,
    private readonly factory: DespegarHotelsProviderFactory,
    private readonly breaker: CircuitBreakerService,
    private readonly ownership: DespegarReservationOwnership,
    /** Gobierno de formas de pago (0089). En la app siempre está. */
    @Optional() private readonly governance?: GovernancePaymentsService,
  ) {}

  prebook(tenantId: string, q: PrebookQuery): Promise<PrebookResult> {
    return this.call(tenantId, 'sales', undefined, (acl) => acl.prebook(q));
  }

  /**
   * Los medios de pago de Despegar para el prebook, sin los que el gobierno apagó para el tenant: la
   * pantalla no ofrece lo que el Book va a rechazar.
   */
  async getPaymentOptions(tenantId: string, q: PaymentOptionsQuery): Promise<PaymentModality[]> {
    const modalities = await this.call(
      tenantId,
      'sales',
      { supports: supportsHotelPaymentOptions, operation: 'medios de pago por prebook' },
      (acl) => acl.getPaymentOptions(q),
    );
    if (this.governance === undefined) return modalities;
    const out: PaymentModality[] = [];
    for (const m of modalities) {
      const options = [];
      for (const o of m.options) {
        const method = paymentMethodOf(o.optionType);
        // Un tipo que no conocemos no se puede reservar por acá (el borde lo rechaza): no se ofrece.
        if (method !== undefined && (await this.governance.isEnabled(tenantId, CODE, method))) {
          options.push(o);
        }
      }
      if (options.length > 0) out.push({ ...m, options });
    }
    return out;
  }

  async book(tenantId: string, req: BookRequest, userId?: string): Promise<BookResult> {
    await this.assertPaymentEnabled(tenantId, req.payment.optionType);
    const result = await this.call(tenantId, 'sales', undefined, (acl) => acl.book(req));
    if (result.reservationId) await this.ownership.record(tenantId, result.reservationId, userId);
    return result;
  }

  async getReservation(tenantId: string, reservationId: string): Promise<BookResult> {
    await this.assertOwned(tenantId, reservationId);
    return this.call(
      tenantId,
      'post-sale',
      { capability: 'retrieve', operation: 'la consulta de reservas' },
      (acl) => acl.getReservation(reservationId),
    );
  }

  async cancelReservation(
    tenantId: string,
    req: CancelReservationRequest,
  ): Promise<CancelReservationResult> {
    await this.assertOwned(tenantId, req.reservationId);
    // La reserva de una orden se cancela por la orden: es la que libera la cartera, cierra el
    // seguimiento y deja el rastro. Cancelarla aquí dejaba la orden «confirmada» con el saldo
    // tomado y el hotel cancelado en Despegar.
    if ((await this.ownership.orderOf(tenantId, req.reservationId)) !== undefined) {
      throw new ConflictException(
        'Esta reserva es de una orden: cancélala desde Mis Reservas para que se libere el saldo.',
      );
    }
    return this.call(
      tenantId,
      'post-sale',
      { capability: 'cancel', operation: 'la cancelación de reservas' },
      (acl) => acl.cancelReservation(req),
    );
  }

  /** Pasos 1 y 2 de la cancelación (habilitación y cotización) sin cancelar: lo que ve el vendedor. */
  async previewCancellation(tenantId: string, reservationId: string): Promise<CancelPreview> {
    await this.assertOwned(tenantId, reservationId);
    return this.call(
      tenantId,
      'post-sale',
      { capability: 'cancel', operation: 'la cancelación de reservas' },
      (acl) => acl.previewCancellation(reservationId),
    );
  }

  /** Fija la comisión del prebook entre su mínimo y su máximo (antes de `/payments`). */
  updateCommission(
    tenantId: string,
    req: CommissionUpdateRequest,
  ): Promise<CommissionUpdateResult> {
    return this.call(tenantId, 'sales', undefined, (acl) => acl.updateCommission(req));
  }

  /** Lee el salto de precio de un Book en `PROCESSING`. */
  async getPriceJump(
    tenantId: string,
    reservationId: string,
    testCase?: 'pricejump',
  ): Promise<PriceJumpInfo> {
    await this.assertOwned(tenantId, reservationId);
    return this.call(
      tenantId,
      'sales',
      { supports: supportsHotelPriceJumpRecovery, operation: 'la confirmación de salto de precio' },
      (acl) => acl.getPriceJump(reservationId, testCase),
    );
  }

  /** Pedidos especiales que admite el hotel de la reserva. */
  async getSpecialRequestsCatalog(
    tenantId: string,
    reservationId: string,
  ): Promise<SpecialRequestCatalogItem[]> {
    await this.assertOwned(tenantId, reservationId);
    return this.call(
      tenantId,
      'post-sale',
      { capability: 'retrieve', operation: 'los pedidos especiales' },
      async (acl) => {
        const product = await acl.findHotelReservation(reservationId);
        if (product === undefined) throw new DespegarReservationNotFoundError();
        return acl.getSpecialRequestsCatalog(product.productId);
      },
    );
  }

  /** Pide un servicio especial (cuna, late check-in…) sobre la reserva. */
  async createSpecialRequest(
    tenantId: string,
    reservationId: string,
    code: string,
    value?: string,
  ): Promise<SpecialRequestResult> {
    await this.assertOwned(tenantId, reservationId);
    return this.call(
      tenantId,
      'post-sale',
      { capability: 'retrieve', operation: 'los pedidos especiales' },
      async (acl) => {
        const product = await acl.findHotelReservation(reservationId);
        if (product === undefined) throw new DespegarReservationNotFoundError();
        return acl.createSpecialRequest({
          productId: product.productId,
          code,
          ...(value === undefined ? {} : { value }),
        });
      },
    );
  }

  async recoverBooking(tenantId: string, req: RecoveryRequest): Promise<RecoveryResult> {
    await this.assertOwned(tenantId, req.reservationId);
    // Sólo elegir cómo se paga una reserva en espera; confirmar un salto de precio no elige nada.
    if (req.paymentType !== undefined) await this.assertPaymentEnabled(tenantId, req.paymentType);
    return this.call(
      tenantId,
      'sales',
      { supports: supportsHotelPriceJumpRecovery, operation: 'la confirmación de salto de precio' },
      (acl) => acl.recoverBooking(req),
    );
  }

  /** 404 si la reserva no es de una orden del tenant ni la hizo él por el Book directo. */
  private async assertOwned(tenantId: string, reservationId: string): Promise<void> {
    if (!(await this.ownership.isOwned(tenantId, reservationId))) {
      throw new NotFoundException('No encontramos esa reserva de Despegar en tu agencia.');
    }
  }

  private async assertPaymentEnabled(tenantId: string, optionType: string): Promise<void> {
    // Uno fuera del mapa va tal cual: no está en el catálogo, así que el gobierno lo rechaza.
    const method = paymentMethodOf(optionType) ?? optionType.toLowerCase();
    await this.governance?.assertEnabled(tenantId, CODE, method);
  }

  private async call<T>(
    tenantId: string,
    scope: CallScope,
    requirement: Requirement | undefined,
    op: (acl: DespegarHotelsAdapter) => Promise<T>,
  ): Promise<T> {
    // Las rutas de venta respetan el apagado de la plataforma para el tenant; leer y cancelar lo ya
    // vendido, no.
    const provider =
      scope === 'sales'
        ? await this.registry.byCodeForOffer(tenantId, CODE)
        : await this.registry.byCode(tenantId, CODE);
    if (requirement !== undefined) {
      const ok =
        'capability' in requirement
          ? provider.capabilities[requirement.capability]
          : requirement.supports(provider.adapter);
      if (!ok) throw new HotelProviderCapabilityError(CODE, requirement.operation);
    }
    const acl = await this.factory.forTenant(tenantId);
    // El rechazo cruza el circuito como respuesta y se relanza afuera, el mismo objeto: el filtro
    // de la vertical lo sigue traduciendo a 502 como antes.
    const answer = await this.breaker.execute(
      CODE,
      async (): Promise<Answer<T>> => {
        try {
          return { value: await op(acl) };
        } catch (err) {
          if (isRejection(err)) return { rejection: err };
          throw err;
        }
      },
      { scope },
    );
    if ('rejection' in answer) throw answer.rejection;
    return answer.value;
  }
}

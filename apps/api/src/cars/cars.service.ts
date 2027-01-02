import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { fakeProvidersEnabled } from '../providers-fake/fake-flights.js';
import { randomUUID } from 'node:crypto';
import { GovernancePaymentsService } from '../governance/governance-payments.service.js';
import { Money } from '@sales-travel/canonical';
import { AgentCarsApiError } from '@sales-travel/agent-cars';
import type {
  CancelQuery,
  CancelResult,
  CarBookResult,
  CarLocation,
  CarOffer,
  CarOffice,
  CarRateDetail,
  CarReservation,
  CarSearchQuery,
  CarSelection,
  CarSelectionQuery,
  ConfirmCarRequest,
  DailyReportEntry,
  FindOfficesQuery,
  MyReservationQuery,
  RateDetailQuery,
  RatesQuery,
  ReleaseQuery,
  ReleaseResult,
  RateType,
} from '@sales-travel/agent-cars';
import { AuditService } from '../audit/audit.service.js';
import { DatabaseService } from '../database/database.service.js';
import { ActiveTenantService } from '../request-context/active-tenant.service.js';
import { OrdersService, type OrderRow } from '../orders/orders.service.js';
import { ExternalOrderIntentService } from '../orders/external-order-intent.service.js';
import { ORDER_EVENTS } from '../orders/order-events.js';
import { BookingHoldPolicyService } from '../portfolios/booking-hold-policy.service.js';
import { BookingHoldLedger } from '../portfolios/booking-hold.ledger.js';
import type { BookingHoldPreview, BookingHoldQuote } from '../portfolios/booking-hold.js';
import { sql } from 'kysely';
import { AgentCarsProviderFactory } from '../providers-agent-cars/agent-cars.factory.js';
import {
  PricingService,
  applyCascade,
  toTenantView,
  type ApplicableRule,
  type TenantPricingView,
} from '../pricing/pricing.service.js';
import {
  CarSelectionStore,
  sameMoney,
  tripMismatches,
  type StoredCarSelection,
} from './car-selection.store.js';
import { carAgencyCharge, type CarAgencyCharge } from './car-agency-charge.js';
import { driverSurname, sameSurname } from './driver-surname.js';
import type {
  CarSearchInput,
  CarSelectionInput,
  ConfirmInput,
  DailyReportInput,
  FindOfficesInput,
  RatesInput,
} from './cars.schemas.js';

const VERTICAL = 'cars';
const PROVIDER = 'agent-cars';

/**
 * Pricing acotado al tenant que consulta. Sin neto ni desglose por ancestro: le
 * revelarian a la agencia cuanto gana el consolidador sobre ella.
 */
export type CarPricing = TenantPricingView;

/**
 * La reserva confirmada en AgentCars y si quedó como orden. `recorded: false` es una reserva viva
 * que todavía no está en Reservas: el panel muestra el código con un aviso (A4 de la auditoría 19).
 */
export type CarBookOutcome = CarBookResult & { recorded: boolean };

/** Rastro durable de una reserva confirmada que no se pudo guardar como orden. */
export const CAR_RESERVATION_UNRECORDED_EVENT = 'CarReservationUnrecorded';

/** Pausas entre los intentos de guardar la orden (3 intentos, ~1,25 s en total). */
const PERSIST_RETRY_DELAYS_MS = [250, 1000] as const;

export type PricedCarOffer = CarOffer & { pricing?: CarPricing };
/**
 * `funding`: si la cartera de la agencia (y la de su red) cubriría hoy esta tarifa, como el PreBook
 * de hoteles (CAMP-30). Sólo avisa: el Book vuelve a decidir con las carteras bloqueadas. Sin él no
 * se sabe, y decide el Book.
 */
export type PricedCarSelection = CarSelection & {
  pricing?: CarPricing;
  funding?: BookingHoldPreview;
};

/** La venta que el Book retiene: el neto cotizado y su precio con el waterfall de la base. */
interface CarSale {
  readonly netMinor: number;
  readonly finalMinor: number;
  readonly totalMarkupMinor: number;
  readonly currency: string;
}

interface WalletPieces {
  readonly policy: BookingHoldPolicyService;
  readonly intents: ExternalOrderIntentService;
}

@Injectable()
export class CarsService {
  private readonly logger = new Logger(CarsService.name);

  constructor(
    private readonly factory: AgentCarsProviderFactory,
    private readonly db: DatabaseService,
    private readonly pricing: PricingService,
    private readonly orders: OrdersService,
    private readonly audit: AuditService,
    private readonly activeTenant: ActiveTenantService,
    /** Gobierno de proveedores y formas de pago (0089). Opcional para los dobles de las suites. */
    @Optional() private readonly governance?: GovernancePaymentsService,
    /** El neto de cada selección, para que el Book no lo tome del cliente (AUT-05). */
    @Optional() private readonly selections: CarSelectionStore = new CarSelectionStore(),
    /**
     * La retención de cartera antes de confirmar con AgentCars (CAMP-30): la misma política, el mismo
     * libro y el mismo intent que la saga de vuelos. Opcionales sólo en la firma, para los dobles de
     * las suites que no reservan: el Book falla cerrado si falta alguna, nunca reserva sin retener.
     */
    @Optional() private readonly walletPolicy?: BookingHoldPolicyService,
    @Optional() private readonly holds?: BookingHoldLedger,
    @Optional() private readonly intents?: ExternalOrderIntentService,
  ) {}

  /** AgentCars no pasa por los registries: su habilitación la mira el servicio (0089). */
  private async assertCarsEnabled(tenantId: string): Promise<void> {
    if (this.governance && !(await this.governance.isEnabled(tenantId, 'agent-cars', ''))) {
      throw new ForbiddenException(
        'AgentCars no está habilitado para tu agencia. Pide al administrador de la plataforma que lo habilite.',
      );
    }
  }

  /** La forma de pago tiene que estar encendida para el nodo (0089): `ppd` o `pod`. */
  private async assertCarPaymentEnabled(tenantId: string, type: 'ppd' | 'pod'): Promise<void> {
    await this.governance?.assertEnabled(
      tenantId,
      'agent-cars',
      type === 'pod' ? 'pay_at_destination' : 'prepaid',
    );
  }

  // ───────────────────────── Búsqueda ─────────────────────────

  async suggest(tenantId: string, q: string, lang?: string): Promise<CarLocation[]> {
    await this.assertCarsEnabled(tenantId);
    const adapter = await this.factory.forTenant(tenantId);
    return adapter.suggest({ query: q, ...(lang && { lang }) });
  }

  async findOffices(tenantId: string, input: FindOfficesInput): Promise<CarOffice[]> {
    await this.assertCarsEnabled(tenantId);
    const adapter = await this.factory.forTenant(tenantId);
    const source = await this.resolveSource(tenantId, input.source);
    const q: FindOfficesQuery = { distance: input.distance };
    if (source) q.source = source;
    if (input.lat !== undefined) q.lat = input.lat;
    if (input.lng !== undefined) q.lng = input.lng;
    if (input.cityCode) q.cityCode = input.cityCode;
    if (input.companyCode) q.companyCode = input.companyCode;
    return adapter.findOffices(q);
  }

  async getRates(tenantId: string, input: RatesInput): Promise<RateType[]> {
    await this.assertCarsEnabled(tenantId);
    const adapter = await this.factory.forTenant(tenantId);
    const source = await this.resolveSource(tenantId, input.source);
    const q: RatesQuery = { country: input.country };
    if (source) q.source = source;
    if (input.language) q.language = input.language;
    return adapter.getRates(q);
  }

  async getMatrix(tenantId: string, input: CarSearchInput): Promise<PricedCarOffer[]> {
    await this.assertCarsEnabled(tenantId);
    // Al buscar y no recién al reservar: el vendedor se enteraba al final de que no podía cobrarlo así.
    if (input.paymentType) await this.assertCarPaymentEnabled(tenantId, input.paymentType);
    const adapter = await this.factory.forTenant(tenantId);
    const source = await this.resolveSource(tenantId, input.source);
    const offers = await adapter.getMatrix(this.toSearchQuery(input, source));
    return this.withPricing(offers, tenantId);
  }

  async getSelection(tenantId: string, input: CarSelectionInput): Promise<PricedCarSelection> {
    await this.assertCarsEnabled(tenantId);
    if (input.paymentType) await this.assertCarPaymentEnabled(tenantId, input.paymentType);
    const adapter = await this.factory.forTenant(tenantId);
    const source = await this.resolveSource(tenantId, input.source);
    const q: CarSelectionQuery = {
      ...this.toSearchQuery(input, source),
      companyCode: input.companyCode,
      sippCode: input.sippCode,
    };
    if (input.ccrc) q.ccrc = input.ccrc;
    if (input.coupon) q.coupon = input.coupon;
    if (input.tp) q.tp = input.tp;
    const selection = await adapter.getSelection(q);
    await this.selections.remember(tenantId, selection, q);
    const [priced] = await this.withPricing([selection], tenantId);
    const funding = await this.fundingOf(tenantId, selection);
    return { ...(priced ?? selection), ...(funding === undefined ? {} : { funding }) };
  }

  /**
   * El aviso de cartera de la selección: la misma decisión que el Book, sobre el precio de venta que
   * el Book va a retener (el waterfall del neto cotizado). Si no se puede evaluar, la selección sale
   * sin aviso: el Book decide de todos modos. Un bloqueo de la red avisa al nivel que bloquea, como
   * el PreBook de hoteles. Con pago en destino no se retiene nada y no hay nada que avisar.
   */
  private async fundingOf(
    tenantId: string,
    selection: CarSelection,
  ): Promise<BookingHoldPreview | undefined> {
    if (this.walletPolicy === undefined) return undefined;
    const { rateAmount: net, tax, paymentOption } = selection;
    const charge = carAgencyCharge(paymentOption, net, tax);
    if (charge === undefined) return undefined;
    try {
      const sale = await this.saleOf(tenantId, net.amountMinor, net.currency);
      return await this.walletPolicy.previewBookingHold(tenantId, this.holdQuote(sale, charge), {
        reportNetworkBlock: true,
      });
    } catch (err) {
      this.logger.warn(`cars.selection.funding_check_failed error=${errorName(err)}`);
      return undefined;
    }
  }

  async getRateDetail(tenantId: string, q: RateDetailQuery): Promise<CarRateDetail> {
    await this.assertCarsEnabled(tenantId);
    const adapter = await this.factory.forTenant(tenantId);
    return adapter.getRateDetail(q);
  }

  // ───────────────────────── Reserva ─────────────────────────

  /**
   * Reserva un auto con la cartera de por medio (CAMP-30), con las reglas de la saga de vuelos:
   * abre la orden, verifica que la cartera del nodo y su red cubren la venta en la moneda de la
   * tarifa (409 tipado si no, sin llamar a AgentCars), retiene sobre la orden abierta, confirma y
   * cierra la orden. Si AgentCars dice que no, la retención se libera; si no se sabe, se conserva.
   *
   * Sólo se retiene lo que AgentCars le cobra a la agencia ({@link carAgencyCharge}; CAMP-166): en
   * prepago, la venta menos lo que el cliente paga en el mostrador; con pago en destino, nada, así
   * que no hace falta cartera. La orden se abre igual: es la que reconoce un doble envío.
   *
   * `idempotencyKey`: la cabecera `Idempotency-Key` del panel. Sin ella se genera una: la reserva
   * sale igual, pero un doble envío no se reconoce.
   */
  async book(
    tenantId: string,
    userId: string,
    input: ConfirmInput,
    idempotencyKey?: string,
  ): Promise<CarBookOutcome> {
    await this.assertCarsEnabled(tenantId);
    await this.assertCarPaymentEnabled(tenantId, input.paymentType);
    const quoted = await this.quotedNet(tenantId, input);
    const adapter = await this.factory.forTenant(tenantId);
    // El proveedor SIEMPRE recibe el neto de la selección, el que AgentCars cotizó y esta API
    // guardó (AUT-05). El precio de venta (con la cascada de markup) se calcula aparte y se guarda
    // en la orden — nunca se le manda al proveedor.
    const req: ConfirmCarRequest = {
      uniqid: input.uniqid,
      paymentType: input.paymentType,
      rateType: input.rateType,
      companyCode: input.companyCode,
      sippCode: input.sippCode,
      pickUpLocation: input.pickUpLocation,
      dropOffLocation: input.dropOffLocation,
      pickUpDate: input.pickUpDate,
      dropOffDate: input.dropOffDate,
      pickUpHour: input.pickUpHour,
      dropOffHour: input.dropOffHour,
      pickUpAddress: input.pickUpAddress,
      dropOffAddress: input.dropOffAddress,
      firstName: input.firstName,
      lastName: input.lastName,
      age: input.age,
      email: input.email,
      realBase: quoted.base,
      realTax: quoted.tax,
      total: quoted.rateAmount,
    };
    if (input.ccrc) req.ccrc = input.ccrc;
    if (input.rateIdentifier) req.rateIdentifier = input.rateIdentifier;
    if (input.cdCode) req.cdCode = input.cdCode;
    if (input.pcCode) req.pcCode = input.pcCode;
    if (input.extras) req.extras = input.extras;
    if (input.flightNumber) req.flightNumber = input.flightNumber;
    if (input.frequentFlyer) req.frequentFlyer = input.frequentFlyer;
    if (input.membershipNumber) req.membershipNumber = input.membershipNumber;
    if (input.onHold !== undefined) req.onHold = input.onHold;
    if (input.language) req.language = input.language;

    const wallet = this.walletOrFail();
    const sale = await this.saleOf(tenantId, quoted.rateAmount.amountMinor, input.currency);
    const charge = carAgencyCharge(quoted.paymentType, quoted.rateAmount, quoted.tax);

    // CAMP-30: la orden se abre ANTES de llamar a AgentCars, como en vuelos, para retener sobre ella.
    // Un reenvío con la misma clave es 409 de duplicado y no llega al proveedor.
    const intent = await wallet.intents.openExternalCreateIntent(tenantId, userId, {
      provider: PROVIDER,
      vertical: VERTICAL,
      idempotencyKey: idempotencyKey?.trim() || randomUUID(),
      searchCriteria: this.searchCriteriaOf(input),
      selectedOffer: this.selectedOfferOf(input, input.sippCode, sale, charge),
      passengers: this.passengersOf(input),
      contactInfo: { email: input.email },
      totalAmountMinor: sale.finalMinor,
      currency: sale.currency,
      providerBookingRef: null,
      // AgentCars no graba con qué cuenta se reservó: la base toma la que la bóveda resuelve hoy y
      // no exime a la del propio nodo (doc 12 §14.1: el factory completa una cuenta sin token con
      // el de Planetour). Sólo la plataforma queda sin retener.
      providerAccountId: null,
    });

    if (charge !== undefined) await this.holdOrFail(wallet, tenantId, userId, intent, sale, charge);

    let result: CarBookResult;
    try {
      result = await adapter.confirm(req);
    } catch (error) {
      await this.afterConfirmThrew(tenantId, userId, intent, error);
      throw error;
    }
    await this.selections.forget(tenantId, input.uniqid);

    // La reserva YA ocurrió: cerrar la orden NO debe poder tumbarla. Se reintenta; si igual no entra,
    // queda un rastro durable y el vendedor recibe el código con el aviso, nunca un error genérico.
    // La orden sigue `pending` con la retención tomada, que es el lado seguro.
    const recorded = await this.persistWithRetry(
      tenantId,
      userId,
      input,
      result,
      intent,
      sale,
      charge,
    );
    return { ...result, recorded };
  }

  /**
   * Retiene sobre la orden abierta lo que AgentCars le cobra a la agencia, o cierra la orden como no
   * enviada y lanza: sin retención, AgentCars no se entera.
   */
  private async holdOrFail(
    wallet: WalletPieces,
    tenantId: string,
    userId: string,
    intent: OrderRow,
    sale: CarSale,
    charge: CarAgencyCharge,
  ): Promise<void> {
    // El aviso, que sólo lee: sin cartera en la moneda, suspendida, sin saldo ni cupo, o con un
    // nivel de la red que no la cubre, no se le pregunta nada a AgentCars.
    try {
      await wallet.policy.assertBookingHoldAffordable(tenantId, this.holdQuote(sale, charge), {
        reportOrderId: intent.id,
      });
    } catch (error) {
      await wallet.intents.failExternalCreateIntent(tenantId, intent);
      throw error;
    }

    // La retención que vale, con las carteras bloqueadas, antes del write. Lleva el total de la
    // orden, que es lo que la base controla; lo del mostrador lo descuenta ella (0117). Con la
    // cuenta de la plataforma no retiene a nadie (`own-account`).
    try {
      await wallet.policy.holdBookingIntent(tenantId, intent.id, userId, {
        amountMinor: sale.finalMinor,
        currency: sale.currency,
      });
    } catch (error) {
      const closed = await wallet.intents.failExternalCreateIntent(tenantId, intent);
      // Un COMMIT confirmado con la respuesta perdida pudo dejar la retención: se libera.
      if (closed) await this.settleHold(tenantId, intent.id, userId);
      throw error;
    }
  }

  /** Las piezas de la orden y la retención, o un error: sin ellas no se reserva. */
  private walletOrFail(): WalletPieces {
    if (!this.walletPolicy || !this.holds || !this.intents) {
      throw new Error('cars.book: la retención de cartera no está cableada');
    }
    return { policy: this.walletPolicy, intents: this.intents };
  }

  /** El precio de venta con el waterfall de la base sobre el neto cotizado. */
  private async saleOf(tenantId: string, netMinor: number, currency: string): Promise<CarSale> {
    // Las mismas reglas y la misma cuenta que la búsqueda: la tarifa de AgentCars suele venir en
    // USD y el markup fijo está escrito en la moneda de la agencia (COP), así que no se le suma.
    // Con `compute_price_waterfall` se sumaban 2.000.000 «USD» a un auto de US$300.
    const rules = await this.pricing.rulesForOffer(tenantId, VERTICAL, currency);
    const waterfall = applyCascade(netMinor, rules);
    return {
      netMinor: waterfall.netMinor,
      finalMinor: waterfall.finalMinor,
      totalMarkupMinor: waterfall.totalMarkupMinor,
      currency: currency.trim().toUpperCase(),
    };
  }

  private holdQuote(sale: CarSale, charge: CarAgencyCharge): BookingHoldQuote {
    return {
      amount: { amountMinor: sale.finalMinor, currency: sale.currency },
      // El mismo neto que la base lee de la orden (`selected_offer.pricing.netMinor`).
      netMinor: sale.netMinor,
      atCounterMinor: charge.atCounterMinor,
      vertical: VERTICAL,
      providerCode: PROVIDER,
      providerAccountId: null,
    };
  }

  /**
   * AgentCars lanzó en la confirmación. Un 4xx de `/confirmation` es un "no reservé": la orden
   * queda `failed` y la retención se libera. Cualquier otra cosa (sin respuesta, 5xx, 408, una
   * respuesta sin código) pudo dejar la reserva hecha: la orden sigue `pending` con la retención y
   * la clave tomadas hasta que alguien la concilie (D-TBO-24 A), y queda el aviso escalado.
   */
  private async afterConfirmThrew(
    tenantId: string,
    userId: string,
    intent: OrderRow,
    error: unknown,
  ): Promise<void> {
    if (isConfirmationDeclined(error)) {
      try {
        const closed = await this.intents?.settleExternalCreateIntent(tenantId, intent, {
          status: 'failed',
          providerRaw: { httpStatus: error.status },
          errorMessage: 'CAR_CONFIRMATION_DECLINED',
        });
        if (closed) {
          await this.settleHold(tenantId, intent.id, userId);
          return;
        }
      } catch (err) {
        this.logger.warn(`cars.book.decline_unsaved order=${intent.id} error=${errorName(err)}`);
      }
    }
    await this.escalate(tenantId, userId, intent.id, 'car-confirmation-uncertain');
  }

  /**
   * Cierra la retención de la orden según su estado (libera si quedó `failed` o `cancelled`, la
   * conserva si sigue `pending`), como la saga de vuelos. Best-effort: si falla, queda el aviso
   * escalado y la retoma el rechazo desde Carteras.
   */
  private async settleHold(tenantId: string, orderId: string, userId: string): Promise<void> {
    if (this.holds === undefined) return;
    try {
      const outcome = await this.holds.settle(tenantId, orderId, userId);
      if (outcome !== 'conflict') return;
      await this.escalate(tenantId, userId, orderId, 'portfolio-hold-state-conflict');
    } catch (err) {
      this.logger.warn(`cars.book.hold_release_failed order=${orderId} error=${errorName(err)}`);
      await this.escalate(tenantId, userId, orderId, 'portfolio-hold-release-failed');
    }
  }

  private async escalate(
    tenantId: string,
    userId: string,
    orderId: string,
    reason: string,
  ): Promise<void> {
    try {
      await this.audit.emit({
        eventType: ORDER_EVENTS.escalated,
        tenantId,
        actorUserId: userId,
        aggregateType: 'order',
        aggregateId: orderId,
        payload: { provider: PROVIDER, reason, retryForbidden: true, reconciliationRequired: true },
      });
    } catch {
      this.logger.warn(`cars.book.escalation_unsaved order=${orderId} reason=${reason}`);
    }
  }

  /**
   * El neto con el que se reserva: el de la selección guardada para esa sesión, no el del cuerpo.
   * El cuerpo todavía lo trae (el panel lo muestra y lo manda); si no coincide con el cotizado, la
   * reserva se frena con 409 en vez de mandar a AgentCars, a la orden y a la cartera un número que
   * el proveedor no dio.
   */
  private async quotedNet(tenantId: string, input: ConfirmInput): Promise<StoredCarSelection> {
    const quoted = await this.selections.recall(tenantId, input.uniqid);
    if (!quoted) {
      throw new ConflictException({
        error: 'Conflict',
        message: 'La selección del auto venció. Vuelve a elegirlo para ver el precio vigente.',
        reason: 'CAR_SELECTION_EXPIRED',
      });
    }
    if (quoted.companyCode !== input.companyCode || quoted.sippCode !== input.sippCode) {
      throw new ConflictException({
        error: 'Conflict',
        message: 'La reserva no corresponde al auto elegido. Vuelve a elegirlo.',
        reason: 'CAR_SELECTION_MISMATCH',
      });
    }
    const differs = tripMismatches(quoted, input);
    if (differs.includes('paymentType')) {
      throw new ConflictException({
        error: 'Conflict',
        message:
          'El modo de pago no coincide con el de la tarifa que elegiste (prepago o pago en destino). Vuelve a elegir el auto.',
        reason: 'CAR_PAYMENT_TYPE_MISMATCH',
        quoted: { paymentType: quoted.paymentType },
      });
    }
    if (differs.length > 0) {
      throw new ConflictException({
        error: 'Conflict',
        message:
          'La reserva no corresponde a la búsqueda con la que elegiste el auto (lugares, fechas, horas o tarifa). Vuelve a elegirlo.',
        reason: 'CAR_SELECTION_MISMATCH',
        fields: differs,
      });
    }
    const sent = {
      base: Money.fromMajor(input.realBase, input.currency),
      tax: Money.fromMajor(input.realTax, input.currency),
      rateAmount: Money.fromMajor(input.total, input.currency),
    };
    if (
      !sameMoney(sent.base, quoted.base) ||
      !sameMoney(sent.tax, quoted.tax) ||
      !sameMoney(sent.rateAmount, quoted.rateAmount)
    ) {
      throw new ConflictException({
        error: 'Conflict',
        message: 'El precio no coincide con el que cotizó la arrendadora. Vuelve a elegir el auto.',
        reason: 'CAR_PRICE_MISMATCH',
        quoted: { base: quoted.base, tax: quoted.tax, total: quoted.rateAmount },
      });
    }
    return quoted;
  }

  /**
   * Reintenta `persistOrder` (la inserción es transaccional: un intento fallido no deja nada). Si
   * los intentos se agotan, emite `CarReservationUnrecorded` con el código para que operaciones la
   * dé de alta a mano. Sin nombre ni correo del conductor: el panel de red lo ve cualquier admin.
   */
  private async persistWithRetry(
    tenantId: string,
    userId: string,
    input: ConfirmInput,
    result: CarBookResult,
    intent: OrderRow,
    sale: CarSale,
    charge: CarAgencyCharge | undefined,
  ): Promise<boolean> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= PERSIST_RETRY_DELAYS_MS.length; attempt++) {
      if (attempt > 0) await this.sleep(PERSIST_RETRY_DELAYS_MS[attempt - 1] ?? 0);
      try {
        await this.persistOrder(tenantId, userId, input, result, intent, sale, charge);
        return true;
      } catch (err) {
        lastError = err;
      }
    }
    const reason = lastError instanceof Error ? lastError.message : String(lastError);
    this.logger.error(
      `[cars] reserva ${result.confirmationCode} confirmada pero no quedó como orden tras ${
        PERSIST_RETRY_DELAYS_MS.length + 1
      } intentos: ${reason}`,
    );
    await this.audit.emit({
      eventType: CAR_RESERVATION_UNRECORDED_EVENT,
      tenantId,
      actorUserId: userId,
      aggregateType: 'car_reservation',
      aggregateId: result.confirmationCode,
      payload: {
        provider: PROVIDER,
        confirmationCode: result.confirmationCode,
        status: result.status,
        companyCode: input.companyCode,
        sippCode: result.sippCode,
        pickUpLocation: input.pickUpLocation,
        pickUpDate: input.pickUpDate,
        dropOffDate: input.dropOffDate,
        netTotalMinor: Math.round(input.total * 100),
        currency: input.currency,
        paymentType: input.paymentType,
        attempts: PERSIST_RETRY_DELAYS_MS.length + 1,
      },
    });
    return false;
  }

  /** Espera entre reintentos; las suites la reemplazan para no dormir. */
  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Cierra la orden abierta con lo que confirmó AgentCars y emite el domain event. `total_amount` es
   * el precio de VENTA (el waterfall sobre el neto), también la parte del mostrador; el neto enviado al
   * proveedor no se toca. Confirmada, el trigger de 0060 cobra la retención; en espera u on request
   * queda `pending` con la retención tomada, y la cierra el barrido o la cancelación.
   *
   * @throws si la orden ya no está abierta (otro camino la cerró): se reintenta y, si sigue, queda el
   *   rastro de una reserva sin orden.
   */
  private async persistOrder(
    tenantId: string,
    userId: string,
    input: ConfirmInput,
    result: CarBookResult,
    intent: OrderRow,
    sale: CarSale,
    charge: CarAgencyCharge | undefined,
  ): Promise<void> {
    const status = result.status === 'confirmed' ? 'confirmed' : 'pending';
    const order = await this.intents?.settleExternalCreateIntent(tenantId, intent, {
      status,
      providerOrderId: result.confirmationCode,
      providerRaw: { status: result.status, sippCode: result.sippCode, rateCode: result.rateCode },
      snapshot: {
        selectedOffer: this.selectedOfferOf(input, result.sippCode, sale, charge),
        totalAmountMinor: sale.finalMinor,
        currency: sale.currency,
      },
    });
    if (!order) throw new Error('la orden de la reserva ya no estaba abierta');

    await this.audit.emit({
      eventType: 'CarReservationCreated',
      tenantId,
      actorUserId: userId,
      aggregateType: 'order',
      aggregateId: order.id,
      payload: {
        provider: 'agent-cars',
        confirmationCode: result.confirmationCode,
        status,
        totalMinor: sale.finalMinor,
        currency: sale.currency,
      },
    });
  }

  private searchCriteriaOf(input: ConfirmInput): Record<string, unknown> {
    return {
      vertical: VERTICAL,
      pickUpLocation: input.pickUpLocation,
      dropOffLocation: input.dropOffLocation,
      pickUpDate: input.pickUpDate,
      dropOffDate: input.dropOffDate,
      pickUpHour: input.pickUpHour,
      dropOffHour: input.dropOffHour,
    };
  }

  private passengersOf(input: ConfirmInput): unknown {
    return [{ givenName: input.firstName, surname: input.lastName, paxType: 'DRIVER' }];
  }

  /**
   * La oferta que guarda la orden. `pricing.netMinor` es el neto que la base lee para el costo de
   * cada nivel de la red (`wallet_hold_net`), en la moneda de la orden.
   */
  private selectedOfferOf(
    input: ConfirmInput,
    sippCode: string,
    sale: CarSale,
    charge: CarAgencyCharge | undefined,
  ): unknown {
    return {
      // Con la arrendadora falsa (stack E2E) la orden es de prueba: Reportes, Inicio y Mi Red la
      // dejan fuera como a cualquier reserva de una cuenta de pruebas (CAMP-09, CAMP-192).
      ...(fakeProvidersEnabled() ? { provider: { code: PROVIDER, environment: 'test' } } : {}),
      // Nombres legibles si el cliente los envió (de la selección); si no, el código como fallback.
      category: input.category ?? sippCode,
      carModel: input.carModel ?? sippCode,
      companyName: input.companyName ?? input.companyCode,
      sippCode,
      companyCode: input.companyCode,
      rateAmount: Money.fromMajor(input.total, input.currency),
      // El reparto que informó la arrendadora: base y lo que se cobra en el mostrador (`tax`),
      // para que el detalle de la reserva lo muestre igual que el checkout.
      base: Money.fromMajor(input.realBase, input.currency),
      tax: Money.fromMajor(input.realTax, input.currency),
      paymentType: input.paymentType,
      ...(input.counterCharges?.length
        ? {
            counterCharges: input.counterCharges.map((charge) => ({
              name: charge.name,
              amount: Money.fromMajor(charge.amount, input.currency),
            })),
          }
        : {}),
      pricing: {
        finalMinor: sale.finalMinor,
        netMinor: sale.netMinor,
        totalMarkupMinor: sale.totalMarkupMinor,
        currency: sale.currency,
        // La base lo lee para no retener lo que el cliente paga en el mostrador (0117).
        ...(charge !== undefined && charge.atCounterMinor > 0
          ? { atCounterMinor: charge.atCounterMinor }
          : {}),
      },
    };
  }

  /**
   * La gestión por apellido + código (consultar, cancelar, activar) sólo vale para reservas de la
   * agencia. Las sub-agencias heredan la cuenta de AgentCars del consolidador: sin esto, con el
   * apellido y el código de una reserva ajena se leía su voucher o se la cancelaba.
   */
  private async ownedOrder(tenantId: string, confirmationCode: string): Promise<OrderRow> {
    const order = await this.orders.findByProviderOrderId(tenantId, PROVIDER, confirmationCode);
    if (!order?.provider_order_id) {
      throw new NotFoundException(
        'No encontramos esa reserva entre las de tu agencia. Revisa el código de confirmación.',
      );
    }
    return order;
  }

  async myReservation(tenantId: string, q: MyReservationQuery): Promise<CarReservation> {
    await this.ownedOrder(tenantId, q.confirmationCode);
    const adapter = await this.factory.forTenant(tenantId);
    return adapter.myReservation(q);
  }

  /**
   * Cancela por la misma vía que «Reservas»: la orden pasa a cancelada, queda la operación y su
   * auditoría, y una cancelación ya hecha o en duda no se vuelve a mandar. Antes iba directo al
   * proveedor y la orden seguía «confirmada» en Reservas y en los reportes.
   */
  async cancel(tenantId: string, userId: string, q: CancelQuery): Promise<CancelResult> {
    const order = await this.ownedOrder(tenantId, q.confirmationCode);
    // La orden no pasa por AgentCars, que es quien valida el apellido: sin esto, con el código
    // de una reserva y cualquier apellido se cancelaba. Una orden sin apellido guardado (anterior
    // al intent) queda como estaba.
    const stored = driverSurname(order.passengers);
    if (stored !== undefined && !sameSurname(q.lastName, stored)) {
      throw new NotFoundException(
        'No encontramos una reserva con ese apellido y ese código. Revisa los dos datos.',
      );
    }
    const providerOrderId = order.provider_order_id ?? q.confirmationCode;
    const { result } = await this.orders.cancelOrder(tenantId, order.id, providerOrderId, userId);
    return {
      success: result.success,
      confirmationCode: providerOrderId,
      ...(result.error ? { message: result.error } : {}),
    };
  }

  /**
   * Activar una reserva en espera la vuelve una venta firme: pasa por el mismo gobierno que el Book.
   * Consultar (`myReservation`), cancelar y el reporte diario no lo miran a propósito: con el
   * proveedor apagado la agencia tiene que poder ver el voucher y deshacer lo que ya vendió.
   */
  async release(tenantId: string, q: ReleaseQuery): Promise<ReleaseResult> {
    await this.assertCarsEnabled(tenantId);
    await this.ownedOrder(tenantId, q.referenceCode);
    const adapter = await this.factory.forTenant(tenantId);
    return adapter.release(q);
  }

  async getDailyReport(tenantId: string, input: DailyReportInput): Promise<DailyReportEntry[]> {
    const adapter = await this.factory.forTenant(tenantId);
    const q: { date?: string; language?: string } = {};
    if (input.date) q.date = input.date;
    if (input.language) q.language = input.language;
    const [entries, owns] = await Promise.all([
      adapter.getDailyReport(q),
      this.factory.ownsAccount(tenantId),
    ]);
    if (owns) return entries;
    // Cuenta compartida: sólo las reservas que la agencia tiene como órdenes.
    const mine = await this.ownedCodes(
      tenantId,
      entries.map((e) => e.confirmationCode),
    );
    return entries.filter((e) => mine.has(e.confirmationCode.trim().toUpperCase()));
  }

  private async ownedCodes(tenantId: string, codes: readonly string[]): Promise<Set<string>> {
    const wanted = [...new Set(codes.map((c) => c.trim().toUpperCase()).filter(Boolean))];
    if (wanted.length === 0) return new Set();
    const rows = await this.db.withTenant(tenantId, (trx) =>
      trx
        .selectFrom('orders')
        .select('provider_order_id')
        .where('tenant_id', '=', tenantId)
        .where('provider', '=', PROVIDER)
        .where(sql<string>`upper(provider_order_id)`, 'in', wanted)
        .execute(),
    );
    return new Set(rows.map((r) => String(r.provider_order_id).toUpperCase()));
  }

  // ───────────────────────── Helpers ─────────────────────────

  /**
   * Adjunta el pricing waterfall del consolidador a cada oferta (vertical 'cars'). El neto del
   * proveedor (`rateAmount`/`base`/`tax`) NO se muta — se sigue reservando al neto; `pricing.finalMinor`
   * es el precio de venta. Sin reglas aplicables, devuelve las ofertas sin tocar (precio = neto).
   */
  private async withPricing<T extends CarOffer>(
    offers: T[],
    tenantId: string,
  ): Promise<(T & { pricing?: CarPricing })[]> {
    const byCurrency = new Map<string, ApplicableRule[]>();
    for (const currency of new Set(offers.map((o) => o.rateAmount.currency))) {
      byCurrency.set(currency, await this.pricing.rulesForOffer(tenantId, VERTICAL, currency));
    }
    if ([...byCurrency.values()].every((rules) => rules.length === 0)) return offers;
    return offers.map((o) => {
      return {
        ...o,
        pricing: toTenantView(
          applyCascade(o.rateAmount.amountMinor, byCurrency.get(o.rateAmount.currency) ?? []),
          tenantId,
          o.rateAmount.currency,
        ),
      };
    });
  }

  /**
   * Resuelve el país de origen (source) que AgentCars EXIGE en matrix/selection/rates:
   *   source explícito del request → país del tenant (country_code) → (el adapter cae a cfg.sourceCountry).
   * AgentCars rechaza con HTTP 412 "Source Country cannot be blank" si queda vacío, así que el
   * país del tenant (cargado al crear la agencia) sirve de fallback robusto sin depender del env.
   */
  private async resolveSource(tenantId: string, explicit?: string): Promise<string | undefined> {
    if (explicit) return explicit;
    const t = await this.db.db
      .selectFrom('tenants')
      .select(['country_code'])
      .where('id', '=', tenantId)
      .executeTakeFirst();
    return t?.country_code ?? undefined;
  }

  /**
   * Arma el CarSearchQuery canónico. `country` (destino) lo exige el schema; `source` (origen) ya
   * viene resuelto por resolveSource(). La validación de coordenadas para ciudad la hizo el schema.
   */
  private toSearchQuery(input: CarSearchInput, source?: string): CarSearchQuery {
    const q: CarSearchQuery = {
      pickUpLocation: input.pickUpLocation,
      dropOffLocation: input.dropOffLocation,
      pickUpDate: input.pickUpDate,
      dropOffDate: input.dropOffDate,
      pickUpHour: input.pickUpHour,
      dropOffHour: input.dropOffHour,
      rateType: input.rateType,
      country: input.country,
    };
    if (source) q.source = source;
    if (input.paymentType) q.paymentType = input.paymentType;
    if (input.companyCode) q.companyCode = input.companyCode;
    if (input.cdCode) q.cdCode = input.cdCode;
    if (input.pcCode) q.pcCode = input.pcCode;
    if (input.language) q.language = input.language;
    if (input.lat !== undefined) q.lat = input.lat;
    if (input.lng !== undefined) q.lng = input.lng;
    if (input.latDropOff !== undefined) q.latDropOff = input.latDropOff;
    if (input.lngDropOff !== undefined) q.lngDropOff = input.lngDropOff;
    return q;
  }
}

/** Un 4xx de `/confirmation` (salvo 408): AgentCars dijo que no reservó. */
function isConfirmationDeclined(error: unknown): error is AgentCarsApiError {
  return (
    error instanceof AgentCarsApiError &&
    error.path === '/confirmation' &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408
  );
}

function errorName(err: unknown): string {
  return err instanceof Error ? err.name.slice(0, 64) : 'UnknownError';
}

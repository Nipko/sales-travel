import type { LoggerPort } from '@sales-travel/core';
import type { Offer } from '@sales-travel/canonical';
import {
  OrderCreateDeclinedError,
  OrderCreateNotSentError,
  type FlightSearchCriteria,
  type FlightSearchPort,
  type OfferPricePort,
  type OfferPriceResult,
  type OrderCancelResult,
  type OrderCreatePort,
  type OrderCreateRequest,
  type OrderCreateResult,
  type OrderManagePort,
  type OrderPayRequest,
  type OrderPayResult,
  type OrderReshopRequest,
  type OrderReshopResult,
  type OrderView,
  type SearchContext,
  type ServiceListRequest,
  type ServiceListResult,
  type TicketCheckResult,
  type TicketIssueOptions,
  type TicketIssueResult,
  type TicketIssueWarning,
  type TicketingPort,
} from '@sales-travel/domain';
import { TravelportTokenService } from './auth/token.service';
import {
  POST_COMMIT_WORKBENCH_PATH,
  TravelportPassengerInputError,
  WORKBENCH_PATH,
  addOfferPath,
  addTravelerPath,
  buildAddOfferRequest,
  buildCancelAllRequest,
  buildCommitRequest,
  buildCreateWorkbenchRequest,
  buildPrimaryContactRequest,
  buildTravelerRequests,
  cancelItemsPath,
  commitPath,
  contactTravelerIndex,
  primaryContactPath,
  reservationPath,
  workbenchPath,
} from './booking/booking.request.builder';
import {
  documentsOf,
  mapCommitResult,
  mapReservationView,
  offersOf,
  reservationOf,
  statusOf,
  toProviderIssues,
  twoStepChangeOf,
  workbenchIdOf,
} from './booking/reservation.mapper';
import {
  missingTravelportCredentials,
  parseTravelportConfig,
  type TravelportConfig,
  type TravelportConfigInput,
} from './config';
import {
  TravelportApiError,
  TravelportBusinessError,
  TravelportCancelOutcomeUnknownError,
  TravelportCredentialsMissingError,
  TravelportOperationNotSupportedError,
  TravelportResponseShapeError,
  isExplicitRejection,
  type TravelportIssue,
} from './errors';
import {
  TravelportHttpClient,
  assertNoErrors,
  type TravelportRequest,
  type TravelportResponse,
} from './http/travelport-http.client';
import { identifierOf, obj, objs, str, unwrap } from './json';
import { PRICE_PATH, buildPriceRequest } from './price/price.request.builder';
import { mapPriceResponse } from './price/price.response.mapper';
import { SEARCH_PATH, buildSearchRequest } from './shop/search.request.builder';
import {
  mapSearchResponse,
  readOfferRef,
  type TravelportOfferRef,
} from './shop/search.response.mapper';
import {
  BATCH_VOID_PATH,
  buildBatchVoidRequest,
  buildFormOfPaymentRequest,
  buildPaymentRequest,
  formOfPaymentPath,
  paymentPath,
  type TravelportTicketingFop,
} from './ticketing/ticketing.request.builder';

/**
 * Operaciones que mueven dinero o documentos. Nacen APAGADAS: se encienden una por una cuando
 * pasan su prueba en el sandbox (igual que `SABRE_OPERATIONS`).
 */
export const TRAVELPORT_OPERATIONS = ['issue', 'void'] as const;
export type TravelportOperation = (typeof TRAVELPORT_OPERATIONS)[number];

export interface TravelportAdapterOptions {
  readonly logger?: LoggerPort;
  readonly fetchImpl?: typeof fetch;
  readonly operations?: ReadonlySet<TravelportOperation>;
  readonly ticketingFormOfPayment?: TravelportTicketingFop;
  readonly invoiceNumber?: string;
  readonly now?: () => Date;
}

function isNdcReservation(reservation: ReturnType<typeof reservationOf>): boolean {
  return objs(reservation?.['Offer']).some((o) => str(o['ContentSource'])?.toUpperCase() === 'NDC');
}

/** Lo mismo que `OrderCancelAudit` de `apps/api`, por forma: el ACL no importa de `apps/`. */
export interface TravelportCancelAudit {
  readonly result: OrderCancelResult;
  readonly audit: Readonly<Record<string, unknown>>;
  readonly idempotencyKey: string;
  readonly verified: boolean;
  readonly partial?: boolean;
}

const NOT_COMMITTED = 'TP-NOT-COMMITTED';

/**
 * Anti-Corruption Layer de Travelport TripServices (JSON Air v11).
 *
 * La reserva es CON ESTADO: un workbench que vive 30 minutos y se arma con varias llamadas antes
 * del commit (docs/travelport/01 §4.3). Antes del commit no existe nada en el GDS, así que todo
 * fallo previo se compensa descartando el workbench y se informa como rechazo limpio; un fallo de
 * red EN el commit es incierto y se propaga tal cual para que el saga relea.
 */
export class TravelportFlightAdapter
  implements FlightSearchPort, OfferPricePort, OrderCreatePort, OrderManagePort, TicketingPort
{
  readonly issueFormOfPayment: string;
  private readonly cfg: TravelportConfig;
  private readonly http: TravelportHttpClient;
  private readonly operations: ReadonlySet<TravelportOperation>;
  private readonly now: () => Date;

  constructor(
    input: TravelportConfigInput,
    private readonly options: TravelportAdapterOptions = {},
  ) {
    const missing = missingTravelportCredentials(input);
    if (missing.length > 0) throw new TravelportCredentialsMissingError(missing);
    this.cfg = parseTravelportConfig(input);
    const tokens = new TravelportTokenService(this.cfg, options.fetchImpl);
    this.http = new TravelportHttpClient(this.cfg, tokens, options.logger, options.fetchImpl);
    this.operations = options.operations ?? new Set();
    this.issueFormOfPayment = options.ticketingFormOfPayment ?? 'CASH';
    this.now = options.now ?? (() => new Date());
  }

  get config(): Readonly<TravelportConfig> {
    return this.cfg;
  }

  // ── Búsqueda y precio ────────────────────────────────────────────────────────────────

  async search(criteria: FlightSearchCriteria, ctx: SearchContext): Promise<Offer[]> {
    const res = await this.http.send({
      method: 'POST',
      path: SEARCH_PATH,
      body: buildSearchRequest(criteria, this.cfg),
      ...trace(ctx),
    });
    const errors = res.issues.filter((i) => i.severity === 'ERROR');
    // «Sin ofertas» no es una falla del proveedor: es una ruta o fecha sin vuelos. Travelport lo
    // dice como Error 9000 «NO OFFERS FOUND…» dentro de un 200 (visto en pp el 2026-12-10, PVA →
    // LET). Como error, la búsqueda lo mostraba como «Travelport no respondió» (CAMP-13).
    if (errors.length > 0 && errors.every(isNoOffers)) return [];
    assertNoErrors(SEARCH_PATH, res.issues);
    const { offers, warnings } = mapSearchResponse(res.data, criteria, ctx.tenantId, this.now());
    if (warnings.length > 0) {
      this.options.logger?.warn('travelport.search.mapping_warnings', {
        traceId: res.traceId,
        codes: summarize(warnings.map((w) => w.code)),
      });
    }
    return offers;
  }

  async priceOffer(
    offer: Offer,
    criteria: FlightSearchCriteria,
    ctx: SearchContext,
  ): Promise<OfferPriceResult> {
    const ref = requireRef(offer);
    const res = await this.http.sendOk({
      method: 'POST',
      path: PRICE_PATH,
      body: buildPriceRequest(ref),
      ...trace(ctx),
    });
    return mapPriceResponse(res.data, offer, ref, this.now());
  }

  // ── Reserva ──────────────────────────────────────────────────────────────────────────

  async createOrder(request: OrderCreateRequest, ctx: SearchContext): Promise<OrderCreateResult> {
    const ref = readOfferRef(request.offer);
    if (ref === undefined) throw new OrderCreateNotSentError('la oferta no es de Travelport');
    if (request.seats !== undefined && request.seats.length > 0) {
      throw new OrderCreateNotSentError(
        'Travelport: la selección de asientos aún no está integrada',
      );
    }
    let travelers: Record<string, unknown>[];
    try {
      travelers = buildTravelerRequests(request.passengers, request.contactInfo);
    } catch (err) {
      if (err instanceof TravelportPassengerInputError) {
        throw new OrderCreateNotSentError(err.message, { cause: err });
      }
      throw err;
    }

    const workbenchId = await this.openWorkbench(ctx);
    try {
      // Orden del DevKit: viajeros (uno por pedido), contacto primario y después la oferta.
      const contactIndex = contactTravelerIndex(request.passengers);
      for (const [i, traveler] of travelers.entries()) {
        const res = await this.http.sendOk({
          method: 'POST',
          path: addTravelerPath(workbenchId),
          body: traveler,
          ...trace(ctx),
        });
        if (i !== contactIndex) continue;
        const travelerId = identifierOf(obj(unwrap(res.data, 'TravelerResponse')?.['Traveler']));
        if (travelerId !== undefined) {
          await this.http.sendOk({
            method: 'POST',
            path: primaryContactPath(workbenchId),
            body: buildPrimaryContactRequest(request.contactInfo, travelerId),
            ...trace(ctx),
          });
        }
      }
      await this.http.sendOk({
        method: 'POST',
        path: addOfferPath(workbenchId),
        body: buildAddOfferRequest(ref),
        ...trace(ctx),
      });
    } catch (err) {
      await this.discardWorkbench(workbenchId, ctx);
      throw declined(err);
    }

    return this.commitNewReservation(workbenchId, ref, ctx);
  }

  private async openWorkbench(ctx: SearchContext): Promise<string> {
    let res: TravelportResponse;
    try {
      res = await this.http.sendOk({
        method: 'POST',
        path: WORKBENCH_PATH,
        body: buildCreateWorkbenchRequest(),
        ...trace(ctx),
      });
    } catch (err) {
      // Un workbench que no se creó no reservó nada.
      throw declined(err);
    }
    const id = workbenchIdOf(res.data);
    if (id === undefined)
      throw declined(new TravelportResponseShapeError(WORKBENCH_PATH, 'Identifier'));
    return id;
  }

  private async commitNewReservation(
    workbenchId: string,
    ref: TravelportOfferRef,
    ctx: SearchContext,
  ): Promise<OrderCreateResult> {
    let res: TravelportResponse;
    try {
      res = await this.http.send({
        method: 'POST',
        path: commitPath(workbenchId),
        body: buildCommitRequest(ref.contentSource),
        ...trace(ctx),
      });
    } catch (err) {
      // Un rechazo de negocio en el commit no crea la reserva. Cualquier otra cosa es incierta:
      // se propaga para que el saga relea en vez de reintentar a ciegas.
      if (err instanceof TravelportBusinessError) {
        await this.discardWorkbench(workbenchId, ctx);
        throw declined(err);
      }
      throw err;
    }

    const change = twoStepChangeOf(res.data);
    if (change !== undefined) {
      await this.discardWorkbench(workbenchId, ctx);
      throw new OrderCreateDeclinedError(
        change === 'price'
          ? 'Travelport: el precio cambió al confirmar; vuelve a cotizar'
          : 'Travelport: el horario cambió al confirmar; vuelve a cotizar',
        [change === 'price' ? 'TP-PRICE-CHANGED' : 'TP-SCHEDULE-CHANGED'],
      );
    }
    if (res.issues.some((i) => i.severity === 'ERROR') && reservationOf(res.data) === undefined) {
      await this.discardWorkbench(workbenchId, ctx);
      throw declined(new TravelportBusinessError(commitPath(workbenchId), res.issues));
    }
    return mapCommitResult(res.data, res.issues);
  }

  private async discardWorkbench(workbenchId: string, ctx: SearchContext): Promise<void> {
    try {
      await this.http.send({ method: 'DELETE', path: workbenchPath(workbenchId), ...trace(ctx) });
    } catch {
      // El workbench vence solo a los 30 minutos; no se reintenta ni se oculta el error original.
      this.options.logger?.warn('travelport.workbench.discard_failed', {
        requestId: ctx.requestId,
      });
    }
  }

  // ── Posventa ─────────────────────────────────────────────────────────────────────────

  async retrieveForDisplay(orderId: string, ctx: SearchContext): Promise<OrderView> {
    try {
      const res = await this.http.sendOk({
        method: 'GET',
        path: reservationPath(orderId),
        ...trace(ctx),
      });
      return mapReservationView(res.data, res.issues.map(issueCode));
    } catch (err) {
      if (err instanceof TravelportApiError && err.status === 404) {
        return { found: false, airlineLocators: [], warnings: [] };
      }
      throw err;
    }
  }

  async cancelOrder(orderId: string, ctx: SearchContext): Promise<OrderCancelResult> {
    const { workbenchId, data } = await this.postCommitWorkbench(orderId, ctx);
    const reservation = reservationOf(data);
    if (statusOf(reservation) === 'cancelled') {
      await this.discardWorkbench(workbenchId, ctx);
      return { success: true, warnings: ['already-cancelled'], settlement: 'final' };
    }
    if (documentsOf(reservation).some((d) => d.kind === 'TICKET' && d.status === 'ISSUED')) {
      await this.discardWorkbench(workbenchId, ctx);
      throw new TravelportOperationNotSupportedError('cancel-ticketed-without-void');
    }
    return this.cancelAllAndVerify(workbenchId, orderId, ctx);
  }

  cancelBnplOrder(orderId: string, ctx: SearchContext): Promise<OrderCancelResult> {
    return this.cancelOrder(orderId, ctx);
  }

  /**
   * Cancelación con anulación de tiquetes (`scope.ticketOperation === 'VOID'`). Sólo GDS: la
   * anulación en lote no existe para NDC. Encendida con la operación `void`.
   */
  async cancelOrderAudited(
    orderId: string,
    ctx: SearchContext,
    scope?: { readonly itemIds?: readonly string[]; readonly ticketOperation?: 'VOID' },
  ): Promise<TravelportCancelAudit> {
    const idempotencyKey = `travelport:cancel:${orderId}`;
    if (scope?.itemIds !== undefined && scope.itemIds.length > 0) {
      // Travelport no cancela ofertas sueltas de un PNR. Si lo pedido cubre todas las ofertas
      // (la compensación de una reserva recién creada), cancelar todo es exactamente eso; si no,
      // no se finge: la saga escala.
      if (!(await this.coversAllOffers(orderId, scope.itemIds, ctx))) {
        throw new TravelportOperationNotSupportedError('cancel-selected-items');
      }
      const result = await this.cancelOrder(orderId, ctx);
      return {
        result,
        audit: { operation: 'cancel', ticketOperation: 'none' },
        idempotencyKey,
        verified: result.success,
      };
    }
    if (scope?.ticketOperation !== 'VOID') {
      const result = await this.cancelOrder(orderId, ctx);
      return {
        result,
        audit: { operation: 'cancel', ticketOperation: 'none' },
        idempotencyKey,
        verified: result.success,
      };
    }
    if (!this.operations.has('void')) throw new TravelportOperationNotSupportedError('void');

    const before = await this.http.sendOk({
      method: 'GET',
      path: reservationPath(orderId),
      ...trace(ctx),
    });
    const reservation = reservationOf(before.data);
    if (isNdcReservation(reservation)) {
      throw new TravelportOperationNotSupportedError('void-ndc');
    }
    const voidRes = await this.http
      .sendOk({
        method: 'POST',
        path: BATCH_VOID_PATH,
        body: buildBatchVoidRequest(orderId, {
          withEmd: documentsOf(reservation).some((d) => d.kind === 'EMD'),
        }),
        ...trace(ctx),
      })
      .catch((err: unknown) => {
        if (isExplicitRejection(err)) throw err;
        throw new TravelportCancelOutcomeUnknownError(BATCH_VOID_PATH, 'void', err);
      });
    const statuses = objs(unwrap(voidRes.data, 'DocumentVoidListResponse')?.['documentStatus']);
    const voided = statuses.filter((s) => /VOID/i.test(str(s['status']) ?? '')).length;
    const partial = statuses.length > 0 && voided < statuses.length;
    if (partial) {
      return {
        result: { success: false, warnings: ['partial-void'], error: 'void parcial' },
        audit: { operation: 'void', documents: statuses.length, voided },
        idempotencyKey,
        verified: true,
        partial: true,
      };
    }
    // Los tiquetes ya están anulados: cualquier fallo de aquí en adelante no es "no pasó nada".
    let result: OrderCancelResult;
    try {
      const { workbenchId } = await this.postCommitWorkbench(orderId, ctx);
      result = await this.cancelAllAndVerify(workbenchId, orderId, ctx);
    } catch (err) {
      throw new TravelportCancelOutcomeUnknownError(
        POST_COMMIT_WORKBENCH_PATH,
        'cancel-after-void',
        err,
      );
    }
    return {
      result,
      audit: { operation: 'void+cancel', documents: statuses.length, voided },
      idempotencyKey,
      verified: result.success,
    };
  }

  private async coversAllOffers(
    locator: string,
    itemIds: readonly string[],
    ctx: SearchContext,
  ): Promise<boolean> {
    const res = await this.http.sendOk({
      method: 'GET',
      path: reservationPath(locator),
      ...trace(ctx),
    });
    const offerIds = objs(reservationOf(res.data)?.['Offer'])
      .map((o) => identifierOf(o))
      .filter((id): id is string => id !== undefined);
    const wanted = new Set(itemIds);
    return offerIds.length > 0 && offerIds.every((id) => wanted.has(id));
  }

  private async postCommitWorkbench(
    locator: string,
    ctx: SearchContext,
  ): Promise<{ workbenchId: string; data: unknown }> {
    const res = await this.http.sendOk({
      method: 'POST',
      path: POST_COMMIT_WORKBENCH_PATH,
      query: { Locator: locator },
      ...trace(ctx),
    });
    const workbenchId = workbenchIdOf(res.data);
    if (workbenchId === undefined) {
      throw new TravelportResponseShapeError(POST_COMMIT_WORKBENCH_PATH, 'Identifier');
    }
    return { workbenchId, data: res.data };
  }

  private async cancelAllAndVerify(
    workbenchId: string,
    locator: string,
    ctx: SearchContext,
  ): Promise<OrderCancelResult> {
    try {
      await this.http.sendOk({
        method: 'POST',
        path: cancelItemsPath(workbenchId),
        body: buildCancelAllRequest(),
        ...trace(ctx),
      });
    } catch (err) {
      await this.discardWorkbench(workbenchId, ctx);
      throw err;
    }
    try {
      await this.http.sendOk({
        method: 'POST',
        path: commitPath(workbenchId),
        body: buildCommitRequest(),
        ...trace(ctx),
      });
    } catch (err) {
      if (isExplicitRejection(err)) throw err;
      throw new TravelportCancelOutcomeUnknownError(commitPath(workbenchId), 'cancel-commit', err);
    }
    const view = await this.retrieveForDisplay(locator, ctx);
    const cancelled = !view.found || view.status === 'cancelled';
    return cancelled
      ? { success: true, warnings: [], settlement: 'final' }
      : { success: false, warnings: ['cancel-not-reflected'], error: 'la reserva sigue activa' };
  }

  payOrder(_request: OrderPayRequest, _ctx: SearchContext): Promise<OrderPayResult> {
    return Promise.reject(new TravelportOperationNotSupportedError('pay-order'));
  }

  listServices(_request: ServiceListRequest, _ctx: SearchContext): Promise<ServiceListResult> {
    return Promise.reject(new TravelportOperationNotSupportedError('list-services'));
  }

  reshopWithTickets(_request: OrderReshopRequest, _ctx: SearchContext): Promise<OrderReshopResult> {
    return Promise.reject(new TravelportOperationNotSupportedError('reshop'));
  }

  // ── Emisión ──────────────────────────────────────────────────────────────────────────

  async issueTickets(
    orderId: string,
    ctx: SearchContext,
    options: TicketIssueOptions,
  ): Promise<TicketIssueResult> {
    if (!this.operations.has('issue')) throw new TravelportOperationNotSupportedError('issue');
    const fop = this.issueFormOfPayment as TravelportTicketingFop;
    if (fop === 'INVOICE' && !this.options.invoiceNumber?.trim()) {
      throw new TravelportOperationNotSupportedError('issue-invoice-number');
    }
    const base = {
      idempotencyKey: `travelport:issue:${orderId}`,
      formOfPaymentType: fop,
      ...(this.cfg.pcc === undefined ? {} : { ticketingPcc: this.cfg.pcc }),
    } as const;
    const fail = (
      outcome: TicketIssueResult['outcome'],
      warnings: TicketIssueWarning[],
      issues: readonly TravelportIssue[] = [],
    ): TicketIssueResult => ({
      ...base,
      outcome,
      documents: [],
      warnings,
      issues: toProviderIssues(issues),
    });

    const { workbenchId, data } = await this.postCommitWorkbench(orderId, ctx);
    const reservation = reservationOf(data);
    const existing = documentsOf(reservation).filter(
      (d) => d.kind === 'TICKET' && d.status === 'ISSUED',
    );
    if (existing.length > 0) {
      await this.discardWorkbench(workbenchId, ctx);
      return {
        ...base,
        outcome: 'ALREADY_ISSUED',
        documents: existing,
        warnings: ['already-fulfilled'],
        issues: [],
      };
    }
    // «FOPs of agent invoice … are supported for GDS only»: en NDC se rechazaría con el pago a medias.
    if (fop === 'INVOICE' && isNdcReservation(reservation)) {
      await this.discardWorkbench(workbenchId, ctx);
      throw new TravelportOperationNotSupportedError('issue-invoice-ndc');
    }
    const offers = offersOf(reservation);
    if (offers.length === 0 || new Set(offers.map((o) => o.currency)).size !== 1) {
      await this.discardWorkbench(workbenchId, ctx);
      return fail('NEEDS_HUMAN', ['response-unreadable']);
    }

    try {
      const fopRes = await this.http.sendOk({
        method: 'POST',
        path: formOfPaymentPath(workbenchId),
        body: buildFormOfPaymentRequest(fop, this.options.invoiceNumber),
        ...trace(ctx),
      });
      const fopId = formOfPaymentIdOf(fopRes.data);
      if (fopId === undefined)
        throw new TravelportResponseShapeError('formofpayment', 'Identifier');
      await this.http.sendOk({
        method: 'POST',
        path: paymentPath(workbenchId),
        body: buildPaymentRequest(fopId, offers),
        ...trace(ctx),
      });
    } catch (err) {
      await this.discardWorkbench(workbenchId, ctx);
      if (err instanceof TravelportBusinessError)
        return fail('FAILED', ['provider-rejected'], err.issues);
      throw err;
    }

    let commit: TravelportResponse;
    try {
      commit = await this.http.send({
        method: 'POST',
        path: commitPath(workbenchId),
        body: buildCommitRequest(),
        ...trace(ctx),
      });
    } catch (err) {
      if (err instanceof TravelportBusinessError)
        return fail('FAILED', ['provider-rejected'], err.issues);
      // Incierto: se relee antes de decir nada.
      return this.reconcileIssue(orderId, ctx, options, base);
    }
    const documents = documentsOf(reservationOf(commit.data)).filter((d) => d.status === 'ISSUED');
    if (documents.length === 0) return this.reconcileIssue(orderId, ctx, options, base);
    const tickets = documents.filter((d) => d.kind === 'TICKET').length;
    const outcome = tickets >= options.travelerCount ? 'ISSUED' : 'PARTIAL';
    return {
      ...base,
      outcome,
      documents,
      warnings: outcome === 'PARTIAL' ? ['partial-fulfillment'] : [],
      issues: toProviderIssues(commit.issues),
    };
  }

  private async reconcileIssue(
    orderId: string,
    ctx: SearchContext,
    options: TicketIssueOptions,
    base: Pick<TicketIssueResult, 'idempotencyKey' | 'formOfPaymentType' | 'ticketingPcc'>,
  ): Promise<TicketIssueResult> {
    try {
      const view = await this.retrieveForDisplay(orderId, ctx);
      const documents = (view.documents ?? []).filter((d) => d.status === 'ISSUED');
      const tickets = documents.filter((d) => d.kind === 'TICKET').length;
      if (tickets === 0) {
        return {
          ...base,
          outcome: 'UNVERIFIED',
          documents: [],
          warnings: ['fulfillment-not-confirmed'],
          issues: [],
        };
      }
      return {
        ...base,
        outcome: tickets >= options.travelerCount ? 'ISSUED' : 'PARTIAL',
        documents,
        warnings: ['reconciled'],
        issues: [],
      };
    } catch {
      return {
        ...base,
        outcome: 'UNVERIFIED',
        documents: [],
        warnings: ['reconciliation-failed'],
        issues: [],
      };
    }
  }

  async checkTickets(orderId: string, ctx: SearchContext): Promise<TicketCheckResult> {
    const res = await this.http.sendOk({
      method: 'GET',
      path: reservationPath(orderId),
      ...trace(ctx),
    });
    const reservation = reservationOf(res.data);
    const tickets = documentsOf(reservation).filter((d) => d.kind === 'TICKET');
    const isGds = !isNdcReservation(reservation);
    // La ventana de anulación la decide la aerolínea/BSP y TripServices no la expone, así que no
    // se puede declarar cada tiquete «anulable». Pero la anulación en lote sí existe en GDS y,
    // fuera de la ventana, Travelport la rechaza sin cobrar nada: se ofrece el intento (una
    // oferta VOID sin caducidad) y decide el proveedor (CAMP-04). Encendida con la operación
    // `void`; NDC no tiene anulación en lote. El reembolso GDS no lo soporta TripServices
    // (docs/travelport/01 §4.5).
    const voidOffer =
      this.operations.has('void') &&
      isGds &&
      tickets.length > 0 &&
      tickets.every((d) => d.status === 'ISSUED');
    return {
      checkedAt: this.now().toISOString(),
      tickets: tickets.map((d) => ({
        number: d.number,
        voidable: d.status === 'ISSUED' ? 'unknown' : 'no',
        refundable: 'no',
      })),
      cancelOffers: voidOffer
        ? [{ offerRef: `travelport:batch-void:${orderId}`, kind: 'VOID' }]
        : [],
    };
  }
}

function requireRef(offer: Offer): TravelportOfferRef {
  const ref = readOfferRef(offer);
  if (ref === undefined)
    throw new TravelportOperationNotSupportedError('offer-from-another-provider');
  return ref;
}

function trace(ctx: SearchContext): Pick<TravelportRequest, 'traceId'> {
  return ctx.requestId === undefined ? {} : { traceId: ctx.requestId };
}

function issueCode(i: TravelportIssue): string {
  return `travelport-${i.severity.toLowerCase()}-${i.sourceCode ?? 'unknown'}`;
}

function summarize(codes: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of codes) out[c] = (out[c] ?? 0) + 1;
  return out;
}

/** `FormOfPaymentResponse.FormOfPayment.Identifier.value` (DevKit v26.11.1). */
function formOfPaymentIdOf(data: unknown): string | undefined {
  for (const key of ['FormOfPaymentResponse', 'FormofPaymentResponse']) {
    const root = unwrap(data, key);
    const id = identifierOf(obj(root?.['FormOfPayment'])) ?? identifierOf(obj(root?.[key]));
    if (id !== undefined) return id;
  }
  return undefined;
}

/** Antes del commit nada existe en el GDS: cualquier fallo es un rechazo limpio. */
function declined(err: unknown): OrderCreateDeclinedError {
  if (err instanceof OrderCreateDeclinedError) return err;
  const codes =
    err instanceof TravelportApiError && err.issues.length > 0
      ? err.issues
          .filter((i) => i.severity === 'ERROR')
          .map((i) => `${i.sourceId ?? 'API'}/${i.sourceCode ?? 'UNKNOWN'}`)
      : [NOT_COMMITTED];
  return new OrderCreateDeclinedError(
    'Travelport no confirmó la reserva; no quedó nada reservado',
    codes.length > 0 ? codes : [NOT_COMMITTED],
    { cause: err },
  );
}

/** El «no hay ofertas» de la búsqueda: rango 9000 (búsqueda) y un mensaje de ausencia, no de fallo. */
const NO_OFFERS =
  /NO (OFFERS|FARES|AVAILABILITY|FLIGHTS?|ITINERAR(Y|IES)) (FOUND|AVAILABLE|EXIST)/i;
function isNoOffers(i: TravelportIssue): boolean {
  return i.sourceCode === '9000' && NO_OFFERS.test(i.message ?? '');
}

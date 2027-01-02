import { Injectable, Logger, Optional } from '@nestjs/common';
import type { HotelRoompack, Money } from '@sales-travel/canonical';
import type { HotelRateConditionCategory, HotelRateSignal } from '@sales-travel/domain';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service.js';
import { BookingPermissionsService } from '../booking-permissions/booking-permissions.service.js';
import { BrandingService } from '../branding/branding.service.js';
import { GovernancePaymentsService } from '../governance/governance-payments.service.js';
import type { BookingHoldPreview } from '../portfolios/booking-hold.js';
import { PortfoliosService } from '../portfolios/portfolios.service.js';
import { PricingService, rulesForCurrency } from '../pricing/pricing.service.js';
import { HotelProviderRegistry } from '../providers/hotel-provider.registry.js';
import {
  supportsHotelPrebookContext,
  type HotelAccountEnvironment,
  type HotelOfferInvalidation,
  type HotelPrebookWithContext,
  type HotelPriceDirection,
  type HotelRateConditionChange,
  type HotelRepriceComparison,
  type HotelRepriceOutcome,
} from '../providers/hotel-provider.types.js';
import { CircuitBreakerService } from '../search/circuit-breaker.service.js';
import { providerAccountIssueEvent } from './hotel-account-issues.js';
import { agencyBookingContact } from './hotel-booking-contact.js';
import { HotelNonRefundableBlockedError } from './hotel-booking-errors.js';
import { HOTEL_EVENTS } from './hotel-events.js';
import { effectiveNonRefundable, type HotelNonRefundableTerms } from './hotel-non-refundable.js';
import { HotelPrebookSnapshotStore } from './hotel-prebook-snapshot.store.js';
import { hotelHoldQuoteOf, priceRoompack } from './hotel-pricing.js';
import { HotelProviderCapabilityError } from './hotel-provider-errors.js';
import { roomAmenitiesOf } from './hotel-room-amenities.js';
import {
  HotelSearchContextStore,
  HotelSearchNationalityMissingError,
  type HotelOfferReference,
  type ResolvedHotelSearchOffer,
} from './hotel-search-context.store.js';

/** Lo que ve el vendedor de la comparación C1: códigos y netos, nunca texto del proveedor. */
export interface HotelPrebookRepricing {
  readonly outcome: HotelRepriceOutcome;
  readonly price: HotelPriceDirection;
  readonly changes: readonly HotelRateConditionChange[];
  readonly previousTotal: Money;
  readonly currentTotal: Money;
}

/** Una condición de la tarifa como se muestra: el texto saneado, nunca el original (RF-16). */
export interface HotelPrebookCondition {
  readonly category: HotelRateConditionCategory;
  readonly text: string;
}

/**
 * Lo que el Book le va a exigir a la agencia y el PreBook ya puede decir, para que el vendedor no
 * cargue huéspedes de una reserva que se va a rechazar. Por ahora, el contacto de soporte que viaja
 * al proveedor (`hotel-booking-contact.ts`): `missing` es justo lo que el Book rechaza con
 * `AGENCY_CONTACT_MISSING`.
 */
export interface HotelPrebookBookingReadiness {
  readonly agencyContact: 'ok' | 'missing';
}

/** La respuesta de `POST /hotels/prebook` con el cuerpo neutral. */
export interface HotelPrebookResponse {
  /** Con esto se pide el Book: lo demás queda en el servidor. */
  readonly prebookRef: string;
  readonly providerCode: string;
  readonly hotelId: string;
  /** Hasta cuándo se puede reservar sin volver a buscar (RF-09): no lo mueve el PreBook. */
  readonly expiresAt: string;
  /** Políticas finales del PreBook y precio de venta sobre el neto revalidado (`pricing`). */
  readonly roompack: HotelRoompack;
  readonly rateConditions: readonly HotelPrebookCondition[];
  /** Arriba del paso previo a confirmar (RF-16 CA-3); el Book bloquea `PACKAGE_WITH_FLIGHT_ONLY`. */
  readonly signals: readonly HotelRateSignal[];
  /** Si no es `UNCHANGED`, se muestra antes de seguir (RF-15 CA-3). */
  readonly repricing: HotelPrebookRepricing;
  readonly warnings: readonly string[];
  /**
   * Si la cartera de la agencia en la moneda de la tarifa cubriría hoy el precio de venta (RF-23):
   * la web no deja cargar huéspedes para una reserva que se va a rechazar. Es un aviso, no una
   * promesa: el Book vuelve a decidir con la cartera bloqueada. Sin saldo ni cupo. Ausente si no se
   * pudo leer la cartera: el PreBook no se cae por eso.
   */
  readonly funding?: BookingHoldPreview;
  /**
   * Presente si la tarifa es no reembolsable EN LOS HECHOS con la política final del PreBook y la
   * hora de ahora: declarada, o reembolsable con el 100 % ya vigente (`hotel-non-refundable.ts`).
   * La web pinta el aviso con el monto exacto y el Book exige `nonRefundableAcknowledged`.
   */
  readonly nonRefundable?: HotelNonRefundableTerms;
  /**
   * El entorno de la cuenta que revalidó la tarifa, si el proveedor lo declara. Con `test` el
   * checkout avisa que la reserva no es real: no le asegura una habitación al cliente.
   */
  readonly providerEnvironment?: HotelAccountEnvironment;
  /**
   * Si la agencia tiene hoy lo que el Book le va a exigir. Es un aviso, como `funding`: el Book
   * vuelve a decidir con el mismo predicado. Ausente si no se pudo leer: el PreBook no se cae por
   * eso.
   */
  readonly bookingReadiness?: HotelPrebookBookingReadiness;
  /**
   * Los servicios de cada habitación que dio el PreBook, una lista por habitación en el orden de
   * `roompack.rooms` (`hotel-room-amenities.ts`: hasta 60 por habitación, 80 caracteres cada uno,
   * sin repetidos). Para distinguir habitaciones antes de reservar: no entran en `repricing` ni en el
   * snapshot del Book. Ausente si el proveedor no los da.
   */
  readonly roomAmenities?: readonly (readonly string[])[];
}

const OPERATION = 'la revalidación de una tarifa de su búsqueda (se revalida con su flujo propio)';

/** El nombre de la clase del error para el log, nunca su mensaje. */
function errorNameOf(err: unknown): string {
  return err instanceof Error ? err.name.slice(0, 64) : 'UnknownError';
}

function repricingOf(comparison: HotelRepriceComparison): HotelPrebookRepricing {
  return {
    outcome: comparison.outcome,
    price: comparison.price,
    changes: [...comparison.changes],
    previousTotal: { ...comparison.previousTotal },
    currentTotal: { ...comparison.currentTotal },
  };
}

/**
 * PreBook de una tarifa buscada, con revalidación y snapshot en el servidor (docs/tbo/09 PR-4.5;
 * 08 RF-15, RF-12 con el valor de PreBook y RF-09 CA-2; 03 §2 y §5.1).
 *
 * El navegador sólo dice de qué proveedor, de qué búsqueda y cuál (RF-08 CA-4). En orden, y todo
 * lo que rechaza lo rechaza ANTES de llamar al proveedor:
 *
 * 1. **Proveedor por su código** con `registry.byCode`, como vuelos con `priceOffer`: la tarifa ya
 *    la emitió él, así que el flag `opt-in` no se vuelve a mirar. Un proveedor sin PreBook por
 *    contexto (Despegar) responde 400: el suyo sigue siendo el de `choiceId` (D-TBO-08 A).
 * 2. **Contexto de búsqueda** del tenant: vigente, de este tenant (uno ajeno responde igual que uno
 *    vencido, 409, para no confirmar que existe), con la tarifa dentro, no descartada antes y
 *    buscada con la cuenta que va a revalidar.
 * 3. **Nacionalidad**: un proveedor que tarifa por ella no revalida una búsqueda hecha sin ella.
 * 4. **PreBook por el circuito** del proveedor y de su cuenta. El servidor no suma reintentos: los
 *    decide el cliente HTTP del ACL (RF-15 CA-4). Si el proveedor dice que la tarifa ya no está,
 *    se marca; si dice que su sesión venció, se olvida la búsqueda (RF-09 CA-2).
 * 5. **C1** la hace el adapter contra lo que mostró la búsqueda (decimal exacta, sin tolerancia).
 * 6. **Precio de venta** con el waterfall `hotels` y el piso del proveedor sobre el neto y el piso
 *    DEL PreBook (RF-12).
 * 7. **Snapshot aceptable** por `prebookRef`, y `HotelOfferRepriced` si C1 no dio `UNCHANGED`.
 * 8. **Aviso de cartera** (RF-23): si la agencia no tiene cartera en la moneda de la tarifa, la
 *    tiene suspendida o no le alcanza para el precio de venta, se dice ya, antes de que el vendedor
 *    cargue huéspedes. No rechaza el PreBook: el que rechaza, sin llamar al proveedor, es el Book.
 * 9. **Contacto de soporte** de la agencia, con el mismo predicado del Book (`agencyBookingContact`):
 *    sin email y teléfono internacional, el Book rechaza con `AGENCY_CONTACT_MISSING`, así que se
 *    avisa acá, junto con la cartera. Tampoco rechaza el PreBook.
 * 10. **Servicios de cada habitación** que dio el PreBook, con el tope del contrato con la web, para
 *    distinguir habitaciones antes de reservar. Fuera de C1 y del snapshot: no deciden nada.
 *
 * **Tarifas no reembolsables** (pedido del founder del 2026-09-29). Si quien financia a la agencia
 * se las bloqueó (0055), el PreBook se rechaza con `NON_REFUNDABLE_BLOCKED`: antes de llamar al
 * proveedor si la búsqueda ya la mostró no reembolsable, y después, sin guardar snapshot, si lo es
 * con la política final (o con el 100 % ya vigente). Si no está bloqueada, la respuesta lleva
 * `nonRefundable` con el 100 % en el precio de venta.
 */
@Injectable()
export class HotelPrebookService {
  private readonly logger = new Logger(HotelPrebookService.name);

  constructor(
    private readonly registry: HotelProviderRegistry,
    private readonly searchContexts: HotelSearchContextStore,
    private readonly snapshots: HotelPrebookSnapshotStore,
    private readonly pricing: PricingService,
    private readonly breaker: CircuitBreakerService,
    private readonly audit: AuditService,
    private readonly portfolios: PortfoliosService,
    private readonly permissions: BookingPermissionsService,
    private readonly branding: BrandingService,
    /** Gobierno de formas de pago (0089). En la app siempre está. */
    @Optional() private readonly governance?: GovernancePaymentsService,
  ) {}

  async prebook(
    tenantId: string,
    reference: HotelOfferReference,
    actorUserId: string | undefined,
  ): Promise<HotelPrebookResponse> {
    const provider = await this.registry.byCodeForOffer(tenantId, reference.providerCode);
    const { code, adapter, circuit, searchProfile } = provider;
    if (!supportsHotelPrebookContext(adapter)) {
      throw new HotelProviderCapabilityError(code, OPERATION);
    }
    // Lo mismo que exige el Book, dicho antes de que el vendedor cargue a los huéspedes.
    if (adapter.bookPaymentMethod !== undefined) {
      await this.governance?.assertEnabled(tenantId, code, adapter.bookPaymentMethod);
    }

    const offer = await this.searchContexts.resolveOffer(
      tenantId,
      reference,
      adapter.searchAccount,
    );
    if (searchProfile.requiresGuestNationality === true && offer.guestNationality === undefined) {
      throw new HotelSearchNationalityMissingError();
    }
    // La búsqueda ya la mostró no reembolsable: si la agencia no puede venderlas, no se pregunta nada
    // al proveedor. Una que la búsqueda mostró reembolsable se decide con la política final.
    let blocked: boolean | undefined;
    if (!offer.pack.seen.refundable) {
      blocked = await this.blocksNonRefundable(tenantId);
      if (blocked) throw new HotelNonRefundableBlockedError();
    }

    let found: HotelPrebookWithContext;
    try {
      found = await this.breaker.execute(
        code,
        () =>
          adapter.prebookWithContext(
            {
              searchId: offer.searchId,
              hotelId: offer.pack.hotelId,
              offerRef: offer.pack.offerRef,
              searchSentAt: offer.searchSentAt,
              rooms: offer.rooms,
              baseline: { stage: 'C1', totalText: offer.pack.totalText, seen: offer.pack.seen },
              ...(offer.pack.providerData === undefined
                ? {}
                : { providerData: offer.pack.providerData }),
            },
            { tenantId },
          ),
        circuit,
      );
    } catch (err) {
      await this.invalidate(tenantId, code, offer, adapter.offerInvalidatedBy(err));
      // RF-23: un `300` puede llegar ya en el PreBook con `Limit` (03 §6); el aviso es para el
      // dueño de la cuenta y no puede tapar el error que ve el vendedor.
      const issue = providerAccountIssueEvent({
        provider,
        err,
        sellerTenantId: tenantId,
        ...(actorUserId === undefined ? {} : { actorUserId }),
        stage: 'prebook',
      });
      if (issue !== undefined) await this.audit.emit(issue).catch(() => undefined);
      throw err;
    }

    // Un fijo sólo se suma en su propia moneda (0111): el de un consolidador en COP no cae en
    // una tarifa en PEN.
    const rules = rulesForCurrency(
      await this.pricing.getApplicableRules(tenantId, 'hotels'),
      found.result.roompack.price.total.currency,
      undefined,
    );
    const priced = priceRoompack(found.result.roompack, rules, tenantId);
    // `raw` viaja al navegador: sólo la clave de la búsqueda, lo ponga el ACL o no (RF-08 CA-5).
    const roompack: HotelRoompack = {
      ...priced,
      provider: { ...priced.provider, raw: { searchId: offer.searchId } },
    };

    // Con la política FINAL: una que la búsqueda mostró reembolsable puede no serlo, o cobrar ya el
    // 100 %. Bloqueada, no queda snapshot con el que reservarla.
    const nonRefundable = effectiveNonRefundable(roompack, Date.now());
    if (nonRefundable !== undefined && (blocked ?? (await this.blocksNonRefundable(tenantId)))) {
      throw new HotelNonRefundableBlockedError();
    }

    const prebookRef = randomUUID();
    await this.snapshots.save({
      prebookRef,
      tenantId,
      providerCode: code,
      searchId: offer.searchId,
      account: { ...offer.account },
      hotelId: found.pack.hotelId,
      offerRef: found.pack.offerRef,
      totalText: found.pack.totalText,
      currency: found.pack.currency,
      ...(found.pack.providerData === undefined ? {} : { providerData: found.pack.providerData }),
      checkinDate: offer.checkinDate,
      checkoutDate: offer.checkoutDate,
      rooms: offer.rooms.map((r) => ({ adults: r.adults, childrenAges: [...r.childrenAges] })),
      ...(offer.guestNationality === undefined ? {} : { guestNationality: offer.guestNationality }),
      searchSentAt: offer.searchSentAt,
      expiresAt: offer.expiresAt,
      roompack,
      rateConditions: found.result.rateConditions.map((c) => ({ ...c })),
      signals: [...found.result.signals],
      rateConditionsHash: found.rateConditionsHash,
      comparison: { ...found.comparison, changes: [...found.comparison.changes] },
      createdAt: Date.now(),
    });

    const repricing = repricingOf(found.comparison);
    if (repricing.outcome !== 'UNCHANGED') {
      await this.audit.emit({
        eventType: HOTEL_EVENTS.offerRepriced,
        tenantId,
        actorUserId,
        aggregateType: 'hotel_prebook',
        aggregateId: prebookRef,
        payload: {
          vertical: 'hotels',
          provider: code,
          hotelId: found.pack.hotelId,
          stage: found.comparison.stage,
          ...repricing,
        },
      });
    }

    // Las dos lecturas son avisos independientes y ninguna se cae: van a la par. Con la cuenta de
    // pruebas el Book no retiene cartera, así que no hay nada que avisar de ella.
    const [funding, bookingReadiness] = await Promise.all([
      provider.accountEnvironment === 'test'
        ? undefined
        : this.fundingOf(tenantId, code, offer.account.accountId, roompack),
      this.bookingReadinessOf(tenantId, code),
    ]);
    const roomAmenities = this.roomAmenitiesOf(code, found.roomAmenities, roompack.rooms.length);
    return {
      prebookRef,
      providerCode: code,
      hotelId: found.pack.hotelId,
      expiresAt: new Date(offer.expiresAt).toISOString(),
      roompack,
      rateConditions: found.result.rateConditions.map(({ category, text }) => ({ category, text })),
      signals: [...found.result.signals],
      repricing,
      warnings: [...found.result.warnings],
      ...(funding === undefined ? {} : { funding }),
      ...(nonRefundable === undefined ? {} : { nonRefundable }),
      ...(provider.accountEnvironment === undefined
        ? {}
        : { providerEnvironment: provider.accountEnvironment }),
      ...(bookingReadiness === undefined ? {} : { bookingReadiness }),
      ...(roomAmenities === undefined ? {} : { roomAmenities }),
    };
  }

  /**
   * Los servicios por habitación con el tope del contrato con la web. Si el adapter no da una lista
   * por habitación, no hay forma de saber de cuál es cada una: salen sin servicios antes que con los
   * de otra habitación, y queda el aviso para quien mantiene el adapter.
   */
  private roomAmenitiesOf(
    providerCode: string,
    lists: readonly (readonly string[])[] | undefined,
    rooms: number,
  ): string[][] | undefined {
    if (lists === undefined) return undefined;
    if (lists.length !== rooms) {
      this.logger.warn(
        `hotels.prebook.room_amenities_mismatch provider=${providerCode} lists=${lists.length} rooms=${rooms}`,
      );
      return undefined;
    }
    return roomAmenitiesOf(lists);
  }

  /**
   * Si quien financia a la agencia le bloqueó las tarifas no reembolsables (0055), a ella o a un
   * nivel de arriba. Un fallo de lectura sube: no se ofrece reservar sin saberlo.
   */
  private async blocksNonRefundable(tenantId: string): Promise<boolean> {
    const policy = await this.permissions.nonRefundableRates(tenantId);
    return policy.effective === 'blocked';
  }

  /**
   * El aviso de cartera sobre el precio de VENTA revalidado, que es lo que el Book retiene, en la
   * cartera de la agencia y en las de su red hasta el dueño de la cuenta (0060). Si no se puede
   * leer, o la base no lo puede evaluar, el PreBook sale igual sin el aviso: el Book decide de todos
   * modos. Si bloquea un nivel de la red, ese nivel recibe el aviso (la web frena acá al vendedor).
   */
  private async fundingOf(
    tenantId: string,
    providerCode: string,
    accountId: string,
    roompack: HotelRoompack,
  ): Promise<BookingHoldPreview | undefined> {
    try {
      return await this.portfolios.previewBookingHold(
        tenantId,
        hotelHoldQuoteOf(roompack, providerCode, accountId),
        { reportNetworkBlock: true },
      );
    } catch (err) {
      // Sin el mensaje: el de la base puede citar ids del tenant.
      this.logger.warn(
        `hotels.prebook.funding_check_failed provider=${providerCode} error=${errorNameOf(err)}`,
      );
      return undefined;
    }
  }

  /**
   * El contacto de soporte con la herencia de marca (0030) y el MISMO predicado que el Book, para
   * que el aviso y el rechazo no se separen. Si no se puede leer, sale sin el aviso: el Book decide
   * de todos modos.
   */
  private async bookingReadinessOf(
    tenantId: string,
    providerCode: string,
  ): Promise<HotelPrebookBookingReadiness | undefined> {
    try {
      const contact = agencyBookingContact(await this.branding.resolveSupportContact(tenantId));
      return { agencyContact: contact === undefined ? 'missing' : 'ok' };
    } catch (err) {
      this.logger.warn(
        `hotels.prebook.agency_contact_check_failed provider=${providerCode} error=${errorNameOf(err)}`,
      );
      return undefined;
    }
  }

  /**
   * Lo que el error del proveedor deja inservible, marcado ANTES de relanzarlo: el próximo intento
   * responde sin volver a preguntarle. Si la marca falla, se pierde la marca y no el error: el
   * vendedor tiene que ver lo que dijo el proveedor.
   */
  private async invalidate(
    tenantId: string,
    providerCode: string,
    offer: ResolvedHotelSearchOffer,
    scope: HotelOfferInvalidation | undefined,
  ): Promise<void> {
    if (scope === undefined) return;
    try {
      if (scope === 'search') {
        await this.searchContexts.forget(tenantId, offer.searchId);
      } else {
        await this.searchContexts.invalidateOffer(tenantId, offer.searchId, offer.pack.offerRef);
      }
    } catch {
      // Sin el error: el mensaje de un almacén externo puede citar la clave, que lleva el tenant.
      this.logger.warn(
        `hotels.prebook.invalidation_failed provider=${providerCode} scope=${scope}`,
      );
    }
  }
}

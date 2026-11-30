import { NotFoundException } from '@nestjs/common';
import type {
  BoardType,
  HotelCancellation,
  HotelFee,
  HotelOffer,
  HotelRoomOccupancy,
  HotelRoompack,
  HotelSearchCriteria,
  Money,
} from '@sales-travel/canonical';
import type {
  HotelBookRequest,
  HotelBookResult,
  HotelBookingRoomGuests,
  HotelBookingView,
  HotelCancelRequest,
  HotelCancelResult,
  HotelPrebookRequest,
  HotelPrebookResult,
  HotelRateSignal,
  SearchContext,
} from '@sales-travel/domain';
import { checkTboBookGuests } from '@sales-travel/tbo-hotels';
import { createHash, randomBytes } from 'node:crypto';
import {
  compareDespegarRates,
  moneyText,
} from '../providers-despegar/despegar-hotel-context.adapter.js';
import type {
  HotelAccountEnvironment,
  HotelAccountEnvironmentPort,
  HotelBookContextRequest,
  HotelBookFailure,
  HotelBookWithContext,
  HotelBookingContextPort,
  HotelGuestCheck,
  HotelOfferInvalidation,
  HotelPrebookContextPort,
  HotelPrebookContextRequest,
  HotelPrebookWithContext,
  HotelProviderAccountFingerprint,
  HotelProviderAdapter,
  HotelProviderCapabilities,
  HotelProviderFactory,
  HotelSearchContextPort,
  HotelSearchPackContext,
  HotelSearchProfile,
  HotelSearchWithContext,
} from '../providers/hotel-provider.types.js';
import type { TenantAdapter } from '../providers/provider.types.js';

/**
 * INF-4 (docs/qa/01 §7): un proveedor de hoteles FALSO para el stack E2E, gemelo de
 * `fake-flights`. Deja probar la venta de hoteles de punta a punta —búsqueda, revalidación (C1),
 * reserva con su segunda revalidación (C2), lectura y cancelación— y los rechazos previos que con
 * TBO test no se alcanzan (toda tarifa de esa cuenta es de paquete, Q-31).
 *
 * Sólo se registra con `FAKE_PROVIDERS=1` y `APP_VERSION=e2e` (`fakeProvidersEnabled`). Su cuenta
 * es una fila real de `provider_accounts` sembrada por el stack E2E (la orden la referencia por
 * FK), sin secreto: el falso no descifra nada, lee la fila con las mismas funciones de resolución
 * que la bóveda (`resolve_provider_account` y `resolve_order_provider_account`).
 *
 * Catálogo: Medellín (`MDE`) con un hotel por perilla. Cada tarifa lleva su perilla en la
 * referencia:
 *
 * - FK-1 «Hotel Falso Estable»: `OK` reembolsable sólo alojamiento y `NR` no reembolsable con
 *   desayuno; el precio no cambia;
 * - FK-2 «Hotel Falso Paquete»: `PKG`, el PreBook la marca sólo de paquete con aéreo;
 * - FK-3 «Hotel Falso Cargos»: `CARGO`, con una tasa a pagar en el hotel;
 * - FK-4 «Hotel Falso Cambia»: `SUBE` (+5 % en la revalidación del Book) y `BAJA` (−5 %).
 *
 * Una búsqueda con 7 adultos en la primera habitación vence a los 40 s: deja probar el PreBook por
 * vencer sin esperar media hora.
 *
 * El Book decide por el apellido del primer huésped: RECHAZO → rechazo cierto, INCIERTO → el
 * proveedor no contesta (desenlace incierto), PENDIENTE → queda pendiente y la lectura la confirma;
 * cualquier otro → confirmada. Los nombres pasan las mismas reglas que TBO (ASCII, 2–40 letras, sin
 * números, sin duplicados).
 */
export const FAKE_HOTELS_CODE = 'fake-hotels';

export const FAKE_HOTEL_KNOBS = {
  city: 'MDE',
  rejectSurname: 'RECHAZO',
  uncertainSurname: 'INCIERTO',
  pendingSurname: 'PENDIENTE',
  /** Con estos adultos en la primera habitación, la búsqueda vence enseguida (HOT-10). */
  shortLivedAdults: 7,
} as const;

export type FakeHotelRate = 'OK' | 'NR' | 'PKG' | 'CARGO' | 'SUBE' | 'BAJA';

interface FakeHotel {
  readonly hotelId: string;
  readonly name: string;
  readonly stars: number;
  readonly address: string;
  readonly location: { lat: number; lng: number };
  readonly rates: readonly FakeHotelRate[];
}

/** El catálogo, el mismo que siembra `apps/web-b2b/e2e/env/seed.sql`. */
export const FAKE_HOTELS: readonly FakeHotel[] = [
  {
    hotelId: 'FK-1',
    name: 'Hotel Falso Estable',
    stars: 4,
    address: 'Calle 10 # 40-20, El Poblado',
    location: { lat: 6.2087, lng: -75.5679 },
    rates: ['OK', 'NR'],
  },
  {
    hotelId: 'FK-2',
    name: 'Hotel Falso Paquete',
    stars: 3,
    address: 'Carrera 43A # 1-50, El Poblado',
    location: { lat: 6.2101, lng: -75.5712 },
    rates: ['PKG'],
  },
  {
    hotelId: 'FK-3',
    name: 'Hotel Falso Cargos',
    stars: 3,
    address: 'Calle 33 # 65-10, Laureles',
    location: { lat: 6.2442, lng: -75.5912 },
    rates: ['CARGO'],
  },
  {
    hotelId: 'FK-4',
    name: 'Hotel Falso Cambia',
    stars: 5,
    address: 'Carrera 70 # 44-30, Laureles',
    location: { lat: 6.2518, lng: -75.5884 },
    rates: ['SUBE', 'BAJA'],
  },
];

/**
 * HOT-06: Cartagena (`CTG`) con más hoteles que un tramo de búsqueda (100), para ver la lista de
 * a 20, «Mostrar 20 más», «Ver más hoteles» y el orden y los filtros. Estrellas y precio varían
 * con el número; todos con la tarifa `OK`. `FK-101` es el más barato y `FK-102` el más caro.
 */
export const FAKE_FILLER_CITY = 'CTG';
export const FAKE_FILLER_COUNT = 105;

function fillerHotel(i: number): FakeHotel & { readonly priceFactor: number } {
  const n = 101 + i;
  return {
    hotelId: `FK-${n}`,
    name: `Hotel Relleno ${n}`,
    stars: 1 + (i % 5),
    address: `Calle ${n} # ${10 + (i % 40)}-${i % 90}, Bocagrande`,
    location: { lat: 10.39 + (i % 10) * 0.002, lng: -75.55 + Math.floor(i / 10) * 0.002 },
    rates: ['OK'],
    priceFactor: i === 0 ? 0.4 : i === 1 ? 3 : 0.5 + ((i * 37) % 100) / 100,
  };
}

export const FAKE_FILLER_HOTELS: readonly (FakeHotel & { readonly priceFactor: number })[] =
  Array.from({ length: FAKE_FILLER_COUNT }, (_, i) => fillerHotel(i));

const CATALOG: readonly FakeHotel[] = [...FAKE_HOTELS, ...FAKE_FILLER_HOTELS];
const PRICE_FACTOR = new Map(FAKE_FILLER_HOTELS.map((h) => [h.hotelId, h.priceFactor]));

const RATE_LABEL: Record<FakeHotelRate, { room: string; board: BoardType; factor: number }> = {
  OK: { room: 'Habitación estándar', board: 'RO', factor: 1 },
  NR: { room: 'Habitación estándar no reembolsable', board: 'BB', factor: 0.9 },
  PKG: { room: 'Habitación superior (paquete)', board: 'BB', factor: 1.1 },
  CARGO: { room: 'Habitación doble', board: 'RO', factor: 1 },
  SUBE: { room: 'Suite que sube', board: 'HB', factor: 1.3 },
  BAJA: { room: 'Suite que baja', board: 'HB', factor: 1.2 },
};

/** Cuánto cambia el total en la revalidación del Book (C2). */
const C2_FACTOR: Partial<Record<FakeHotelRate, number>> = { SUBE: 1.05, BAJA: 0.95 };

/** Neto por noche y habitación, en unidades menores. */
const NIGHTLY_MINOR: Readonly<Record<string, number>> = { COP: 25_000_000, USD: 8_000 };

const SEARCH_TTL_MS = 30 * 60_000;
const SHORT_SEARCH_TTL_MS = 40_000;
const PREBOOK_TTL_MS = 10 * 60_000;
/** Lo que la pantalla muestra de cada tarifa, como TBO (RF-09): la búsqueda + 27 min. */
const OFFER_TTL_MS = 27 * 60_000;

const CAPABILITIES: HotelProviderCapabilities = {
  retrieve: true,
  cancel: true,
  retrieveByClientReference: true,
  reconcileByDate: false,
  hcn: false,
};

const SEARCH_PROFILE: HotelSearchProfile = {
  idSpace: 'provider',
  maxHotelsPerSearch: 100,
  catalogOrder: 'relevance',
  // HOT-05: un tope más estrecho que el del borde, para ver al proveedor fuera con su motivo.
  occupancy: { maxRooms: 4, maxChildrenPerRoom: 2 },
};

const OFFER_RE = /^FKH-(FK-\d+)-(OK|NR|PKG|CARGO|SUBE|BAJA)-([A-Za-z0-9]+)$/;

/** Lo que el falso necesita volver a leer de una tarifa: la estadía y la perilla. */
interface FakeStay {
  readonly hotelId: string;
  readonly rate: FakeHotelRate;
  readonly checkinDate: string;
  readonly checkoutDate: string;
  readonly currency: string;
  readonly rooms: readonly HotelRoomOccupancy[];
}

export class FakeHotelInputError extends Error {
  constructor(readonly reason: string) {
    super(`fake-hotels: ${reason}`);
    this.name = 'FakeHotelInputError';
  }
}

export class FakeHotelOfferGoneError extends Error {
  constructor() {
    super('fake-hotels: la tarifa ya no está disponible');
    this.name = 'FakeHotelOfferGoneError';
  }
}

export class FakeHotelRejectedError extends Error {
  constructor() {
    super('fake-hotels: el hotel rechazó la reserva');
    this.name = 'FakeHotelRejectedError';
  }
}

export class FakeHotelTimeoutError extends Error {
  constructor() {
    super('fake-hotels: el proveedor no contestó');
    this.name = 'FakeHotelTimeoutError';
  }
}

function nightsOf(checkin: string, checkout: string): number {
  return Math.max(1, Math.round((Date.parse(checkout) - Date.parse(checkin)) / 86_400_000));
}

function moneyOf(amountMinor: number, currency: string): Money {
  // En unidades enteras de la moneda: el total se compara con el texto que vio la búsqueda.
  return { amountMinor: Math.round(amountMinor / 100) * 100, currency };
}

function totalOf(stay: FakeStay, stage: 'search' | 'C1' | 'C2'): Money {
  const nightly = NIGHTLY_MINOR[stay.currency] ?? NIGHTLY_MINOR['USD']!;
  const base =
    nightly *
    RATE_LABEL[stay.rate].factor *
    (PRICE_FACTOR.get(stay.hotelId) ?? 1) *
    nightsOf(stay.checkinDate, stay.checkoutDate) *
    stay.rooms.length;
  const factor = stage === 'C2' ? (C2_FACTOR[stay.rate] ?? 1) : 1;
  return moneyOf(base * factor, stay.currency);
}

function cancellationOf(
  stay: FakeStay,
  source: 'search-indicative' | 'prebook-final',
): HotelCancellation {
  if (stay.rate === 'NR') {
    return {
      refundable: false,
      status: 'non_refundable',
      rules: [{ type: 'Percentage', penaltyPercentage: 100 }],
      policySource: source,
    };
  }
  const deadline = new Date(Date.parse(stay.checkinDate) - 2 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return {
    refundable: true,
    status: 'fully_refundable',
    rules: [
      {
        type: 'Percentage',
        penaltyPercentage: 100,
        fromLocalDateTime: `${deadline}T12:00:00`,
      },
    ],
    policySource: source,
    freeCancellationUntilLocal: `${deadline}T11:59:59`,
  };
}

function atPropertyOf(stay: FakeStay): HotelFee[] | undefined {
  if (stay.rate !== 'CARGO') return undefined;
  const amount = stay.currency === 'COP' ? 4_000_000 : 1_500;
  return [
    {
      description: 'Tasa municipal por estadía',
      amount: { amountMinor: amount, currency: stay.currency },
    },
  ];
}

function roompackOf(
  stay: FakeStay,
  offerRef: string,
  stage: 'search' | 'C1' | 'C2',
): HotelRoompack {
  const label = RATE_LABEL[stay.rate];
  const total = totalOf(stay, stage);
  const charges = atPropertyOf(stay);
  return {
    id: offerRef,
    provider: { name: FAKE_HOTELS_CODE, offerRef },
    board: label.board,
    rooms: stay.rooms.map((r, i) => ({
      name: label.room,
      reference: i,
      bedOptions: ['1 cama doble'],
      occupancy: { adults: r.adults, childrenAges: [...r.childrenAges] },
    })),
    cancellation: cancellationOf(stay, stage === 'search' ? 'search-indicative' : 'prebook-final'),
    price: { total, taxesDetail: [] },
    ...(charges === undefined ? {} : { atPropertyCharges: charges }),
  };
}

function stayOf(data: unknown, offerRef: string): FakeStay {
  const m = OFFER_RE.exec(offerRef);
  const d = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const rooms = Array.isArray(d['rooms']) ? (d['rooms'] as HotelRoomOccupancy[]) : undefined;
  if (
    m === null ||
    typeof d['checkinDate'] !== 'string' ||
    typeof d['checkoutDate'] !== 'string' ||
    typeof d['currency'] !== 'string' ||
    rooms === undefined
  ) {
    throw new FakeHotelInputError('missing-choice');
  }
  return {
    hotelId: m[1]!,
    rate: m[2] as FakeHotelRate,
    checkinDate: d['checkinDate'],
    checkoutDate: d['checkoutDate'],
    currency: d['currency'],
    rooms: rooms.map((r) => ({ adults: r.adults, childrenAges: [...r.childrenAges] })),
  };
}

function providerDataOf(
  stay: FakeStay,
): Record<string, string | { adults: number; childrenAges: number[] }[]> {
  return {
    checkinDate: stay.checkinDate,
    checkoutDate: stay.checkoutDate,
    currency: stay.currency,
    rooms: stay.rooms.map((r) => ({ adults: r.adults, childrenAges: [...r.childrenAges] })),
  };
}

interface FakeHotelBooking {
  providerBookingId: string;
  bookingReference: string;
  status: 'CONFIRMED' | 'PENDING' | 'CANCELLED';
}

/** Las reservas del proceso: las comparten todos los adapters, sea cual sea la cuenta. */
export class FakeHotelBookings {
  private readonly byId = new Map<string, FakeHotelBooking>();
  private readonly byReference = new Map<string, FakeHotelBooking>();

  add(b: FakeHotelBooking): void {
    this.byId.set(b.providerBookingId, b);
    this.byReference.set(b.bookingReference, b);
  }

  byProviderId(id: string): FakeHotelBooking | undefined {
    return this.byId.get(id);
  }

  byClientReference(ref: string): FakeHotelBooking | undefined {
    return this.byReference.get(ref);
  }
}

function viewOf(b: FakeHotelBooking | undefined): HotelBookingView {
  if (b === undefined) return { found: false, warnings: [] };
  // Una pendiente se confirma en cuanto alguien la lee: la verificación la cierra.
  if (b.status === 'PENDING') b.status = 'CONFIRMED';
  return {
    found: true,
    providerBookingId: b.providerBookingId,
    bookingReference: b.bookingReference,
    status: b.status,
    providerStatus: b.status,
    warnings: [],
  };
}

export class FakeHotelsAdapter
  implements
    HotelProviderAdapter,
    HotelSearchContextPort,
    HotelPrebookContextPort,
    HotelBookingContextPort,
    HotelAccountEnvironmentPort
{
  readonly accountEnvironment: HotelAccountEnvironment = 'test';
  readonly #account: HotelProviderAccountFingerprint;

  constructor(
    account: HotelProviderAccountFingerprint,
    private readonly bookings: FakeHotelBookings,
  ) {
    this.#account = { ...account };
  }

  get searchAccount(): HotelProviderAccountFingerprint {
    return { ...this.#account };
  }

  async searchAvailability(
    criteria: HotelSearchCriteria,
    ctx: SearchContext,
  ): Promise<HotelOffer[]> {
    return (await this.searchAvailabilityWithContext(criteria, ctx)).offers;
  }

  searchAvailabilityWithContext(
    criteria: HotelSearchCriteria,
    _ctx: SearchContext,
  ): Promise<HotelSearchWithContext> {
    const searchSentAt = Date.now();
    const nonce = randomBytes(6).toString('hex');
    const shortLived = criteria.rooms[0]?.adults === FAKE_HOTEL_KNOBS.shortLivedAdults;
    const offerExpiresAt = new Date(
      searchSentAt + (shortLived ? SHORT_SEARCH_TTL_MS : OFFER_TTL_MS),
    ).toISOString();
    const wanted = new Set(criteria.hotelIds);
    const packs: HotelSearchPackContext[] = [];
    const offers: HotelOffer[] = CATALOG.filter((h) => wanted.has(h.hotelId)).map((h) => {
      const roompacks = h.rates
        .filter((rate) => criteria.refundableOnly !== true || rate !== 'NR')
        .map((rate) => {
          const stay: FakeStay = {
            hotelId: h.hotelId,
            rate,
            checkinDate: criteria.checkinDate,
            checkoutDate: criteria.checkoutDate,
            currency: criteria.currency,
            rooms: criteria.rooms,
          };
          const offerRef = `FKH-${h.hotelId}-${rate}-${nonce}`;
          const pack = { ...roompackOf(stay, offerRef, 'search'), expiresAt: offerExpiresAt };
          packs.push({
            hotelId: h.hotelId,
            offerRef,
            totalText: moneyText(pack.price.total),
            currency: pack.price.total.currency,
            providerData: providerDataOf(stay),
          });
          return pack;
        });
      return {
        hotelId: h.hotelId,
        name: h.name,
        stars: h.stars,
        address: h.address,
        location: { ...h.location },
        roompacks,
      };
    });
    return Promise.resolve({
      searchId: `fkh-${nonce}`,
      searchSentAt,
      expiresAt: searchSentAt + (shortLived ? SHORT_SEARCH_TTL_MS : SEARCH_TTL_MS),
      packs,
      offers,
    });
  }

  prebook(request: HotelPrebookRequest, _ctx: SearchContext): Promise<HotelPrebookResult> {
    try {
      const stay = stayOf(request.offer.raw, request.offer.offerRef);
      return Promise.resolve(this.resultOf(stay, roompackOf(stay, request.offer.offerRef, 'C1')));
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new FakeHotelInputError('missing-choice'));
    }
  }

  prebookWithContext(
    request: HotelPrebookContextRequest,
    _ctx: SearchContext,
  ): Promise<HotelPrebookWithContext> {
    let stay: FakeStay;
    try {
      stay = stayOf(request.providerData, request.offerRef);
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new FakeHotelInputError('missing-choice'));
    }
    if (stay.hotelId !== request.hotelId) return Promise.reject(new FakeHotelOfferGoneError());
    const roompack = roompackOf(stay, request.offerRef, request.baseline.stage);
    const result = this.resultOf(stay, roompack);
    const hash = createHash('sha256').update(stay.rate).digest('hex');
    return Promise.resolve({
      result,
      pack: {
        hotelId: stay.hotelId,
        offerRef: request.offerRef,
        totalText: moneyText(roompack.price.total),
        currency: roompack.price.total.currency,
        providerData: providerDataOf(stay),
      },
      rateConditionsHash: hash,
      comparison: compareDespegarRates(request.baseline, roompack, hash),
    });
  }

  private resultOf(
    stay: FakeStay,
    roompack: HotelRoompack,
  ): HotelPrebookResult & { roompack: HotelRoompack } {
    const signals: HotelRateSignal[] = stay.rate === 'PKG' ? ['PACKAGE_WITH_FLIGHT_ONLY'] : [];
    return {
      prebookRef: `FKP-${randomBytes(6).toString('hex')}`,
      total: { ...roompack.price.total },
      expiresAt: new Date(Date.now() + PREBOOK_TTL_MS).toISOString(),
      roompack,
      rateConditions: [
        { category: 'checkIn', text: 'Entrada desde las 15:00.', raw: 'Check-in 15:00' },
      ],
      signals,
      warnings: [],
    };
  }

  offerInvalidatedBy(err: unknown): HotelOfferInvalidation | undefined {
    return err instanceof FakeHotelOfferGoneError ? 'offer' : undefined;
  }

  newBookingReference(): string {
    return `FKR${randomBytes(9).toString('hex').toUpperCase()}`;
  }

  checkBookingGuests(
    rooms: readonly HotelBookingRoomGuests[],
    occupancy: readonly HotelRoomOccupancy[],
  ): HotelGuestCheck {
    const check = checkTboBookGuests(rooms, occupancy);
    if (!check.ok) return { ok: false, issues: [...check.issues] };
    return {
      ok: true,
      rooms: check.rooms.map((room) =>
        room.map(({ title, firstName, lastName, paxType }) => ({
          title,
          firstName,
          lastName,
          paxType,
        })),
      ),
    };
  }

  async bookWithContext(
    request: HotelBookContextRequest,
    ctx: SearchContext,
  ): Promise<HotelBookWithContext> {
    const result = await this.book(
      {
        offer: { name: FAKE_HOTELS_CODE, offerRef: request.offerRef },
        bookingReference: request.bookingReference,
        rooms: request.rooms.map((r) => ({ guests: [...r.guests] })),
        contact: request.contact,
        payment: { kind: 'agency-credit' },
      },
      ctx,
    );
    return {
      result,
      reason: result.outcome === 'CONFIRMED' ? 'confirmed' : 'processing',
    };
  }

  book(request: HotelBookRequest, _ctx: SearchContext): Promise<HotelBookResult> {
    const surname = request.rooms[0]?.guests[0]?.lastName.trim().toUpperCase();
    if (surname === FAKE_HOTEL_KNOBS.rejectSurname) {
      return Promise.reject(new FakeHotelRejectedError());
    }
    if (surname === FAKE_HOTEL_KNOBS.uncertainSurname) {
      return Promise.reject(new FakeHotelTimeoutError());
    }
    const status = surname === FAKE_HOTEL_KNOBS.pendingSurname ? 'PENDING' : 'CONFIRMED';
    const booking: FakeHotelBooking = {
      providerBookingId: `FKB${randomBytes(5).toString('hex').toUpperCase()}`,
      bookingReference: request.bookingReference,
      status,
    };
    this.bookings.add(booking);
    return Promise.resolve({
      outcome: status,
      providerBookingId: booking.providerBookingId,
      bookingReference: booking.bookingReference,
      providerStatus: status,
      warnings: [],
    });
  }

  bookFailureOf(err: unknown): HotelBookFailure {
    if (err instanceof FakeHotelInputError) {
      return { outcome: 'FAILED', reason: err.reason, dispatched: false, errorClass: err.name };
    }
    if (err instanceof FakeHotelRejectedError) {
      return {
        outcome: 'FAILED',
        reason: 'provider-rejected',
        dispatched: true,
        providerStatus: 'REJECTED',
        errorClass: err.name,
      };
    }
    return {
      outcome: 'UNCERTAIN',
      reason: err instanceof FakeHotelTimeoutError ? 'transport' : 'unknown-error',
      dispatched: true,
      ...(err instanceof Error ? { errorClass: err.name } : {}),
    };
  }

  getBooking(providerBookingId: string, _ctx: SearchContext): Promise<HotelBookingView> {
    return Promise.resolve(viewOf(this.bookings.byProviderId(providerBookingId)));
  }

  getBookingByClientReference(
    bookingReference: string,
    _ctx: SearchContext,
  ): Promise<HotelBookingView> {
    return Promise.resolve(viewOf(this.bookings.byClientReference(bookingReference)));
  }

  cancelBooking(request: HotelCancelRequest, _ctx: SearchContext): Promise<HotelCancelResult> {
    const b = this.bookings.byProviderId(request.providerBookingId);
    if (b === undefined) {
      return Promise.resolve({ success: false, warnings: [], error: 'no existe' });
    }
    b.status = 'CANCELLED';
    return Promise.resolve({
      success: true,
      warnings: [],
      bookingStatus: 'CANCELLED',
      providerStatus: 'CANCELLED',
      refundAwaited: false,
    });
  }
}

/** La fila de `provider_accounts` con que sale el falso: sin secreto, que el falso no usa. */
export interface FakeHotelAccount {
  readonly id: string;
  readonly ownerTenantId: string;
  readonly updatedAt: Date;
}

/** Cómo el falso encuentra su cuenta: las mismas reglas de herencia y de post-venta que la bóveda. */
export interface FakeHotelAccounts {
  forTenant(tenantId: string): Promise<FakeHotelAccount | undefined>;
  forOrder(tenantId: string, orderId: string): Promise<FakeHotelAccount | undefined>;
}

export class FakeHotelsFactory implements HotelProviderFactory {
  readonly code = FAKE_HOTELS_CODE;
  readonly vertical = 'hotels' as const;
  readonly capabilities = CAPABILITIES;
  readonly searchProfile = SEARCH_PROFILE;
  readonly defaultCallPolicy = 'always' as const;
  private readonly bookings = new FakeHotelBookings();
  private readonly adapters = new Map<string, FakeHotelsAdapter>();

  constructor(private readonly accounts: FakeHotelAccounts) {}

  async resolveForTenant(tenantId: string): Promise<TenantAdapter<HotelProviderAdapter>> {
    return this.adapterFor(tenantId, await this.accounts.forTenant(tenantId));
  }

  async resolveForOrder(
    tenantId: string,
    orderId: string,
  ): Promise<TenantAdapter<HotelProviderAdapter>> {
    return this.adapterFor(tenantId, await this.accounts.forOrder(tenantId, orderId));
  }

  private adapterFor(
    tenantId: string,
    account: FakeHotelAccount | undefined,
  ): TenantAdapter<HotelProviderAdapter> {
    if (account === undefined) {
      throw new NotFoundException(
        `Ni este nodo ni los de arriba tienen una cuenta activa de ${FAKE_HOTELS_CODE} que se pueda usar.`,
      );
    }
    const updatedAt = account.updatedAt.toISOString();
    const key = `${account.id}:${updatedAt}`;
    let adapter = this.adapters.get(key);
    if (adapter === undefined) {
      adapter = new FakeHotelsAdapter({ accountId: account.id, updatedAt }, this.bookings);
      this.adapters.set(key, adapter);
    }
    return {
      adapter,
      credentialSource: account.ownerTenantId === tenantId ? 'own' : 'inherited',
      accountOwnerTenantId: account.ownerTenantId,
    };
  }

  humanizeError(err: unknown): string {
    return err instanceof Error ? err.message.replace(/^fake-hotels: /, '') : String(err);
  }
}

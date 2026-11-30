import type { Money } from '@sales-travel/canonical';
import {
  AgentCarsAdapter,
  AgentCarsApiError,
  AGENT_CARS_SUGGEST_URL,
  type BookingStatus,
  type CancelQuery,
  type CancelResult,
  type CarBookResult,
  type CarLocation,
  type CarOffer,
  type CarOffice,
  type CarRateDetail,
  type CarReservation,
  type CarSearchQuery,
  type CarSelection,
  type CarSelectionQuery,
  type ConfirmCarRequest,
  type DailyReportEntry,
  type DailyReportQuery,
  type FindOfficesQuery,
  type MyReservationQuery,
  type RateDetailQuery,
  type RateType,
  type RatesQuery,
  type ReleaseQuery,
  type ReleaseResult,
  type SuggestQuery,
} from '@sales-travel/agent-cars';
import { randomBytes } from 'node:crypto';

/**
 * INF-4 (docs/qa/01 §7): AgentCars FALSO para el stack E2E, gemelo de `fake-flights` y
 * `fake-hotels`. Los autos no tienen registry de proveedores: `AgentCarsProviderFactory` entrega
 * este adapter en lugar del real cuando `fakeProvidersEnabled()` (sólo `FAKE_PROVIDERS=1` y
 * `APP_VERSION=e2e`), así que las órdenes siguen saliendo como `agent-cars` y nada del servicio
 * cambia. Nunca llama a la red: hereda de `AgentCarsAdapter` sólo para ser del mismo tipo.
 *
 * Perillas, sobre datos reales para que el autocompletado y los formularios los acepten:
 *
 * - retiro en Santa Marta (SMR) → sin autos; cualquier otro lugar → tres autos en USD;
 * - el SUV (IFAR) cambia de precio (+5 %) al elegirlo: el panel tiene que mostrar el vigente;
 * - el compacto (CDMR) se paga en destino (`pod`), los otros dos prepagos (`ppd`);
 * - reserva según el apellido del conductor: RECHAZO → la arrendadora la rechaza (4xx),
 *   INCIERTO → no contesta (5xx, desenlace incierto), ESPERA → queda «on request»; con `onHold`
 *   queda en espera hasta activarla; cualquier otro → confirmada.
 */
export const FAKE_CAR_KNOBS = {
  noCarsAt: 'SMR',
  repricedSipp: 'IFAR',
  rejectSurname: 'RECHAZO',
  uncertainSurname: 'INCIERTO',
  onRequestSurname: 'ESPERA',
} as const;

const LOCATIONS: readonly CarLocation[] = [
  {
    airport: true,
    cityLoc: false,
    countryCode: 'CO',
    hasOffice: 1,
    iata: 'BOG',
    latitude: 4.7016,
    longitude: -74.1469,
    timezone: 'America/Bogota',
    value: 'Bogotá - Aeropuerto El Dorado',
  },
  {
    airport: true,
    cityLoc: false,
    countryCode: 'CO',
    hasOffice: 1,
    iata: 'MDE',
    latitude: 6.1645,
    longitude: -75.4231,
    timezone: 'America/Bogota',
    value: 'Medellín - Aeropuerto José María Córdova',
  },
  {
    airport: true,
    cityLoc: false,
    countryCode: 'CO',
    hasOffice: 1,
    iata: 'SMR',
    latitude: 11.1196,
    longitude: -74.2306,
    timezone: 'America/Bogota',
    value: 'Santa Marta - Aeropuerto Simón Bolívar',
  },
];

interface FakeCar {
  readonly sippCode: string;
  readonly category: string;
  readonly carModel: string;
  readonly perDayMinor: number;
  readonly paymentOption: 'ppd' | 'pod';
  readonly doors: number;
  readonly passengers: number;
  readonly bags: number;
}

const CARS: readonly FakeCar[] = [
  {
    sippCode: 'ECMN',
    category: 'Económico',
    carModel: 'Kia Picanto o similar',
    perDayMinor: 3_500,
    paymentOption: 'ppd',
    doors: 4,
    passengers: 4,
    bags: 1,
  },
  {
    sippCode: 'CDMR',
    category: 'Compacto',
    carModel: 'Chevrolet Onix o similar',
    perDayMinor: 4_500,
    paymentOption: 'pod',
    doors: 4,
    passengers: 5,
    bags: 2,
  },
  {
    sippCode: 'IFAR',
    category: 'SUV intermedio',
    carModel: 'Renault Duster o similar',
    perDayMinor: 7_000,
    paymentOption: 'ppd',
    doors: 5,
    passengers: 5,
    bags: 3,
  },
];

const COMPANY = { companyCode: 'FK', companyName: 'Arrendadora Falsa' } as const;
const CURRENCY = 'USD';
const TAX_RATE = 0.19;
/**
 * Como AgentCars, el falso trae además el total convertido a la moneda de la cuenta (COP), a una
 * tasa fija: el paquete en COP lo usa para ofrecer el auto (QA-M-11).
 */
export const FAKE_CARS_CONVERTED_CURRENCY = 'COP';
export const FAKE_CARS_COP_PER_USD = 4_000;

function money(amountMinor: number): Money {
  return { amountMinor: Math.round(amountMinor), currency: CURRENCY };
}

function daysOf(q: Pick<CarSearchQuery, 'pickUpDate' | 'dropOffDate'>): number {
  const ms = Date.parse(q.dropOffDate) - Date.parse(q.pickUpDate);
  return Number.isFinite(ms) ? Math.max(1, Math.round(ms / 86_400_000)) : 1;
}

function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function offerOf(car: FakeCar, q: CarSearchQuery, factor = 1): CarOffer {
  const base = car.perDayMinor * daysOf(q) * factor;
  const tax = Math.round(base * TAX_RATE);
  return {
    category: car.category,
    sippCode: car.sippCode,
    ...COMPANY,
    rateAmount: money(Math.round(base) + tax),
    convertedRateAmount: {
      amountMinor: (Math.round(base) + tax) * FAKE_CARS_COP_PER_USD,
      currency: FAKE_CARS_CONVERTED_CURRENCY,
    },
    paymentOption: car.paymentOption,
    carModel: car.carModel,
    doors: car.doors,
    passengers: car.passengers,
    bags: car.bags,
    trans: 'Automática',
    air: true,
    kmIncluded: 'Ilimitado',
    base: money(base),
    tax: money(tax),
    rateType: 'best',
    rateIdentifier: `FK-${car.sippCode}`,
  };
}

interface FakeCarBooking {
  confirmationCode: string;
  firstName: string;
  lastName: string;
  sippCode: string;
  pickUpDate: string;
  dropOffDate: string;
  status: BookingStatus | 'cancelled';
}

const STATUS_TEXT: Readonly<Record<FakeCarBooking['status'], string>> = {
  confirmed: 'Confirmed',
  on_hold: 'On Hold',
  on_request: 'On Request',
  cancelled: 'Cancelled',
};

export class FakeCarsAdapter extends AgentCarsAdapter {
  private readonly bookings = new Map<string, FakeCarBooking>();

  constructor() {
    // `.invalid` (RFC 2606): si alguna ruta se escapara al cliente HTTP, no resolvería.
    super({
      accessToken: '',
      baseUrl: 'https://fake-cars.invalid',
      suggestUrl: AGENT_CARS_SUGGEST_URL,
      sourceCountry: 'CO',
    });
  }

  override suggest(q: SuggestQuery): Promise<CarLocation[]> {
    const needle = fold(q.query.trim());
    return Promise.resolve(
      needle.length < 2 ? [] : LOCATIONS.filter((l) => fold(l.value).includes(needle)),
    );
  }

  override findOffices(q: FindOfficesQuery): Promise<CarOffice[]> {
    const day = { opening: '06:00', close: '22:00' };
    const schedule = Object.fromEntries(
      ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((d) => [
        d,
        day,
      ]),
    );
    return Promise.resolve([
      {
        officeCode: 'FKBOG01',
        ...COMPANY,
        address: 'Av. El Dorado # 103-09, Terminal 1',
        cityName: 'Bogotá',
        state: 'Cundinamarca',
        countryCode: 'CO',
        lat: 4.7016,
        lng: -74.1469,
        zipCode: '110911',
        distance: Math.min(q.distance, 2),
        schedule,
      },
    ]);
  }

  override getRates(_q: RatesQuery): Promise<RateType[]> {
    return Promise.resolve([{ id: 'best', name: 'Mejor tarifa disponible' }]);
  }

  override getMatrix(q: CarSearchQuery): Promise<CarOffer[]> {
    if (q.pickUpLocation.toUpperCase().includes(FAKE_CAR_KNOBS.noCarsAt))
      return Promise.resolve([]);
    return Promise.resolve(
      CARS.filter((c) => q.paymentType === undefined || c.paymentOption === q.paymentType).map(
        (c) => offerOf(c, q),
      ),
    );
  }

  override getSelection(q: CarSelectionQuery): Promise<CarSelection> {
    const car = CARS.find((c) => c.sippCode === q.sippCode);
    if (car === undefined || q.companyCode !== COMPANY.companyCode) {
      return Promise.reject(
        new AgentCarsApiError(404, '{"message":"Car not available"}', '/get-selection'),
      );
    }
    const factor = car.sippCode === FAKE_CAR_KNOBS.repricedSipp ? 1.05 : 1;
    return Promise.resolve({
      ...offerOf(car, q, factor),
      uniqid: `FKS${randomBytes(8).toString('hex').toUpperCase()}`,
      rateCode: 'best',
    });
  }

  override getRateDetail(_q: RateDetailQuery): Promise<CarRateDetail> {
    return Promise.resolve({
      base: money(0),
      tax: money(0),
      charges: [{ code: 'AIRPORT', name: 'Recargo de aeropuerto', amount: money(1_200) }],
    });
  }

  override confirm(req: ConfirmCarRequest): Promise<CarBookResult> {
    const surname = req.lastName.trim().toUpperCase();
    if (surname === FAKE_CAR_KNOBS.rejectSurname) {
      return Promise.reject(
        new AgentCarsApiError(422, '{"message":"Vehicle not available"}', '/confirmation'),
      );
    }
    if (surname === FAKE_CAR_KNOBS.uncertainSurname) {
      return Promise.reject(new AgentCarsApiError(503, 'Service Unavailable', '/confirmation'));
    }
    const status: BookingStatus =
      surname === FAKE_CAR_KNOBS.onRequestSurname
        ? 'on_request'
        : req.onHold === true
          ? 'on_hold'
          : 'confirmed';
    const booking: FakeCarBooking = {
      confirmationCode: `FKC${randomBytes(4).toString('hex').toUpperCase()}`,
      firstName: req.firstName,
      lastName: req.lastName,
      sippCode: req.sippCode,
      pickUpDate: req.pickUpDate,
      dropOffDate: req.dropOffDate,
      status,
    };
    this.bookings.set(booking.confirmationCode, booking);
    return Promise.resolve({
      confirmationCode: booking.confirmationCode,
      sippCode: req.sippCode,
      rateCode: req.rateType,
      status,
    });
  }

  /** Por código y apellido, como AgentCars: un apellido que no es el de la reserva no la lee. */
  private find(code: string, lastName: string, path: string): FakeCarBooking {
    const b = this.bookings.get(code.trim().toUpperCase());
    if (b === undefined || fold(b.lastName) !== fold(lastName.trim())) {
      throw new AgentCarsApiError(404, '{"message":"Reservation not found"}', path);
    }
    return b;
  }

  override myReservation(q: MyReservationQuery): Promise<CarReservation> {
    try {
      const b = this.find(q.confirmationCode, q.lastName, '/my-reservation');
      return Promise.resolve({
        confirmationCode: b.confirmationCode,
        firstName: b.firstName,
        lastName: b.lastName,
        sippCode: b.sippCode,
        rateCode: 'best',
        status: STATUS_TEXT[b.status],
        voucherNumber: `V-${b.confirmationCode}`,
        voucherInformation: {
          company: COMPANY.companyName,
          pickUpDate: b.pickUpDate,
          dropOffDate: b.dropOffDate,
        },
      });
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  override cancel(q: CancelQuery): Promise<CancelResult> {
    try {
      const b = this.find(q.confirmationCode, q.lastName, '/cancel');
      if (b.status === 'cancelled') {
        return Promise.resolve({
          success: false,
          confirmationCode: b.confirmationCode,
          message: 'La reserva ya estaba cancelada.',
        });
      }
      b.status = 'cancelled';
      return Promise.resolve({ success: true, confirmationCode: b.confirmationCode });
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  override release(q: ReleaseQuery): Promise<ReleaseResult> {
    try {
      const b = this.find(q.referenceCode, q.lastName, '/release-reservation');
      if (b.status !== 'on_hold') {
        throw new AgentCarsApiError(
          409,
          '{"message":"Reservation is not on hold"}',
          '/release-reservation',
        );
      }
      b.status = 'confirmed';
      return Promise.resolve({
        confirmationCode: b.confirmationCode,
        sippCode: b.sippCode,
        rateCode: 'best',
        status: STATUS_TEXT.confirmed,
      });
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  override getDailyReport(q?: DailyReportQuery): Promise<DailyReportEntry[]> {
    return Promise.resolve(
      [...this.bookings.values()]
        .filter((b) => q?.date === undefined || b.pickUpDate === q.date)
        .map((b) => ({
          confirmationCode: b.confirmationCode,
          pickUpDate: b.pickUpDate,
          dropOffDate: b.dropOffDate,
          status: STATUS_TEXT[b.status],
        })),
    );
  }
}

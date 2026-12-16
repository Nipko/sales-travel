import { CalendarDateSchema } from '@sales-travel/validation';
import { z } from 'zod';

const isoDate = CalendarDateSchema;
const militaryHour = z.string().regex(/^\d{4}$/, 'hora HHMM ej 1000');
const paymentType = z.enum(['ppd', 'pod']);

// ───────────────────────── Búsqueda ─────────────────────────

export const CarSuggestQuerySchema = z.object({
  q: z.string().min(1).max(120),
  lang: z.string().min(2).max(5).optional(),
});

/** En la query `lat=` llega como `''` y `z.coerce` lo hacía 0: vacío es «no vino». */
const coordenada = (limite: number, mensaje: string) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().min(-limite, mensaje).max(limite, mensaje).optional(),
  );

export const FindOfficesQuerySchema = z
  .object({
    distance: z.coerce.number().positive(),
    source: z.string().length(2).optional(),
    companyCode: z.string().min(1).optional(),
    lat: coordenada(90, 'la latitud va entre -90 y 90'),
    lng: coordenada(180, 'la longitud va entre -180 y 180'),
    cityCode: z.string().min(1).optional(),
  })
  .refine((v) => (v.lat != null && v.lng != null) || v.cityCode != null, {
    message: 'Indica coordenadas (lat y lng) o un cityCode.',
    path: ['cityCode'],
  });

export const RatesQuerySchema = z.object({
  // country = país destino (requerido; NO defaultea a source/origen para no devolver el catálogo equivocado).
  country: z.string().length(2),
  // source = país origen; opcional, el adapter usa el sourceCountry de la cuenta BYOC si se omite.
  source: z.string().length(2).optional(),
  language: z.string().min(2).max(5).optional(),
});

const carSearchObject = z.object({
  pickUpLocation: z.string().min(1),
  dropOffLocation: z.string().min(1),
  pickUpDate: isoDate,
  dropOffDate: isoDate,
  pickUpHour: militaryHour,
  dropOffHour: militaryHour,
  rateType: z.string().min(1).default('best'),
  source: z.string().length(2).optional(),
  country: z.string().length(2),
  paymentType: paymentType.optional(),
  companyCode: z.string().min(1).optional(),
  cdCode: z.string().min(1).optional(),
  pcCode: z.string().min(1).optional(),
  language: z.string().min(2).max(5).optional(),
  lat: z.coerce.number().optional(),
  lng: z.coerce.number().optional(),
  latDropOff: z.coerce.number().optional(),
  lngDropOff: z.coerce.number().optional(),
});

/**
 * Búsqueda por ciudad: AgentCars exige coordenadas cuando la ubicación es genérica.
 * pickUpLocation="City" requiere lat/lng; dropOffLocation="City2" requiere latDropOff/lngDropOff.
 */
function cityCoordsOk(v: {
  pickUpLocation: string;
  dropOffLocation: string;
  lat?: number | undefined;
  lng?: number | undefined;
  latDropOff?: number | undefined;
  lngDropOff?: number | undefined;
}): boolean {
  if (v.pickUpLocation === 'City' && (v.lat == null || v.lng == null)) return false;
  if (v.dropOffLocation === 'City2' && (v.latDropOff == null || v.lngDropOff == null)) return false;
  return true;
}

const cityCoordsRefinement = {
  message:
    'Búsqueda por ciudad: envía lat/lng cuando pickUpLocation="City" y latDropOff/lngDropOff cuando dropOffLocation="City2".',
  path: ['lat'] as (string | number)[],
};

export const CarSearchInputSchema = carSearchObject.refine(cityCoordsOk, cityCoordsRefinement);

export const CarSelectionInputSchema = carSearchObject
  .extend({
    companyCode: z.string().min(1),
    sippCode: z.string().min(1),
    ccrc: z.string().min(1).optional(),
    coupon: z.string().min(1).optional(),
    tp: z.string().min(1).optional(),
  })
  .refine(cityCoordsOk, cityCoordsRefinement);

export const RateDetailQuerySchema = z.object({
  uniqid: z.string().min(1),
  paymentType,
  rateType: z.string().min(1),
});

// ───────────────────────── Reserva ─────────────────────────

/** La edad mínima del conductor que pide el panel (`MIN_DRIVER_AGE` del checkout). */
export const MIN_DRIVER_AGE = 18;

/** Una reserva en espera se activa hasta 48 h antes del retiro: con menos, AgentCars la cancela. */
const HOLD_LEAD_MS = 48 * 60 * 60_000;

/**
 * El servidor no sabe en qué huso está el mostrador (el panel sí, y valida con él). Los husos van de
 * UTC−12 a UTC+14: estos márgenes sólo rechazan lo que es imposible en cualquier huso.
 */
const LATEST_OFFSET_MS = 12 * 60 * 60_000;

/** La hora del retiro escrita como si fuera UTC («hora de pared» del mostrador). */
function wallClockMs(date: string, hour: string): number {
  return Date.parse(`${date}T${hour.slice(0, 2)}:${hour.slice(2, 4)}:00Z`);
}

/** El «hoy» más temprano del mundo (UTC−12): antes de eso la fecha ya pasó en todos lados. */
function earliestTodayIso(now: number): string {
  return new Date(now - LATEST_OFFSET_MS).toISOString().slice(0, 10);
}

const confirmObject = z.object({
  uniqid: z.string().min(1),
  paymentType,
  rateType: z.string().min(1),
  companyCode: z.string().min(1),
  sippCode: z.string().min(1),
  pickUpLocation: z.string().min(1),
  dropOffLocation: z.string().min(1),
  pickUpDate: isoDate,
  dropOffDate: isoDate,
  pickUpHour: militaryHour,
  dropOffHour: militaryHour,
  pickUpAddress: z.string().min(1).default('NA'),
  dropOffAddress: z.string().min(1).default('NA'),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  // Edad LITERAL del conductor (ej: 27, 30): el API real espera la edad, no un código. El mínimo es
  // el del panel; un 1/2/3 pasaba al proveedor como edad.
  age: z.coerce
    .number()
    .int()
    .min(MIN_DRIVER_AGE, `La edad del conductor va de ${MIN_DRIVER_AGE} a 99 años.`)
    .max(99, `La edad del conductor va de ${MIN_DRIVER_AGE} a 99 años.`),
  email: z.string().email(),
  realBase: z.coerce.number().nonnegative(),
  realTax: z.coerce.number().nonnegative(),
  total: z.coerce.number().nonnegative(),
  // Normalizado a mayúsculas para cumplir el contrato canónico (CurrencyCodeSchema: /^[A-Z]{3}$/).
  currency: z
    .string()
    .length(3)
    .regex(/^[A-Za-z]{3}$/)
    .transform((c) => c.toUpperCase()),
  // Los cargos que la arrendadora informó para el mostrador (get-rate-information), sólo para
  // que el detalle de la reserva diga qué se cobra ahí. Informativos: no se envían al proveedor y
  // no tocan el total.
  counterCharges: z
    .array(
      z.object({ name: z.string().trim().min(1).max(80), amount: z.coerce.number().nonnegative() }),
    )
    .max(20)
    .optional(),
  // Datos legibles de la selección, sólo para persistir en la orden (no se envían al proveedor).
  category: z.string().min(1).optional(),
  carModel: z.string().min(1).optional(),
  companyName: z.string().min(1).optional(),
  ccrc: z.string().min(1).optional(),
  // El de la oferta de get-matrix: la confirmación responde INCOMPLETE_REQUEST si falta.
  rateIdentifier: z.string().min(1).max(64).optional(),
  cdCode: z.string().min(1).optional(),
  pcCode: z.string().min(1).optional(),
  flightNumber: z.string().min(1).optional(),
  membershipNumber: z.string().min(1).optional(),
  language: z.string().min(2).max(5).optional(),
  frequentFlyer: z.object({ number: z.string().min(1), carrier: z.string().min(1) }).optional(),
  extras: z
    .object({
      childBoosterSeat: z.boolean().optional(),
      childToddlerSeat: z.boolean().optional(),
      gps: z.boolean().optional(),
      skyracks: z.boolean().optional(),
    })
    .optional(),
  onHold: z.boolean().optional(),
});

/**
 * Las mismas reglas de fechas que el panel (`buildSearchValues`, `canHold`), para quien llame al API
 * sin pasar por él: devolución después del retiro, retiro no pasado y 48 h para una en espera.
 */
export const ConfirmInputSchema = confirmObject.superRefine((v, ctx) => {
  if (`${v.dropOffDate}${v.dropOffHour}` <= `${v.pickUpDate}${v.pickUpHour}`) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['dropOffDate'],
      message: 'La devolución tiene que ser después de la recogida.',
    });
  }
  const now = Date.now();
  if (v.pickUpDate < earliestTodayIso(now)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['pickUpDate'],
      message: 'La recogida no puede ser anterior a hoy.',
    });
  }
  if (
    v.onHold === true &&
    wallClockMs(v.pickUpDate, v.pickUpHour) + LATEST_OFFSET_MS - now <= HOLD_LEAD_MS
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['onHold'],
      message:
        'Una reserva en espera necesita más de 48 horas hasta el retiro. Confírmala al momento.',
    });
  }
});

export const MyReservationBodySchema = z.object({
  lastName: z.string().min(1),
  confirmationCode: z.string().min(1),
  language: z.string().min(2).max(5).optional(),
});

export const CancelBodySchema = z.object({
  lastName: z.string().min(1),
  confirmationCode: z.string().min(1),
});

export const ReleaseBodySchema = z.object({
  lastName: z.string().min(1),
  referenceCode: z.string().min(1),
});

export const DailyReportQuerySchema = z.object({
  date: isoDate.optional(),
  language: z.string().min(2).max(5).optional(),
});

export type CarSuggestQuery = z.infer<typeof CarSuggestQuerySchema>;
export type FindOfficesInput = z.infer<typeof FindOfficesQuerySchema>;
export type RatesInput = z.infer<typeof RatesQuerySchema>;
export type CarSearchInput = z.infer<typeof CarSearchInputSchema>;
export type CarSelectionInput = z.infer<typeof CarSelectionInputSchema>;
export type RateDetailInput = z.infer<typeof RateDetailQuerySchema>;
export type ConfirmInput = z.infer<typeof ConfirmInputSchema>;
export type MyReservationBody = z.infer<typeof MyReservationBodySchema>;
export type CancelBody = z.infer<typeof CancelBodySchema>;
export type ReleaseBody = z.infer<typeof ReleaseBodySchema>;
export type DailyReportInput = z.infer<typeof DailyReportQuerySchema>;

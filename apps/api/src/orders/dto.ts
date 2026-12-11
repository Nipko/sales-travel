import { isCalendarDate, isIsoCountryAlpha2, z } from '@sales-travel/validation';
import {
  FlightSearchCriteriaSchema,
  TRAVELER_DOCUMENT_TYPES,
  TRAVELER_SPECIAL_SERVICE_CODES,
} from '@sales-travel/domain';
import { OfferSchema } from '@sales-travel/canonical';

/** `YYYY-MM-DD` que existe en el calendario (no 2024-02-30). */
const isoDay = z.string().refine((v) => isCalendarDate(v), 'fecha AAAA-MM-DD que exista');

/** Letras de cualquier idioma, espacios, apóstrofo, guion y punto; al menos una letra. */
const personName = z
  .string()
  .trim()
  .min(1, 'es obligatorio')
  .max(60, 'máximo 60 caracteres')
  .regex(/^[\p{L}\p{M}][\p{L}\p{M} '.-]*$/u, 'sólo letras, espacios, apóstrofo, guion o punto');

const isoCountry = z
  .string()
  .trim()
  .refine((v) => isIsoCountryAlpha2(v), 'país ISO 3166 de 2 letras');

/**
 * Un pasajero de vuelo (puerto `Passenger` de domain). Antes era `z.record(z.unknown())`: el
 * servidor guardaba y mandaba al proveedor lo que llegara, y el formulario era la única defensa
 * (docs/qa/01 QA-H-13). Se validan los campos que la plataforma conoce; los demás (`providerPaxId`,
 * `loyaltyProgramAccount`…) siguen pasando para que los valide el ACL de cada proveedor.
 *
 * La edad contra el tipo (ADT/CHD/INF) depende de la fecha del viaje y la revisa
 * `OrdersService.assertCreateRequestConsistency`.
 */
export const OrderPassengerSchema = z
  .object({
    paxId: z.string().trim().min(1).max(64),
    requestedTravelerIndex: z.number().int().min(0).max(8).optional(),
    paxType: z.enum(['ADT', 'CHD', 'INF']),
    title: z.enum(['Mr', 'Mrs', 'Miss', 'Dr']).optional(),
    givenName: personName,
    surname: personName,
    birthdate: isoDay
      .refine((v) => v >= '1900-01-01', 'fecha de nacimiento anterior a 1900')
      .refine((v) => v <= todayUtc(), 'la fecha de nacimiento no puede ser futura'),
    gender: z.enum(['M', 'F']),
    citizenshipCountryCode: isoCountry,
    identityDoc: z
      .object({
        type: z.enum(['P', 'DNI', 'CC', 'CE']),
        number: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9-]{4,20}$/, 'entre 4 y 20 letras o números'),
        issuingCountryCode: isoCountry,
        issueDate: isoDay.optional(),
        expiryDate: isoDay.refine((v) => v > todayUtc(), 'el documento está vencido').optional(),
      })
      .passthrough()
      .refine((d) => d.type !== 'P' || d.expiryDate !== undefined, {
        message: 'el pasaporte necesita fecha de vencimiento',
        path: ['expiryDate'],
      }),
  })
  .passthrough();

/** Nueve pasajeros con asiento, por hasta dieciséis aviones (tramos y cambios de equipo). */
const SEATS_MAX = 9 * 16;

/**
 * Un asiento elegido al reservar (SAB-16), en los ejes del mapa de asientos. `strict` y sin
 * `offerRef`: la oferta del asiento la pone el servidor desde el mapa que vuelve a leer justo antes
 * de reservar, nunca el navegador. Tampoco hay precio: sólo se reservan asientos sin cargo, y eso
 * también lo decide el mapa.
 */
export const SeatSelectionSchema = z
  .object({
    passengerIndex: z.number().int().min(0).max(8),
    segmentRef: z.number().int().min(0).max(15),
    legIndex: z.number().int().min(0).max(1).default(0),
    row: z.number().int().min(1).max(999),
    column: z.string().regex(/^[A-Z]$/),
  })
  .strict();

// La Offer sí cruza una frontera de seguridad: de ella salen tenant, proveedor, precio e ids
// opacos que se reenvían a Sabre. Por eso se valida completa contra el contrato canónico; aceptar
// un record arbitrario aquí permitiría saltarse todos esos invariantes antes de la revalidación.
// Passenger todavía no tiene un schema compartido en domain, de modo que conserva la validación
// acotada del sobre y el ACL valida los campos específicos del proveedor.
export const CreateOrderSchema = z
  .object({
    offer: OfferSchema,
    searchCriteria: FlightSearchCriteriaSchema,
    passengers: z.array(OrderPassengerSchema).min(1).max(9),
    contactInfo: z
      .object({
        email: z.string().trim().email().max(200).optional(),
        phone: z.string().trim().max(40).optional(),
      })
      .passthrough(),
    quotationId: z.string().uuid().optional(),
    seats: z.array(SeatSelectionSchema).min(1).max(SEATS_MAX).optional(),
  })
  // No existe cobro/emisión en createOrder. Rechazar `payment` evita que un cliente crea que una
  // tarjeta enviada y silenciosamente descartada fue procesada.
  .strict();
export type CreateOrderInput = z.infer<typeof CreateOrderSchema>;

export const ReshopOrderSchema = z.object({
  paidOrderId: z.string().trim().min(1).max(200),
  bnplOrderId: z.string().trim().min(1).max(200),
  ticketDocIds: z.array(z.string().trim().min(1).max(200)).max(50),
});
export type ReshopOrderInput = z.infer<typeof ReshopOrderSchema>;

/**
 * El pago que manda el panel. El monto y la moneda ya no se leen: los pone el servidor con el total
 * del proveedor (antes cualquier cliente decidía cuánto se cobraba). Se aceptan para no romper un
 * panel viejo, y se descartan.
 */
export const PayOrderSchema = z.object({
  payment: z
    .object({
      type: z.enum(['Credit Card', 'Cash', 'GOV']),
      card: z
        .object({
          brandCode: z.enum(['VI', 'AX', 'CA', 'DC', 'TN', 'HC', 'EL', 'TP']),
          holderName: z.string().trim().min(1).max(60),
          number: z.string().regex(/^\d{13,19}$/),
          expirationDate: z.string().regex(/^\d{4}$/),
          securityCode: z
            .string()
            .regex(/^\d{3,4}$/)
            .optional(),
        })
        .strict()
        .optional(),
      payer: z
        .object({
          name: z.string().trim().min(1).max(60),
          surname: z.string().trim().min(1).max(60),
          taxId: z.string().trim().max(30).optional(),
        })
        .strict()
        .optional(),
      amount: z.unknown().optional(),
      currency: z.unknown().optional(),
    })
    .strict()
    .refine((p) => p.type !== 'Credit Card' || p.card !== undefined, {
      message: 'Faltan los datos de la tarjeta.',
      path: ['card'],
    }),
});
export type PayOrderInput = z.infer<typeof PayOrderSchema>;

/**
 * Cuántas filas trae un listado: las más nuevas primero, 100 de entrada y «Ver más» pide más
 * (QA-H-15). Un tope y no un cursor: el panel relee la lista después de cada acción y así no pierde
 * lo que ya había cargado. Más allá de 1000 hace falta buscar en el servidor.
 */
export const ListLimitQuerySchema = z
  .object({ limit: z.coerce.number().int().min(1).max(1000).default(100) })
  .strict();
export type ListLimitQuery = z.infer<typeof ListLimitQuerySchema>;

/** Enviar el enlace de pago de LATAM: sólo a quién le llega. */
export const PaymentLinkSchema = z.object({ email: z.string().trim().email().max(254) }).strict();
export type PaymentLinkInput = z.infer<typeof PaymentLinkSchema>;

/**
 * Pedir la emisión de una reserva. El total y la moneda son los que el vendedor tenía en pantalla
 * al confirmar: si la orden ya dice otra cosa, no se emite (409). Sin forma de pago: la decide la
 * cuenta del proveedor (CASH, ON_ACCOUNT o INVOICE) y nunca es una tarjeta (D1). `strict` por lo
 * mismo que `CreateOrderSchema`: un `payment` que se descarta en silencio parece cobrado.
 */
export const IssueOrderSchema = z
  .object({
    expectedTotalMinor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    currency: z.string().regex(/^[A-Z]{3}$/),
  })
  .strict();
export type IssueOrderInput = z.infer<typeof IssueOrderSchema>;

/**
 * Agregar maletas y servicios a una reserva confirmada (SAB-20). Sólo QUÉ y para QUIÉN: el precio lo
 * pone el servidor con el catálogo que vuelve a leer. `expectedTotalMinor` es lo que el vendedor vio
 * que suman los servicios elegidos: si el catálogo dice otra cosa, no se agrega nada (409).
 */
export const AddServicesSchema = z
  .object({
    selections: z
      .array(
        z
          .object({
            serviceOfferItemId: z.string().min(1).max(200),
            passengerIndexes: z
              .array(z.number().int().min(0).max(8))
              .min(1)
              .max(9)
              .refine((ids) => new Set(ids).size === ids.length, 'passengerIndexes repetidos'),
          })
          .strict(),
      )
      .min(1)
      .max(20)
      .refine(
        (list) => new Set(list.map((s) => s.serviceOfferItemId)).size === list.length,
        'serviceOfferItemId repetido',
      ),
    expectedTotalMinor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    currency: z.string().regex(/^[A-Z]{3}$/),
  })
  .strict();
export type AddServicesInput = z.infer<typeof AddServicesSchema>;

/**
 * Quitar servicios agregados antes de emitir: las líneas de la orden (ids nuestros, nunca del
 * proveedor) y lo que el vendedor vio que suman.
 */
export const RemoveServicesSchema = z
  .object({
    lineIds: z
      .array(z.string().uuid())
      .min(1)
      .max(20)
      .refine((ids) => new Set(ids).size === ids.length, 'lineIds repetidos'),
    expectedTotalMinor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    currency: z.string().regex(/^[A-Z]{3}$/),
  })
  .strict();
export type RemoveServicesInput = z.infer<typeof RemoveServicesSchema>;

// ---------------------------------------------------------------------------------------------
// Datos de los pasajeros de una reserva hecha (SAB-25)
// ---------------------------------------------------------------------------------------------

/** Hoy en UTC, `YYYY-MM-DD`. Las fechas de documento no tienen hora. */
function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function yearsFromToday(years: number): string {
  const date = new Date(`${todayUtc()}T00:00:00Z`);
  date.setUTCFullYear(date.getUTCFullYear() + years);
  return date.toISOString().slice(0, 10);
}

/** Letras y dígitos en mayúsculas: «ab-123.456» y «AB 123456» son el mismo documento. */
function normalizedCode(min: number, max: number) {
  const shape = new RegExp(`^[A-Z0-9]{${String(min)},${String(max)}}$`);
  return z
    .string()
    .max(40)
    .transform((value) => value.toUpperCase().replace(/[\s.\-/]/g, ''))
    .pipe(z.string().regex(shape));
}

/** País ISO 3166-1 alfa-2 de la lista oficial (no basta con dos letras). */
const IsoCountrySchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .refine(isIsoCountryAlpha2, 'país ISO 3166-1 alfa-2');

/**
 * El documento corregido. Vencido no sirve para viajar (y la aerolínea lo rechaza: `INVALID_VALUE`
 * «The expiry date of the identity document cannot be in the past»); a más de 20 años es un error de
 * tipeo. El titular no se teclea: es el pasajero de la reserva.
 */
const IdentityDocumentChangeSchema = z
  .object({
    type: z.enum(TRAVELER_DOCUMENT_TYPES),
    number: normalizedCode(4, 20),
    issuingCountry: IsoCountrySchema,
    nationality: IsoCountrySchema,
    expiryDate: z
      .string()
      .refine(isCalendarDate, 'fecha YYYY-MM-DD')
      .refine((value) => value > todayUtc(), 'documento vencido')
      .refine((value) => value <= yearsFromToday(20), 'vencimiento a más de 20 años'),
    birthDate: z
      .string()
      .refine(isCalendarDate, 'fecha YYYY-MM-DD')
      .refine((value) => value < todayUtc(), 'nacimiento en el futuro')
      .refine((value) => value >= yearsFromToday(-120), 'nacimiento hace más de 120 años')
      .optional(),
  })
  .strict();

/** El viajero frecuente: la aerolínea del programa (IATA) y el número. */
const LoyaltyChangeSchema = z
  .object({
    carrierCode: z
      .string()
      .trim()
      .transform((value) => value.toUpperCase())
      .pipe(z.string().regex(/^[A-Z0-9]{2}$/)),
    number: normalizedCode(4, 25),
  })
  .strict();

/**
 * Corregir los datos de los pasajeros de una reserva confirmada o emitida (SAB-25). Por pasajero
 * (`index`, base cero) y sólo lo que cambia: el documento, el viajero frecuente y el conjunto de
 * servicios especiales de una lista CERRADA de códigos —nunca texto libre, que sería un mensaje
 * libre a la aerolínea—. Un campo de más corta el pedido.
 */
export const ModifyTravelersSchema = z
  .object({
    travelers: z
      .array(
        z
          .object({
            index: z.number().int().min(0).max(8),
            identityDocument: IdentityDocumentChangeSchema.optional(),
            loyalty: LoyaltyChangeSchema.optional(),
            specialServices: z
              .array(z.enum(TRAVELER_SPECIAL_SERVICE_CODES))
              .max(TRAVELER_SPECIAL_SERVICE_CODES.length)
              .refine((codes) => new Set(codes).size === codes.length, 'servicios repetidos')
              .optional(),
          })
          .strict()
          .refine(
            (change) =>
              change.identityDocument !== undefined ||
              change.loyalty !== undefined ||
              change.specialServices !== undefined,
            'un pasajero sin cambios',
          ),
      )
      .min(1)
      .max(9)
      .refine(
        (list) => new Set(list.map((change) => change.index)).size === list.length,
        'un pasajero repetido',
      ),
  })
  .strict();
export type ModifyTravelersInput = z.infer<typeof ModifyTravelersSchema>;

/**
 * ¿El total guardado de la orden es el que el vendedor vio? `orders.total_amount` es BIGINT (0023)
 * y `pg` entrega BIGINT como TEXTO (`'34012'`), aunque `OrderRow` lo declare `number`: comparado
 * con `!==` contra el número del cuerpo, toda emisión salía con «el total cambió». Se compara el
 * valor entero, venga como número o como texto; cualquier otra forma no coincide.
 */
export function isSameMinorAmount(stored: unknown, expected: number): boolean {
  if (!Number.isSafeInteger(expected)) return false;
  if (typeof stored === 'number') return stored === expected;
  if (typeof stored === 'bigint') return stored === BigInt(expected);
  if (typeof stored === 'string' && /^-?\d{1,19}$/.test(stored)) {
    return BigInt(stored) === BigInt(expected);
  }
  return false;
}

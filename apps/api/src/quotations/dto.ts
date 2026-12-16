import { z } from '@sales-travel/validation';
import { BillingSchema } from './billing.js';

const dateTimeString = z
  .string()
  .trim()
  .min(1)
  .refine((s) => !Number.isNaN(Date.parse(s)), { message: 'invalid datetime' });

/**
 * La búsqueda y la oferta se persisten verbatim: passthrough para NO perder claves anidadas.
 *
 * Lo que va al asunto y al cuerpo del correo al cliente (`tripOf`, `quotationEmailHtml`). El resto
 * de la búsqueda se guarda tal cual, pero estos textos se acotan: sin tope, un vendedor mandaba un
 * asunto de megas desde el email de la agencia.
 */
const EMAIL_TEXT_MAX = 100;
const emailText = z.string().max(EMAIL_TEXT_MAX).nullish();

const SearchLegSchema = z
  .object({ origin: emailText, destination: emailText, departureDate: emailText })
  .passthrough();

const SearchCriteriaSchema = z
  .object({
    origin: emailText,
    destination: emailText,
    departureDate: emailText,
    returnDate: emailText,
    legs: z.array(SearchLegSchema).max(10).nullish(),
  })
  .passthrough();

const SelectedOfferSchema = z
  .object({
    fareFamily: z.object({ name: emailText }).passthrough().nullish(),
    total: z
      .object({ currency: z.string().max(10).nullish() })
      .passthrough()
      .nullish(),
  })
  .passthrough();

export const CreateQuotationSchema = z.object({
  searchCriteria: SearchCriteriaSchema,
  selectedOffer: SelectedOfferSchema,
  customerName: z.string().trim().max(200).optional(),
  customerEmail: z.string().trim().email().max(200).optional(),
  customerPhone: z.string().trim().max(40).optional(),
  notes: z.string().max(4000).optional(),
  expiresAt: dateTimeString,
});
export type CreateQuotationInput = z.infer<typeof CreateQuotationSchema>;

/** Lo que se puede pedir por PATCH: `booked` lo pone sólo la reserva confirmada (0104). */
export const QuotationStatusSchema = z.enum([
  'draft',
  'sent',
  'accepted',
  'rejected',
  'expired',
  'cancelled',
]);

/** Datos de cliente editables en la cotización (todos opcionales/anulables). */
export const UpdateQuotationCustomerSchema = z.object({
  customerName: z.string().trim().max(200).nullish(),
  customerEmail: z.string().trim().email().max(200).nullish(),
  customerPhone: z.string().trim().max(40).nullish(),
  notes: z.string().max(4000).nullish(),
  /** 0091: a nombre de quién se factura. Ausente = no se toca; `null` = se borra. */
  billing: BillingSchema.nullish(),
});
export type UpdateQuotationCustomerInput = z.infer<typeof UpdateQuotationCustomerSchema>;

/**
 * Cuántas filas trae un listado: las más nuevas primero, 100 de entrada y «Ver más» pide más
 * (QA-H-15). Un tope y no un cursor: el panel relee la lista después de cada acción y así no pierde
 * lo que ya había cargado. Más allá de 1000 hace falta buscar en el servidor.
 */
export const ListLimitQuerySchema = z
  .object({ limit: z.coerce.number().int().min(1).max(1000).default(100) })
  .strict();
export type ListLimitQuery = z.infer<typeof ListLimitQuerySchema>;

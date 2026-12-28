import { z } from '@sales-travel/validation';
import {
  cleanAnnouncementBody as cleanText,
  cleanAnnouncementTitle as cleanLine,
} from '../announcements/announcements.schemas.js';

export const PQR_KINDS = ['petition', 'complaint', 'claim', 'data_query', 'data_claim'] as const;
export type PqrKind = (typeof PQR_KINDS)[number];

export type PqrStatus = 'received' | 'in_progress' | 'answered';

export const PQR_KIND_LABEL: Readonly<Record<PqrKind, string>> = {
  petition: 'Petición',
  complaint: 'Queja',
  claim: 'Reclamo',
  data_query: 'Consulta sobre datos personales',
  data_claim: 'Reclamo sobre datos personales',
};

/**
 * Días hábiles para responder: 15 el reclamo de un consumidor (Ley 1480 de 2011, art. 58, num. 5,
 * lit. c), 10 la consulta y 15 el reclamo de datos personales (Ley 1581 de 2012, arts. 14 y 15). La
 * petición y la queja no tienen uno propio entre particulares: se les da el del reclamo.
 */
export const PQR_BUSINESS_DAYS: Readonly<Record<PqrKind, number>> = {
  petition: 15,
  complaint: 15,
  claim: 15,
  data_query: 10,
  data_claim: 15,
};

export const PQR_DESCRIPTION_MIN = 20;
export const PQR_DESCRIPTION_MAX = 4000;
export const PQR_ANSWER_MIN = 20;
export const PQR_ANSWER_MAX = 8000;

const length = (value: string): number => Array.from(value).length;

const text = (min: number, max: number, clean: (v: string) => string, what: string) =>
  z
    .string()
    .max(max * 4)
    .transform(clean)
    .refine((v) => length(v) >= min, { message: `${what}: escribe al menos ${min} caracteres.` })
    .refine((v) => length(v) <= max, { message: `${what}: usa como mucho ${max} caracteres.` });

const optionalLine = (max: number, what: string) =>
  text(0, max, cleanLine, what)
    .optional()
    .transform((v) => v || null);

const EmailSchema = z.string().trim().toLowerCase().email('Escribe un correo válido.').max(254);

export const FilePqrSchema = z
  .object({
    kind: z.enum(PQR_KINDS),
    name: text(2, 120, cleanLine, 'Nombre'),
    email: EmailSchema,
    phone: optionalLine(40, 'Teléfono'),
    agencyName: optionalLine(160, 'Agencia'),
    bookingRef: optionalLine(60, 'Reserva'),
    description: text(PQR_DESCRIPTION_MIN, PQR_DESCRIPTION_MAX, cleanText, 'Qué pasó'),
    /** La versión del texto de autorización que aceptó (Ley 1581 de 2012, art. 9). */
    consentVersion: z.string().regex(/^[0-9A-Za-z.-]{1,40}$/),
  })
  .strict();
export type FilePqrDto = z.infer<typeof FilePqrSchema>;

/** Sin validar la forma del radicado: uno mal escrito es el mismo «no la encontramos». */
export const PqrStatusSchema = z
  .object({ radicado: z.string().trim().min(1).max(40), email: EmailSchema })
  .strict();
export type PqrStatusDto = z.infer<typeof PqrStatusSchema>;

export const ListPqrSchema = z
  .object({
    view: z.enum(['open', 'answered']).default('open'),
    /** El principio de un radicado. Nada más: un correo en la URL quedaría en los registros. */
    radicado: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[0-9A-Z-]{1,20}$/, 'Busca por el número de radicado.')
      .optional(),
  })
  .strict();
export type ListPqrDto = z.infer<typeof ListPqrSchema>;

export const PqrIdSchema = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());

export const AnswerPqrSchema = z
  .object({ body: text(PQR_ANSWER_MIN, PQR_ANSWER_MAX, cleanText, 'Respuesta') })
  .strict();
export type AnswerPqrDto = z.infer<typeof AnswerPqrSchema>;

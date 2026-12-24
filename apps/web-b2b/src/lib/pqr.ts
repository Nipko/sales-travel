/**
 * Peticiones, quejas y reclamos: el formulario público (`/pqr`), su consulta (`/pqr/consulta`) y la
 * bandeja del superadmin (Plataforma → PQR). Los tipos y los topes son los de la API
 * (apps/api/src/pqr/pqr.schemas.ts), que vuelve a validarlo todo.
 */

export const PQR_KINDS = ['petition', 'complaint', 'claim', 'data_query', 'data_claim'] as const;
export type PqrKind = (typeof PQR_KINDS)[number];
export type PqrStatus = 'received' | 'in_progress' | 'answered';

interface KindCopy {
  readonly label: string;
  /** Cuándo es éste. */
  readonly hint: string;
  /** Días hábiles para responder: PQR_BUSINESS_DAYS del API. */
  readonly businessDays: number;
}

export const PQR_KIND: Readonly<Record<PqrKind, KindCopy>> = {
  petition: {
    label: 'Petición',
    hint: 'Pides información, un documento o una gestión.',
    businessDays: 15,
  },
  complaint: {
    label: 'Queja',
    hint: 'No estás conforme con la atención que recibiste.',
    businessDays: 15,
  },
  claim: {
    label: 'Reclamo',
    hint: 'Un servicio no se prestó, o no fue como te lo ofrecieron.',
    businessDays: 15,
  },
  data_query: {
    label: 'Consulta sobre datos personales',
    hint: 'Quieres saber qué datos tuyos tenemos y cómo los usamos.',
    businessDays: 10,
  },
  data_claim: {
    label: 'Reclamo sobre datos personales',
    hint: 'Pides corregir, actualizar o eliminar tus datos.',
    businessDays: 15,
  },
};

export const PQR_STATUS_LABEL: Readonly<Record<PqrStatus, string>> = {
  received: 'Recibida',
  in_progress: 'En trámite',
  answered: 'Respondida',
};

export const PQR_DESCRIPTION_MIN = 20;
export const PQR_DESCRIPTION_MAX = 4000;
export const PQR_ANSWER_MIN = 20;
export const PQR_ANSWER_MAX = 8000;

/** Súbela si cambia lo que la persona autoriza en el formulario: queda guardada con cada PQR. */
export const PQR_CONSENT_VERSION = '1.0';

// ───────────────────────────── Lo que escribe la persona ─────────────────────────────

export interface PqrInput {
  readonly kind: string;
  readonly description: string;
  readonly agencyName: string;
  readonly bookingRef: string;
  readonly name: string;
  readonly email: string;
  readonly phone: string;
  readonly consent: boolean;
}

export type PqrErrors = Partial<Record<keyof PqrInput, string>>;

/** El orden en que se muestran los campos: el foco va al primero con error. */
export const PQR_FIELD_ORDER = [
  'kind',
  'description',
  'agencyName',
  'bookingRef',
  'name',
  'email',
  'phone',
  'consent',
] as const satisfies readonly (keyof PqrInput)[];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isEmail(value: string): boolean {
  return value.trim().length <= 254 && EMAIL.test(value.trim());
}

export function isPqrKind(value: unknown): value is PqrKind {
  return (PQR_KINDS as readonly unknown[]).includes(value);
}

export function validatePqr(input: PqrInput): PqrErrors {
  const errors: PqrErrors = {};
  const description = Array.from(input.description.trim()).length;
  if (!isPqrKind(input.kind)) errors.kind = 'Elige el tipo de solicitud.';
  if (description < PQR_DESCRIPTION_MIN) {
    errors.description = `Cuéntanos qué pasó con al menos ${PQR_DESCRIPTION_MIN} caracteres.`;
  } else if (description > PQR_DESCRIPTION_MAX) {
    errors.description = `Usa como mucho ${PQR_DESCRIPTION_MAX} caracteres: van ${description}.`;
  }
  if (input.name.trim().length < 2) errors.name = 'Escribe tu nombre.';
  if (!isEmail(input.email)) errors.email = 'Escribe un correo válido: ahí te respondemos.';
  if (!input.consent) {
    errors.consent = 'Necesitamos tu autorización para registrar y responder la solicitud.';
  }
  return errors;
}

// ───────────────────────────── Lo que responde la API ─────────────────────────────

export interface FiledPqr {
  readonly radicado: string;
  readonly kind: PqrKind;
  readonly receivedAt: string;
  readonly dueOn: string;
  readonly emailed: boolean;
}

export interface PublicPqr {
  readonly radicado: string;
  readonly kind: PqrKind;
  readonly status: PqrStatus;
  readonly receivedAt: string;
  readonly dueOn: string;
  readonly answers: readonly { readonly body: string; readonly at: string }[];
}

export interface AdminPqrItem {
  readonly id: string;
  readonly radicado: string;
  readonly kind: PqrKind;
  readonly status: PqrStatus;
  readonly personName: string;
  readonly agencyName: string | null;
  readonly receivedAt: string;
  readonly dueOn: string;
  readonly answeredAt: string | null;
}

export interface AdminPqr extends AdminPqrItem {
  readonly personEmail: string;
  readonly personPhone: string | null;
  readonly bookingRef: string | null;
  readonly description: string;
  readonly events: readonly {
    readonly kind: string;
    readonly body: string | null;
    readonly actorName: string | null;
    readonly at: string;
  }[];
}

const PQR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPqrId(value: string): boolean {
  return PQR_ID.test(value);
}

/** El mensaje de un fallo. El tope por IP lo pone un guard que responde en inglés y sin `reason`. */
export function pqrErrorMessage(error: {
  readonly status: number;
  readonly message: string;
  readonly reason?: string;
}): string {
  return error.status === 429 && error.reason === undefined
    ? 'Recibimos muchos intentos seguidos. Espera unos minutos e inténtalo de nuevo.'
    : error.message;
}

// ───────────────────────────── Fechas ─────────────────────────────

const TIME_ZONE = 'America/Bogota';

/** "24 de diciembre de 2026, 3:05 p. m." en hora de Colombia: es la de la constancia. */
export function pqrInstant(iso: string): string {
  const at = new Date(iso);
  const date = new Intl.DateTimeFormat('es-CO', { dateStyle: 'long', timeZone: TIME_ZONE });
  const time = new Intl.DateTimeFormat('es-CO', { timeStyle: 'short', timeZone: TIME_ZONE });
  return `${date.format(at)}, ${time.format(at)}`;
}

/** Una fecha de calendario (AAAA-MM-DD), sin zona. */
export function pqrDay(isoDate: string): string {
  return new Intl.DateTimeFormat('es-CO', { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(`${isoDate}T00:00:00Z`),
  );
}

/** Cuánto falta para el plazo de una abierta, en días de calendario de Colombia. */
export function pqrDeadline(
  dueOn: string,
  now: Date,
): { readonly tone: 'neutral' | 'warning' | 'danger'; readonly label: string } {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(now);
  const days = Math.round((Date.parse(dueOn) - Date.parse(today)) / 86_400_000);
  const count = Math.abs(days) === 1 ? '1 día' : `${Math.abs(days)} días`;
  if (days < 0) return { tone: 'danger', label: `Venció hace ${count}` };
  if (days === 0) return { tone: 'danger', label: 'Vence hoy' };
  return { tone: days < 3 ? 'warning' : 'neutral', label: `Vence en ${count}` };
}

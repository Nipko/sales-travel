/**
 * Se intentó construir el adapter de LATAM sin las credenciales que hacen falta para llamar
 * a LATAM.
 *
 * Es un error y no un modo degradado: la alternativa histórica —caer a fixtures— fabricaba
 * ofertas con forma de tarifa real. Falla ruidoso en el arranque del adapter; quien sabe
 * convertir esa negativa en "proveedor no habilitado" es el factory de `apps/api`.
 *
 * Sólo lleva NOMBRES de campo, nunca valores: el mensaje acaba en logs y en stack traces.
 */
export class LatamCredentialsMissingError extends Error {
  constructor(readonly missing: readonly string[]) {
    super(
      `no se puede construir el adapter de LATAM NDC sin credenciales usables (faltan: ${missing.join(', ')})`,
    );
    this.name = 'LatamCredentialsMissingError';
  }
}

/**
 * Error tipado del proveedor LATAM NDC (red caída, timeout, auth/token, config faltante o
 * respuesta no parseable). `status === 0` indica fallo de red/timeout. Los errores de NEGOCIO
 * de LATAM viajan como XML 4xx parseado (los mappers los convierten en result.error), NO acá.
 */
/**
 * Lo que un error de LATAM le dice al circuit breaker de la búsqueda
 * (`apps/api/src/search/circuit-breaker.service.ts`, que lo lee por forma sin conocer este paquete).
 */
export interface LatamCircuitFailure {
  readonly circuit: 'COUNT' | 'IGNORE' | 'OPEN_ACCOUNT';
  readonly kind: string;
}

/**
 * Credencial rechazada: suspende sólo la cuenta con que salió la llamada. Con BYOC, cinco `401` de
 * la credencial de UNA agencia no pueden apagar LATAM para toda la red.
 */
const CREDENTIALS_REJECTED: LatamCircuitFailure = {
  circuit: 'OPEN_ACCOUNT',
  kind: 'CREDENTIALS_INVALID',
};

export class LatamApiError extends Error {
  /**
   * Efecto sobre el circuito. Ausente = caída del proveedor (red, 5xx, cuerpo roto), que cuenta.
   */
  readonly failure?: LatamCircuitFailure;

  /**
   * `false` sólo cuando el pedido NO llegó a LATAM (config incompleta, token que no se pudo
   * obtener). Es el contrato neutral que leen el saga de OrderCreate y la política de reintento de
   * cancelaciones: sin la marca, una credencial mal cargada dejaba la orden «pendiente de
   * conciliación» buscando en LATAM una reserva que nunca se pidió. Ausente = «no se sabe».
   */
  readonly sentToProvider?: false;

  constructor(
    readonly status: number,
    readonly body: string,
    readonly path: string,
    opts: { sentToProvider?: false; credentialsRejected?: true } = {},
  ) {
    super(`LATAM ${status} on ${path}: ${body.slice(0, 300)}`);
    this.name = 'LatamApiError';
    if (opts.sentToProvider === false) this.sentToProvider = false;
    if (opts.credentialsRejected === true || status === 401 || status === 403) {
      this.failure = CREDENTIALS_REJECTED;
    }
  }
}

/**
 * LATAM recibió una escritura y su respuesta no dice si la aplicó: un 5xx con `<Error>` (el motor
 * pudo fallar DESPUÉS de escribir) o un cuerpo sin raíz NDC, sin `Response` o sin `Order`.
 *
 * No es un rechazo. Convertirlo en `FAILED`/`success:false` era afirmar «no pasó nada» cuando
 * puede haber una reserva, un pago o una cancelación aplicados del otro lado. Las subclases
 * existen para que quien llama las reconozca por NOMBRE (`…OutcomeUnknownError`), sin depender de
 * este paquete.
 */
export abstract class LatamOutcomeUnknownError extends LatamApiError {}

/**
 * OrderCreate sin desenlace legible. El saga la trata como cualquier excepción que no trae
 * `sentToProvider: false`: `create-uncertain`, verificación antes de permitir otra reserva.
 */
export class LatamOrderCreateOutcomeUnknownError extends LatamOutcomeUnknownError {
  constructor(status: number, body: string, path: string) {
    super(status, body, path);
    this.name = 'LatamOrderCreateOutcomeUnknownError';
  }
}

/** Pago sin desenlace legible: reintentarlo a ciegas puede cobrar dos veces. */
export class LatamPayOutcomeUnknownError extends LatamOutcomeUnknownError {
  constructor(status: number, body: string, path: string) {
    super(status, body, path);
    this.name = 'LatamPayOutcomeUnknownError';
  }
}

/**
 * Cancelación sin desenlace legible. El nombre coincide con `CANCEL_OUTCOME_UNKNOWN_ERROR` de
 * `apps/api/src/orders/cancel-retry-policy.ts`: la orden queda por conciliar y no vuelve a
 * «confirmada» con un «rechazada» que puede ser falso.
 */
export class LatamCancelOutcomeUnknownError extends LatamOutcomeUnknownError {
  constructor(status: number, body: string, path: string) {
    super(status, body, path);
    this.name = 'LatamCancelOutcomeUnknownError';
  }
}

/** Status sintético de {@link LatamBusinessError}: LATAM respondió, pero dijo que no. */
export const LATAM_BUSINESS_ERROR_STATUS = 422;

/**
 * LATAM respondió con `<Error>` de negocio: fecha pasada, oferta vencida, documento inválido…
 *
 * Antes estos errores se convertían en un warning y la operación seguía: la revalidación devolvía
 * la oferta original como «confirmada» y la búsqueda devolvía «0 vuelos». Ahora se lanzan, y quien
 * llama decide qué hacer. Es subclase de {@link LatamApiError} para que el filtro HTTP y el
 * humanizador de `apps/api` la sigan atrapando sin cambios de cableado.
 *
 * `errors` lleva código y descripción de LATAM. No llevan PII: son mensajes de validación.
 */
export class LatamBusinessError extends LatamApiError {
  /**
   * Efecto sobre el circuit breaker de la búsqueda (`apps/api/src/search/circuit-breaker.service.ts`,
   * que lo lee por forma): LATAM respondió, así que no es una caída. Sin esto, cinco búsquedas con
   * una fecha pasada abrirían el circuito y apagarían LATAM para toda la red.
   */
  override readonly failure = { circuit: 'IGNORE', kind: 'business' } as const;

  constructor(
    readonly errors: readonly { code: string; desc: string }[],
    path: string,
    readonly trackId?: string,
  ) {
    super(LATAM_BUSINESS_ERROR_STATUS, errors.map((e) => `${e.code}: ${e.desc}`).join(' | '), path);
    this.name = 'LatamBusinessError';
  }

  hasCode(...codes: string[]): boolean {
    return this.errors.some((e) => codes.includes(e.code));
  }
}

/**
 * La búsqueda pide algo que este ACL no sabe pedirle a LATAM, y se corta ANTES del cable.
 *
 * Hoy: infantes con asiento propio. El AirShopping sólo manda `INF` (en brazos) y no hay evidencia
 * de que esta API acepte `INS`; cotizarlos como `INF` devolvía un precio menor que el real, y el
 * dedupe, que prefiere a LATAM en el empate, lo dejaba por encima de la tarifa correcta de otro
 * proveedor. El mensaje va tal cual al vendedor: no lleva datos del pasajero.
 */
export class LatamUnsupportedSearchError extends Error {
  /** No es una caída: LATAM ni siquiera fue consultado. */
  readonly failure = { circuit: 'IGNORE', kind: 'UNSUPPORTED_CRITERIA' } as const;
  readonly sentToProvider = false as const;

  constructor(message: string) {
    super(message);
    this.name = 'LatamUnsupportedSearchError';
  }
}

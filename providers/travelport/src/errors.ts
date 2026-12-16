/**
 * Errores del ACL de Travelport.
 *
 * Travelport devuelve muchos errores de negocio con HTTP 200 y el detalle en `Result/Error`
 * (docs/travelport/01 §5). Por eso el status HTTP no basta y el cliente inspecciona el cuerpo.
 */

/** Una entrada de `Result/Error` o `Result/Warning`, sólo con los campos que no son texto libre. */
export interface TravelportIssue {
  readonly severity: 'ERROR' | 'WARNING';
  readonly statusCode?: number;
  /** `API`, `1G`/`1P`/`1V` o el código de la aerolínea NDC. */
  readonly sourceId?: string;
  /** Rango: 2000 sistema, 3000 precio, 4000 reserva, 8000 ancillaries, 9000 búsqueda. */
  readonly sourceCode?: string;
  readonly category?: string;
  /** Texto del proveedor. Va al log redactado y al humanizador; NUNCA a `domain_events`. */
  readonly message?: string;
}

export class TravelportCredentialsMissingError extends Error {
  constructor(readonly missing: readonly string[]) {
    super(
      `no se puede construir el adapter de Travelport sin credenciales usables (faltan: ${missing.join(', ')})`,
    );
    this.name = 'TravelportCredentialsMissingError';
  }
}

/**
 * Lo que un error de Travelport le dice al circuit breaker de la búsqueda
 * (`apps/api/src/search/circuit-breaker.service.ts`, que lo lee por forma).
 */
export interface TravelportCircuitFailure {
  readonly circuit: 'COUNT' | 'IGNORE' | 'OPEN_ACCOUNT';
  readonly kind: string;
}

/** Ruta del endpoint OAuth, como la anota `TravelportTokenService` en sus errores. */
const TOKEN_PATH = '/oauth/token';

/**
 * ¿El error dice que la credencial de la cuenta no sirve? 401/403 en cualquier ruta, y cualquier
 * 4xx del endpoint OAuth salvo 408/429 (un `invalid_client` llega como 400).
 */
function isCredentialRejection(status: number, path: string): boolean {
  if (status === 401 || status === 403) return true;
  return path === TOKEN_PATH && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * Fallo de transporte, autenticación o respuesta ilegible. `status === 0` = red o timeout.
 *
 * Red, 5xx y cuerpo ilegible cuentan como caída. Una credencial rechazada suspende sólo la cuenta
 * con que salió la llamada: con BYOC, la credencial mala de UNA agencia no apaga Travelport para
 * toda la red.
 */
export class TravelportApiError extends Error {
  readonly failure?: TravelportCircuitFailure;

  constructor(
    readonly status: number,
    readonly path: string,
    readonly detail: string,
    readonly issues: readonly TravelportIssue[] = [],
  ) {
    super(`Travelport ${status} on ${path}: ${detail.slice(0, 300)}`);
    this.name = 'TravelportApiError';
    if (isCredentialRejection(status, path)) {
      this.failure = { circuit: 'OPEN_ACCOUNT', kind: 'CREDENTIALS_INVALID' };
    }
  }

  hasSourceCode(...codes: string[]): boolean {
    return this.issues.some((i) => i.sourceCode !== undefined && codes.includes(i.sourceCode));
  }
}

export const TRAVELPORT_BUSINESS_ERROR_STATUS = 422;

/**
 * Travelport respondió, pero dijo que no: fecha inválida, sin tarifa, oferta vencida…
 *
 * No abre el circuito: cinco búsquedas con una ruta sin vuelos no son una caída del proveedor.
 */
export class TravelportBusinessError extends TravelportApiError {
  override readonly failure = { circuit: 'IGNORE', kind: 'business' } as const;

  constructor(path: string, issues: readonly TravelportIssue[]) {
    super(
      TRAVELPORT_BUSINESS_ERROR_STATUS,
      path,
      issues
        .filter((i) => i.severity === 'ERROR')
        .map((i) => `${i.sourceId ?? '?'}/${i.sourceCode ?? '?'}`)
        .join(' | '),
      issues,
    );
    this.name = 'TravelportBusinessError';
  }
}

/** `SourceCode` 2599 «COMMUNICATION ERROR»: el host de la aerolínea o del GDS no respondió. */
export const TRAVELPORT_COMMUNICATION_ERROR_CODE = '2599';

/**
 * La operación existe en el puerto pero Travelport (o este ACL) no la ofrece: reembolso GDS,
 * reshop, pago diferido. Se lanza en vez de fingir un resultado.
 */
export class TravelportOperationNotSupportedError extends Error {
  constructor(readonly operation: string) {
    super(`Travelport no soporta '${operation}' en esta integración`);
    this.name = 'TravelportOperationNotSupportedError';
  }
}

/**
 * Una respuesta que no trae lo que el contrato promete (sin localizador tras un commit, sin
 * identificador de workbench). No es negocio ni red: es una respuesta que no sabemos leer.
 */
export class TravelportResponseShapeError extends Error {
  constructor(
    readonly path: string,
    readonly missing: string,
  ) {
    super(`respuesta de Travelport sin ${missing} en ${path}`);
    this.name = 'TravelportResponseShapeError';
  }
}

/**
 * Una escritura de cancelación o anulación (anulación en lote, commit de la cancelación) salió y
 * no sabemos si Travelport la aplicó: timeout, 5xx o un fallo después de que la anulación ya
 * entró. El nombre lo reconoce la política de cancelación de la API como desenlace desconocido:
 * se bloquea otro intento y se escala a conciliación en vez de decirle al vendedor que no pasó nada.
 */
export class TravelportCancelOutcomeUnknownError extends Error {
  constructor(
    readonly path: string,
    readonly step: 'void' | 'cancel-commit' | 'cancel-after-void',
    readonly underlying?: unknown,
  ) {
    super(`desenlace desconocido de Travelport en ${step} (${path})`);
    this.name = 'TravelportCancelOutcomeUnknownError';
  }
}

/** Sólo un "no" explícito del proveedor demuestra que la escritura no se aplicó. */
export function isExplicitRejection(err: unknown): boolean {
  return err instanceof TravelportBusinessError;
}

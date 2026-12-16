import type { CancelAllowance } from './booking/types';

/**
 * Despegar respondió, en el paso 1 de la cancelación, que esta reserva no se puede cancelar
 * (`DISALLOWED`) o no supo decirlo (`UNKNOWN`). No se pide la cotización ni se cancela: el flujo
 * no se puede saltar (docs/despegar/01 § Cancelación).
 */
export class DespegarCancelNotAllowedError extends Error {
  /**
   * Determinista por forma: no salió ningún write, así que la política de cancelación lo cierra
   * como rechazo y no como cancelación sin verificar. Tampoco es caída: no suma al circuito.
   */
  readonly retryable = false;
  readonly failure = { kind: 'BUSINESS', retry: 'NO_RETRY', circuit: 'IGNORE' } as const;

  constructor(readonly allowance: CancelAllowance) {
    super(
      `Despegar no permite cancelar el producto (${allowance.allowance}${
        allowance.disallowedReason ? `: ${allowance.disallowedReason}` : ''
      })`,
    );
    this.name = 'DespegarCancelNotAllowedError';
  }
}

/** `/reservations` no devolvió el producto de esa reserva: no hay con qué cancelar. */
export class DespegarReservationNotFoundError extends Error {
  /** Igual que el rechazo del paso 1: falló antes del write, nada que conciliar. */
  readonly retryable = false;
  readonly failure = { kind: 'NO_DATA', retry: 'NO_RETRY', circuit: 'IGNORE' } as const;

  constructor() {
    super('Despegar no devolvió el producto de la reserva en /reservations');
    this.name = 'DespegarReservationNotFoundError';
  }
}

/**
 * Despegar contestó un importe sin moneda. Nunca se asume `USD` (como TBO S-08): un precio en COP
 * leído como dólares se vendería por cientos de veces su valor.
 */
export class DespegarMissingCurrencyError extends Error {
  constructor(readonly where: 'prebook' | 'roompack') {
    super('Despegar no informó la moneda de la tarifa. Vuelve a buscar e intenta de nuevo.');
    this.name = 'DespegarMissingCurrencyError';
  }
}

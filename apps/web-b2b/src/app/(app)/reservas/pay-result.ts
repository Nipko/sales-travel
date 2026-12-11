/*
 * Qué quedó después de un `POST /orders/:id/pay` aceptado por el proveedor.
 *
 * Aceptado no es pagado: LATAM puede contestar `OPENED` («el pago sigue en proceso»), que llega
 * como éxito con estado `confirmed` y un aviso. El API sólo da por pagada la orden que vuelve
 * emitida (`ticketed`); la pantalla tiene que decir lo mismo, o el vendedor cree que cobró y la
 * fila deja de ofrecer el pago que en realidad sigue abierto.
 */

export const PAY_RESULT_MESSAGES = {
  paid: 'Pago procesado exitosamente',
  inProcess:
    'El pago quedó en proceso en la aerolínea. Actualiza la reserva en unos minutos para ver si quedó pagada.',
} as const;

export type PayResultTone = 'ok' | 'warning';

export interface PayResult {
  /** La orden quedó emitida: se puede pintar como pagada sin esperar a releerla. */
  readonly paid: boolean;
  /** El estado nuevo, sólo si quedó pagada. */
  readonly status?: string;
  readonly tone: PayResultTone;
  readonly message: string;
}

export function payResultOf(outcome: {
  readonly status?: string;
  readonly warnings: readonly string[];
}): PayResult {
  const warnings = outcome.warnings.map((w) => w.trim()).filter((w) => w !== '');
  if (outcome.status === 'ticketed') {
    return warnings.length === 0
      ? { paid: true, status: 'ticketed', tone: 'ok', message: PAY_RESULT_MESSAGES.paid }
      : {
          paid: true,
          status: 'ticketed',
          tone: 'warning',
          message: `${PAY_RESULT_MESSAGES.paid}. ${warnings.join(' ')}`,
        };
  }
  return {
    paid: false,
    tone: 'warning',
    message: warnings.length > 0 ? warnings.join(' ') : PAY_RESULT_MESSAGES.inProcess,
  };
}

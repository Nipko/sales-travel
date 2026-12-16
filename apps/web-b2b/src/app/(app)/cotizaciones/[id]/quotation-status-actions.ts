import { errorMessageOf } from '../../../../lib/order-payment';

/**
 * Los cambios de estado que el vendedor marca a mano en la cotización de vuelo. Sólo desde una
 * enviada: así lo decidió el founder (QA-M-04, quotation-status.ts en la API). Un borrador pasa a
 * enviada al mandarla por correo; el resto de las salidas las pone el sistema.
 */
export interface QuotationStatusAction {
  readonly to: 'accepted' | 'rejected';
  readonly label: string;
}

const ACTIONS: readonly QuotationStatusAction[] = [
  { to: 'accepted', label: 'Marcar aceptada' },
  { to: 'rejected', label: 'Marcar rechazada' },
];

export function quotationStatusActions(status: string): readonly QuotationStatusAction[] {
  return status === 'sent' ? ACTIONS : [];
}

/**
 * El estado después de que el correo salió: el API pasa el borrador a enviada al mandarlo. Sin
 * reflejarlo aquí la pantalla seguía en «Borrador» y no ofrecía marcarla hasta recargar.
 */
export function statusAfterEmailSent(status: string): string {
  return status === 'draft' ? 'sent' : status;
}

/**
 * Por qué no salió el correo. El 409 (cancelada, rechazada, vencida, reservada o pasada de fecha)
 * trae su motivo en español y va tal cual; el «Conflict» genérico de Nest nunca gana.
 */
export function sendEmailFailureText(body: unknown): string {
  return errorMessageOf(body) ?? 'No se pudo enviar.';
}

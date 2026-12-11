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

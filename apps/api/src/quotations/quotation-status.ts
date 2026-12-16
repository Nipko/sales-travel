import { ConflictException } from '@nestjs/common';
import type { QuotationStatus } from '../database/database.types.js';

/**
 * Las transiciones de estado de una cotización (QA-M-04, decisión del founder del 2026-11-30). La
 * misma tabla vive en la base (`quotation_status_allowed`, db/migrations/0104), que es la red de
 * abajo; ésta da el 409 con las salidas válidas.
 *
 * `booked` no está: sólo la pone la base cuando se confirma la reserva de la cotización.
 */
export const QUOTATION_TRANSITIONS: Readonly<Record<QuotationStatus, readonly QuotationStatus[]>> =
  {
    draft: ['sent', 'cancelled'],
    sent: ['accepted', 'rejected', 'expired', 'cancelled'],
    accepted: ['cancelled'],
    rejected: ['draft'],
    expired: ['draft'],
    cancelled: ['draft'],
    booked: [],
  };

export function canTransition(from: QuotationStatus, to: QuotationStatus): boolean {
  return from === to || QUOTATION_TRANSITIONS[from].includes(to);
}

export class QuotationStatusTransitionError extends ConflictException {
  readonly reason = 'QUOTATION_STATUS_TRANSITION';
  readonly publicDetails: { readonly from: QuotationStatus; readonly allowed: QuotationStatus[] };

  constructor(from: QuotationStatus, to: QuotationStatus) {
    const allowed = [...QUOTATION_TRANSITIONS[from]];
    super(
      from === 'booked'
        ? 'La cotización ya se convirtió en reserva: su estado no cambia.'
        : `Una cotización en estado ${from} no pasa a ${to}. Puede pasar a: ${allowed.join(', ') || 'ninguno'}.`,
    );
    this.name = 'QuotationStatusTransitionError';
    this.publicDetails = { from, allowed };
  }
}

/** Estados con los que la cotización ya no se manda al cliente, y cómo se dice. */
const NOT_SENDABLE: Partial<Record<QuotationStatus, string>> = {
  cancelled:
    'Esta cotización está cancelada: no se envía al cliente. Reábrela o haz una nueva búsqueda.',
  rejected:
    'Esta cotización está rechazada: no se envía al cliente. Reábrela o haz una nueva búsqueda.',
  expired:
    'Esta cotización está vencida: no se envía al cliente. Reábrela o haz una nueva búsqueda.',
  booked: 'Esta cotización ya se convirtió en reserva: no se envía otra vez como cotización.',
};

export class QuotationNotSendableError extends ConflictException {
  readonly reason = 'QUOTATION_NOT_SENDABLE';

  constructor(message: string) {
    super(message);
    this.name = 'QuotationNotSendableError';
  }
}

/**
 * El correo le dice al cliente «Responde este correo para confirmar tu reserva» con el precio
 * guardado: una cotización cerrada o con la tarifa vencida no puede salir así.
 *
 * Por fecha sólo vence la vigencia que declaró el PROVEEDOR (`expiresAtSource: 'provider'`), igual
 * que en el panel: la de política de la plataforma es un TTL nuestro y no dice que el precio cayó.
 */
export function assertQuotationSendable(
  row: { status: QuotationStatus; expires_at: Date; selected_offer: unknown },
  now: Date = new Date(),
): void {
  const closed = NOT_SENDABLE[row.status];
  if (closed !== undefined) throw new QuotationNotSendableError(closed);
  const offer = row.selected_offer;
  const fromProvider =
    typeof offer === 'object' &&
    offer !== null &&
    (offer as { expiresAtSource?: unknown }).expiresAtSource === 'provider';
  if (fromProvider && row.expires_at.getTime() < now.getTime()) {
    throw new QuotationNotSendableError(
      'El precio de esta cotización venció: no se envía al cliente con una tarifa vieja. Verifica el precio o haz una nueva búsqueda.',
    );
  }
}

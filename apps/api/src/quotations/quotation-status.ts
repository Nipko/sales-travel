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

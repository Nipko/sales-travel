import { describe, expect, it } from 'vitest';
import { quotationStatusActions } from './quotation-status-actions';

describe('quotationStatusActions', () => {
  it('ofrece aceptar o rechazar sólo una cotización enviada', () => {
    expect(quotationStatusActions('draft')).toEqual([]);
    expect(quotationStatusActions('sent').map((a) => a.label)).toEqual([
      'Marcar aceptada',
      'Marcar rechazada',
    ]);
    for (const s of ['accepted', 'rejected', 'expired', 'cancelled', 'booked']) {
      expect(quotationStatusActions(s)).toEqual([]);
    }
  });
});

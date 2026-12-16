import { describe, expect, it } from 'vitest';
import {
  quotationStatusActions,
  sendEmailFailureText,
  statusAfterEmailSent,
} from './quotation-status-actions';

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

describe('statusAfterEmailSent', () => {
  it('el borrador enviado por correo pasa a enviada y ya ofrece marcarla', () => {
    expect(statusAfterEmailSent('draft')).toBe('sent');
    expect(quotationStatusActions(statusAfterEmailSent('draft'))).toHaveLength(2);
  });

  it('reenviar no cambia ningún otro estado', () => {
    for (const s of ['sent', 'accepted', 'rejected', 'expired', 'cancelled', 'booked']) {
      expect(statusAfterEmailSent(s)).toBe(s);
    }
  });
});

describe('sendEmailFailureText', () => {
  it('el motivo del 409 llega tal cual, no el «Conflict» de Nest', () => {
    const motivo = 'La cotización está cancelada: no se puede enviar.';
    expect(sendEmailFailureText({ message: motivo, error: 'Conflict', statusCode: 409 })).toBe(
      motivo,
    );
    expect(sendEmailFailureText({ error: motivo })).toBe(motivo);
  });

  it('sin motivo, el texto de respaldo', () => {
    expect(sendEmailFailureText({})).toBe('No se pudo enviar.');
    expect(sendEmailFailureText(null)).toBe('No se pudo enviar.');
  });
});

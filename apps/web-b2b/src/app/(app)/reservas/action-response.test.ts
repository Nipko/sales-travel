import { describe, expect, it } from 'vitest';
import { actionFailureOf } from './action-response';

describe('actionFailureOf', () => {
  it('2xx con JSON: no hay fallo', () => {
    expect(actionFailureOf(200, { ok: true, data: { services: [] } }, 'x')).toBeNull();
  });

  it('un error del API dice su motivo, no «no hay servicios»', () => {
    expect(
      actionFailureOf(409, { ok: true, data: { error: 'La reserva está cancelada.' } }, 'x'),
    ).toBe('La reserva está cancelada.');
    expect(actionFailureOf(502, { ok: true, data: { message: ['Proveedor caído'] } }, 'x')).toBe(
      'Proveedor caído',
    );
  });

  it('un error sin texto usa el de respaldo', () => {
    expect(actionFailureOf(500, { ok: true, data: {} }, 'No se pudo.')).toBe('No se pudo.');
  });

  it('una respuesta que no es JSON lleva el mensaje de readJson', () => {
    expect(actionFailureOf(504, { ok: false, status: 504, message: 'Tardó.' }, 'x')).toBe('Tardó.');
  });
});

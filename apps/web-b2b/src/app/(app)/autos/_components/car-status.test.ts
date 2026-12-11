import { describe, expect, it } from 'vitest';
import { carDateTimeLabel, isOnHold, statusLabel } from './car-status';

describe('statusLabel — estado de la arrendadora en español', () => {
  it('traduce los estados conocidos sin importar mayúsculas', () => {
    expect(statusLabel('Active')).toBe('Confirmada');
    expect(statusLabel('On Hold')).toBe('En espera');
    expect(statusLabel('CANCELLED')).toBe('Cancelada');
    expect(statusLabel('On Request')).toBe('A confirmar');
  });

  it('uno desconocido sale como vino; vacío, «Sin estado»', () => {
    expect(statusLabel('Weird')).toBe('Weird');
    expect(statusLabel('')).toBe('Sin estado');
  });

  it('isOnHold reconoce on_hold', () => {
    expect(isOnHold('ON_HOLD')).toBe(true);
    expect(isOnHold('Active')).toBe(false);
  });
});

describe('carDateTimeLabel — dd/mm/aaaa hh:mm sin zona', () => {
  it('con hora', () => {
    expect(carDateTimeLabel('2026-12-10T09:30:00')).toBe('10/12/2026 09:30');
    expect(carDateTimeLabel('2026-12-10 18:05')).toBe('10/12/2026 18:05');
  });

  it('sólo fecha', () => {
    expect(carDateTimeLabel('2026-12-10')).toBe('10/12/2026');
  });

  it('lo que no reconoce sale como vino', () => {
    expect(carDateTimeLabel('10/12/2026')).toBe('10/12/2026');
  });
});

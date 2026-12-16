import { describe, expect, it } from 'vitest';
import { PAY_RESULT_MESSAGES, payResultOf } from './pay-result';

describe('payResultOf', () => {
  it('emitida sin avisos: pagada', () => {
    expect(payResultOf({ status: 'ticketed', warnings: [] })).toEqual({
      paid: true,
      status: 'ticketed',
      tone: 'ok',
      message: PAY_RESULT_MESSAGES.paid,
    });
  });

  it('LATAM en proceso (confirmed + aviso): no está pagada y se dice el aviso', () => {
    const aviso = 'El pago sigue en proceso en LATAM. Consulta el estado en unos minutos.';
    expect(payResultOf({ status: 'confirmed', warnings: [aviso] })).toEqual({
      paid: false,
      tone: 'warning',
      message: aviso,
    });
  });

  it('sin estado emitido ni aviso: en proceso, con el texto por defecto', () => {
    for (const outcome of [{ status: 'confirmed', warnings: [] }, { warnings: [' '] }]) {
      const result = payResultOf(outcome);
      expect(result.paid).toBe(false);
      expect(result.status).toBeUndefined();
      expect(result.message).toBe(PAY_RESULT_MESSAGES.inProcess);
    }
  });

  it('emitida con aviso: pagada, pero el aviso no se calla', () => {
    const result = payResultOf({ status: 'ticketed', warnings: ['Tiquete con observaciones.'] });
    expect(result.paid).toBe(true);
    expect(result.tone).toBe('warning');
    expect(result.message).toContain('Tiquete con observaciones.');
  });
});

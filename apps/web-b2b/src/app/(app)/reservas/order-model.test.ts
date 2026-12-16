import { describe, expect, it } from 'vitest';
import { formatOrderMoney } from './order-model';

describe('formatOrderMoney', () => {
  it('respeta los centavos de las monedas con decimales', () => {
    const usd = formatOrderMoney(34_567, 'USD');
    expect(usd).toContain('345,67');
    expect(usd).not.toContain('346');
  });

  it('los pesos colombianos van sin decimales', () => {
    expect(formatOrderMoney(1_250_000_00, 'COP')).not.toMatch(/,\d{2}$/);
  });
});

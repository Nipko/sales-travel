import { describe, expect, it } from 'vitest';
import { clockLabel } from './office-hours';

describe('horarios de oficinas (CAMP-38)', () => {
  it('«0700» se lee 07:00; lo que ya viene formateado no se toca', () => {
    expect(clockLabel('0700')).toBe('07:00');
    expect(clockLabel('2200')).toBe('22:00');
    expect(clockLabel('07:00')).toBe('07:00');
  });
});

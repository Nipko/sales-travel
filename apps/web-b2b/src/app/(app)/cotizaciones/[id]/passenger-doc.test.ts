import { describe, expect, it } from 'vitest';
import { docIssues, normalizeDocNumber } from './passenger-doc';

const TODAY = '2026-12-11';

describe('documento del pasajero con las reglas del API', () => {
  it('quita puntos y espacios del número', () => {
    expect(normalizeDocNumber('1.020.345.678')).toBe('1020345678');
    expect(normalizeDocNumber('AB 123456')).toBe('AB123456');
  });

  it('una cédula con puntos pasa; un número con barras no', () => {
    expect(
      docIssues({ type: 'CC', number: '1.020.345.678', issuingCountryCode: 'CO' }, 'CO', TODAY),
    ).toEqual([]);
    expect(
      docIssues({ type: 'CC', number: 'A/12', issuingCountryCode: 'CO' }, 'CO', TODAY),
    ).toEqual(['número de documento (4 a 20 letras o números)']);
  });

  it('pasaporte vencido y nacionalidad vacía se dicen junto al pasajero', () => {
    expect(
      docIssues(
        { type: 'P', number: 'AB123456', issuingCountryCode: 'CO', expiryDate: '2026-01-01' },
        '',
        TODAY,
      ),
    ).toEqual(['nacionalidad', 'un pasaporte vigente (está vencido)']);
  });
});

import { describe, expect, it } from 'vitest';
import { formatLegalDate, resolvePublication } from './publication';

const prod = { nodeEnv: 'production', preview: undefined };

describe('publicación de los textos legales', () => {
  it('sin fecha, en producción no se ven: un merge no pone a regir un texto sin revisar', () => {
    expect(resolvePublication(null, prod)).toEqual({ visible: false, effectiveDate: null });
  });

  it('sin fecha, se pueden revisar en desarrollo o con la vista previa', () => {
    expect(resolvePublication(null, { ...prod, nodeEnv: 'development' }).visible).toBe(true);
    expect(resolvePublication(null, { ...prod, preview: '1' }).visible).toBe(true);
    expect(resolvePublication(null, { ...prod, preview: '0' }).visible).toBe(false);
  });

  it('con fecha, rigen en producción', () => {
    expect(resolvePublication('2027-01-15', prod)).toEqual({
      visible: true,
      effectiveDate: '2027-01-15',
    });
  });

  it('la fecha no se corre de día por la zona horaria', () => {
    expect(formatLegalDate('2027-01-15')).toBe('15 de enero de 2027');
  });
});

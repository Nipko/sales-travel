import { describe, expect, it } from 'vitest';
import { CalendarDateSchema, DateInputSchema, isCalendarDate } from '@sales-travel/validation';

describe('QA-M-03 una sola definición de fecha', () => {
  it('isCalendarDate: forma YYYY-MM-DD y que exista', () => {
    expect(isCalendarDate('2027-02-28')).toBe(true);
    expect(isCalendarDate('2028-02-29')).toBe(true);
    expect(isCalendarDate('2027-02-29')).toBe(false);
    expect(isCalendarDate('2027-02-31')).toBe(false);
    expect(isCalendarDate('27-02-01')).toBe(false);
    expect(isCalendarDate('2027-02-01T00:00:00Z')).toBe(false);
  });

  it('CalendarDateSchema: el mensaje dice qué falló', () => {
    const forma = CalendarDateSchema.safeParse('01/02/2027');
    const noExiste = CalendarDateSchema.safeParse('2027-02-31');
    expect(forma.success || forma.error.issues[0]?.message).toBe('fecha esperada YYYY-MM-DD');
    expect(noExiste.success || noExiste.error.issues[0]?.message).toBe('esa fecha no existe');
  });

  it('DateInputSchema: fecha o fecha y hora; un día imposible no pasa', () => {
    expect(DateInputSchema.safeParse('2027-02-01').success).toBe(true);
    expect(DateInputSchema.safeParse('2027-02-01T10:00:00Z').success).toBe(true);
    expect(DateInputSchema.safeParse('nunca').success).toBe(false);
    expect(DateInputSchema.safeParse('2027-02-31').success).toBe(false);
  });
});

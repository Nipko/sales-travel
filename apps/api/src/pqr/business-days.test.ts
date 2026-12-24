import { describe, expect, it } from 'vitest';
import {
  addBusinessDays,
  colombianDate,
  colombianHolidays,
  easterSunday,
} from './business-days.js';

describe('festivos de Colombia', () => {
  it('la Pascua', () => {
    expect(easterSunday(2026).toISOString().slice(0, 10)).toBe('2026-04-05');
    expect(easterSunday(2027).toISOString().slice(0, 10)).toBe('2027-03-28');
  });

  it('los 18 de 2026', () => {
    expect([...colombianHolidays(2026)].sort()).toEqual([
      '2026-01-01',
      '2026-01-12',
      '2026-03-23',
      '2026-04-02',
      '2026-04-03',
      '2026-05-01',
      '2026-05-18',
      '2026-06-08',
      '2026-06-15',
      '2026-06-29',
      '2026-07-20',
      '2026-08-07',
      '2026-08-17',
      '2026-10-12',
      '2026-11-02',
      '2026-11-16',
      '2026-12-08',
      '2026-12-25',
    ]);
  });
});

describe('addBusinessDays', () => {
  it('cuenta desde el día siguiente y salta el fin de semana', () => {
    expect(addBusinessDays('2026-09-01', 1)).toBe('2026-09-02');
    expect(addBusinessDays('2026-09-04', 1)).toBe('2026-09-07');
  });

  it('salta los festivos, también al cambiar de año', () => {
    // 24-dic-2026 es jueves; el 25, el 1 y el 11 de enero son festivos.
    expect(addBusinessDays('2026-12-24', 10)).toBe('2027-01-12');
    expect(addBusinessDays('2026-12-24', 15)).toBe('2027-01-19');
  });

  it('radicada un sábado o un festivo, el primer día es el siguiente hábil', () => {
    expect(addBusinessDays('2026-09-05', 1)).toBe('2026-09-07');
    expect(addBusinessDays('2026-12-25', 1)).toBe('2026-12-28');
  });
});

it('el día es el de Colombia, no el del servidor', () => {
  expect(colombianDate(new Date('2026-12-25T03:00:00Z'))).toBe('2026-12-24');
});

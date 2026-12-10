import { describe, expect, it } from 'vitest';
import { birthdateLabel, preferenceLines } from './ClientesClient';

describe('ficha del viajero (CAMP-37)', () => {
  it('la fecha de nacimiento se lee como fecha, sin la hora UTC', () => {
    expect(birthdateLabel('1988-02-01T00:00:00.000Z')).toBe('01/02/1988');
    expect(birthdateLabel('1989-11-13')).toBe('13/11/1989');
  });

  it('las preferencias son las del cliente; sin ninguna, no se inventan', () => {
    expect(preferenceLines(undefined)).toEqual([]);
    expect(preferenceLines({})).toEqual([]);
    expect(preferenceLines({ seat: 'Ventana', meal: 'Vegetariana' })).toEqual([
      '💺 Asiento: Ventana',
      '🥗 Dieta: Vegetariana',
    ]);
  });
});

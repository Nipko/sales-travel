import { describe, expect, it } from 'vitest';
import { lookedUpOf, lookupChanged } from './reservation-lookup';

/*
 * «Gestionar reserva»: cancelar y activar van con la reserva consultada. Si el vendedor cambió el
 * apellido o el código después, el diálogo decía ABC123 y se mandaba XYZ789.
 */

describe('lookupChanged', () => {
  const looked = lookedUpOf(' García ', 'abc123 ');

  it('sin consulta no hay nada que comparar', () => {
    expect(lookupChanged(null, 'García', 'ABC123')).toBe(false);
  });

  it('mayúsculas y espacios no cuentan como otro dato', () => {
    expect(looked).toEqual({ lastName: 'García', code: 'abc123' });
    expect(lookupChanged(looked, 'garcía', ' ABC123')).toBe(false);
  });

  it('otro código u otro apellido después de consultar bloquea cancelar y activar', () => {
    expect(lookupChanged(looked, 'García', 'XYZ789')).toBe(true);
    expect(lookupChanged(looked, 'Pérez', 'ABC123')).toBe(true);
  });
});

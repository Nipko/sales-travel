/*
 * «Gestionar reserva» sin React: cancelar y activar van con el apellido y el código de la reserva
 * que se consultó, no con lo que quedó escrito en los campos. Si el vendedor los cambió después de
 * consultar, el diálogo decía un código y se mandaba otro.
 */

export interface LookedUp {
  readonly lastName: string;
  readonly code: string;
}

/** Lo que se consultó, normalizado como lo manda la acción (sin espacios). */
export function lookedUpOf(lastName: string, code: string): LookedUp {
  return { lastName: lastName.trim(), code: code.trim() };
}

/** ¿Los campos ya no son los de la reserva consultada? Mayúsculas y espacios no cuentan. */
export function lookupChanged(looked: LookedUp | null, lastName: string, code: string): boolean {
  if (looked === null) return false;
  return (
    lastName.trim().toLocaleLowerCase('es') !== looked.lastName.toLocaleLowerCase('es') ||
    code.trim().toUpperCase() !== looked.code.toUpperCase()
  );
}

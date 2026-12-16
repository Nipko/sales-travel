/*
 * El apellido del conductor que guarda la orden de auto (`passengers[0].surname`), y la comparación
 * con el que escribe el vendedor. AgentCars identifica la reserva por apellido + código: la orden
 * tiene que pedir lo mismo, o con el código de una reserva y otro apellido se cancelaba igual.
 */

export function driverSurname(passengers: unknown): string | undefined {
  let parsed = passengers;
  if (typeof passengers === 'string') {
    try {
      parsed = JSON.parse(passengers) as unknown;
    } catch {
      return undefined;
    }
  }
  const list: unknown[] = Array.isArray(parsed) ? parsed : [];
  const first = list[0];
  if (!first || typeof first !== 'object') return undefined;
  const surname = (first as Record<string, unknown>)['surname'];
  return typeof surname === 'string' && surname.trim() ? surname.trim() : undefined;
}

// «Pérez», «perez » y «PEREZ» son el mismo apellido: el vendedor no siempre lo escribe con tildes.
function foldSurname(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase('es');
}

export function sameSurname(typed: string, stored: string): boolean {
  return foldSurname(typed) === foldSurname(stored);
}

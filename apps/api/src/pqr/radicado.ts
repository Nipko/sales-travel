import { randomInt } from 'node:crypto';

/** Sin 0, 1, I ni O: el radicado se dicta por teléfono y se copia a mano. */
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** `PQR-2026-7KQF9XMT`: el año y 8 caracteres al azar (por qué no un consecutivo: 0115). */
export function newRadicado(date: string): string {
  const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return `PQR-${date.slice(0, 4)}-${code}`;
}

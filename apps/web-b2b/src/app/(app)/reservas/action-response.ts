/*
 * Una respuesta de una acción de la reserva (servicios, consultar, repricing) que no salió bien
 * tiene que decir POR QUÉ. Leída como si fuera la respuesta buena, un 4xx/5xx sin `services` o sin
 * `ticketNumbers` se pintaba como «no hay servicios» o «no se encontraron tickets»: el vendedor
 * concluía algo falso sobre la reserva en vez de saber que la consulta falló.
 */

import { errorMessageOf } from '../../../lib/order-payment';
import type { JsonRead } from '../../../lib/read-json';

/** `null` si la respuesta es 2xx con JSON; si no, el texto para el vendedor. */
export function actionFailureOf(
  status: number,
  read: JsonRead<unknown>,
  fallback: string,
): string | null {
  if (!read.ok) return read.message;
  if (status >= 200 && status < 300) return null;
  return errorMessageOf(read.data) ?? fallback;
}

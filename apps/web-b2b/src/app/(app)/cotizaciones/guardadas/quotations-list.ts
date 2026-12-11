/*
 * Leer `GET /api/quotations` sin confundir un fallo con una lista vacía: «No hay cotizaciones aún»
 * cuando el API respondió 500 hacía creer al vendedor que había perdido su trabajo.
 */

import { errorMessageOf } from '../../../../lib/order-payment';
import type { JsonRead } from '../../../../lib/read-json';

export const QUOTATIONS_LIST_MESSAGES = {
  loadFailed: 'No pudimos cargar tus cotizaciones. Inténtalo de nuevo en unos segundos.',
  connection: 'No pudimos conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.',
} as const;

export type QuotationsListResult<T> =
  | { readonly ok: true; readonly quotations: T[]; readonly hasMore: boolean }
  | { readonly ok: false; readonly message: string };

export function quotationsListResultOf<T>(
  status: number,
  read: JsonRead<{ quotations?: T[]; hasMore?: boolean; error?: string; message?: unknown }>,
): QuotationsListResult<T> {
  if (!read.ok) return { ok: false, message: read.message };
  if (status < 200 || status >= 300 || !Array.isArray(read.data.quotations)) {
    return {
      ok: false,
      message: errorMessageOf(read.data) ?? QUOTATIONS_LIST_MESSAGES.loadFailed,
    };
  }
  return { ok: true, quotations: read.data.quotations, hasMore: read.data.hasMore === true };
}

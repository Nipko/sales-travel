import { readJson } from '../../../lib/read-json';

export const NETWORK_ERROR_MESSAGE = 'No pudimos conectar con el servidor. Inténtalo de nuevo.';

export type ClientesApiResult<T> =
  | { readonly ok: true; readonly data: T | null }
  | { readonly ok: false; readonly error: string | null };

/**
 * Llamada al API de clientes/CRM que nunca lanza.
 *
 * `data` es `null` cuando la respuesta fue correcta pero sin JSON (un DELETE con 204). En el error,
 * `error` es el mensaje del API o el de {@link readJson} para cuerpos que no son nuestros; `null`
 * si el API no dijo nada y le toca a la pantalla poner su propio texto.
 */
export async function sendClientesRequest<T>(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<ClientesApiResult<T>> {
  let res: Response;
  try {
    res = await fetchImpl(url, init);
  } catch {
    return { ok: false, error: NETWORK_ERROR_MESSAGE };
  }

  const read = await readJson<unknown>(res);
  if (res.ok) return { ok: true, data: read.ok ? (read.data as T) : null };
  if (!read.ok) return { ok: false, error: read.message };
  const body = read.data;
  const error =
    typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
      ? body.error
      : null;
  return { ok: false, error };
}

import type { Page } from '@playwright/test';

/**
 * Una ruta `/api/*` del panel pedida DESDE la página, con las cookies del navegador.
 *
 * `page.request` no sirve para esto en un panel compilado servido por `http`: las cookies de sesión
 * y de agencia salen `Secure` (NODE_ENV=production) y el cliente HTTP de Playwright no las manda
 * por `http`, mientras que Chromium sí, porque trata 127.0.0.1 y localhost como origen seguro. En
 * la Mac (`pruebas.sh e2e`) eso dejaba las rutas en «No tenant»: la lectura volvía vacía y la
 * restauración final fallaba (docs/qa/02, F44 y F49).
 */
export async function panelApi<T = unknown>(
  page: Page,
  method: 'GET' | 'PATCH' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<{ status: number; ok: boolean; data: T }> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const res = await fetch(path, {
        method,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let data: unknown = text;
      try {
        data = JSON.parse(text);
      } catch {
        // No era JSON: queda el texto.
      }
      return { status: res.status, ok: res.ok, data: data as T };
    },
    { method, path, body },
  );
}

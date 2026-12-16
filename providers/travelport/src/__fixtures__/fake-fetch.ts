/** Un `fetch` falso que responde por método + fragmento de ruta y registra cada llamada. */
export interface FakeCall {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body?: unknown;
}

export interface FakeRoute {
  readonly method: string;
  readonly match: string | RegExp;
  readonly status?: number;
  readonly body?: unknown;
  /** Lanza en vez de responder (timeout, red caída). */
  readonly throws?: Error;
}

export function fakeFetch(routes: FakeRoute[]): { fetch: typeof fetch; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const impl = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? 'GET';
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>),
    );
    const rawBody = init?.body;
    const body =
      typeof rawBody === 'string' && headers['Content-Type'] === 'application/json'
        ? (JSON.parse(rawBody) as unknown)
        : rawBody;
    calls.push({ method, url, headers, ...(body === undefined ? {} : { body }) });

    if (url.includes('/oauth/token')) {
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: 'tok-1', expires_in: 86400 }), { status: 200 }),
      );
    }
    const route = routes.find(
      (r) =>
        r.method === method &&
        (typeof r.match === 'string' ? url.includes(r.match) : r.match.test(url)),
    );
    if (route === undefined) {
      return Promise.resolve(new Response(JSON.stringify({ unexpected: url }), { status: 500 }));
    }
    if (route.throws !== undefined) return Promise.reject(route.throws);
    return Promise.resolve(
      new Response(route.body === undefined ? '' : JSON.stringify(route.body), {
        status: route.status ?? 200,
      }),
    );
  };
  return { fetch: impl, calls };
}

export const BASE_CONFIG = {
  environment: 'pp' as const,
  username: 'user',
  password: 'secret',
  clientId: 'client',
  clientSecret: 'client-secret',
  pcc: '79JP',
};

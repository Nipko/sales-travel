import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { middleware } from './middleware';

const ORIGIN = 'https://panel.planetour.cloud';

function jwtExpiringIn(seconds: number): string {
  const b64url = (value: string) =>
    btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const exp = Math.floor(Date.now() / 1000) + seconds;
  return `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub: 'u', exp }))}.firma`;
}

function request(path: string, session?: string, extra: Record<string, string> = {}): NextRequest {
  const headers = new Headers(extra);
  if (session !== undefined) headers.set('cookie', `st_session=${session}; st_tenant=t-1`);
  return new NextRequest(new URL(path, ORIGIN), { headers });
}

/** El header que el middleware agrega al request que sigue hacia la página (`NextResponse.next`). */
function forwardedPath(res: Response): string | null {
  return res.headers.get('x-middleware-request-x-st-path');
}

function location(res: Response): URL | null {
  const value = res.headers.get('location');
  return value ? new URL(value) : null;
}

/** Los Set-Cookie que borran una cookie (Max-Age=0 o Expires en el pasado). */
function deletedCookies(res: Response): string[] {
  const all = res.headers.get('set-cookie') ?? '';
  return all
    .split(/,(?=\s*st_)/)
    .filter((c) => /max-age=0|expires=thu, 01 jan 1970/i.test(c))
    .map((c) => c.trim().split('=')[0] ?? '');
}

describe('middleware: sin sesión', () => {
  it('manda al login guardando a dónde iba', () => {
    const res = middleware(request('/reservas/123?tab=pagos'));
    const to = location(res);
    expect(to?.pathname).toBe('/login');
    expect(to?.searchParams.get('next')).toBe('/reservas/123?tab=pagos');
    expect(to?.searchParams.has('motivo')).toBe(false);
  });

  it('desde el inicio, sin next', () => {
    expect(location(middleware(request('/')))?.search).toBe('');
  });

  it('el login y las públicas se muestran', () => {
    for (const path of [
      '/login',
      '/login?next=/hoteles',
      '/olvide-password',
      '/verificar?token=x',
      '/legal',
      '/legal/privacidad',
      '/pqr',
      '/pqr/consulta',
    ]) {
      expect(location(middleware(request(path)))).toBeNull();
    }
  });

  it('/login-algo no es el login: sigue protegida', () => {
    expect(location(middleware(request('/login-ayuda')))?.pathname).toBe('/login');
    expect(location(middleware(request('/legales')))?.pathname).toBe('/login');
  });
});

describe('middleware: con sesión', () => {
  const live = jwtExpiringIn(3600);

  it('los textos legales también se leen desde el panel', () => {
    expect(location(middleware(request('/legal/terminos', live)))).toBeNull();
  });

  it('deja pasar al panel', () => {
    expect(location(middleware(request('/reservas', live)))).toBeNull();
  });

  it('desde el login, al destino que traía el link', () => {
    expect(location(middleware(request('/login?next=%2Fcotizaciones%2F9', live)))?.pathname).toBe(
      '/cotizaciones/9',
    );
  });

  it('un next externo cae al inicio', () => {
    const to = location(middleware(request('/login?next=%2F%2Fevil.example', live)));
    expect(to?.origin).toBe(ORIGIN);
    expect(to?.pathname).toBe('/');
  });

  // El phishing de "tu sesión venció, ingresá de nuevo": con los puntos, el texto crudo pasaba por
  // ruta interna y la forma normalizada (`//evil.example`) mandaba a otro sitio.
  it.each(['/.//evil.example', '/%2e//evil.example', '/a/..//evil.example'])(
    'un next que al normalizarse sale del panel cae al inicio: %s',
    (next) => {
      const res = middleware(request(`/login?next=${encodeURIComponent(next)}`, live));
      const to = location(res);
      expect(to?.origin).toBe(ORIGIN);
      expect(to?.pathname).toBe('/');
    },
  );

  it('un token opaco (no JWT) se da por vivo: decide la API', () => {
    expect(location(middleware(request('/reservas', 'opaco')))).toBeNull();
  });

  // La cookie puede seguir viva con la sesión ya cerrada en la API (inactividad, otro dispositivo):
  // el que se entera es el layout, y necesita saber a qué pantalla volver después del login.
  it('le pasa al layout la pantalla pedida, sin el _rsc de Next', () => {
    const res = middleware(request('/reservas/123?tab=pagos&_rsc=abc', live));
    expect(location(res)).toBeNull();
    expect(forwardedPath(res)).toBe('/reservas/123?tab=pagos');
  });

  it('pisa el header si lo manda el navegador', () => {
    const res = middleware(request('/hoteles', live, { 'x-st-path': '//evil.example' }));
    expect(forwardedPath(res)).toBe('/hoteles');
  });
});

describe('middleware: token vencido', () => {
  const expired = jwtExpiringIn(-60);

  it('en el panel: al login con motivo, destino y cookies borradas', () => {
    const res = middleware(request('/hoteles?q=1', expired));
    const to = location(res);
    expect(to?.pathname).toBe('/login');
    expect(to?.searchParams.get('motivo')).toBe('expirada');
    expect(to?.searchParams.get('next')).toBe('/hoteles?q=1');
    expect(deletedCookies(res).sort()).toEqual(['st_session', 'st_tenant']);
  });

  it('en el login: se muestra (antes devolvía al panel vacío) y limpia las cookies', () => {
    const res = middleware(request('/login', expired));
    expect(location(res)).toBeNull();
    expect(deletedCookies(res).sort()).toEqual(['st_session', 'st_tenant']);
  });
});

describe('middleware: st_tenant sigue al tid de la sesión', () => {
  const TID = '3f2b8c1e-5d4a-4c3b-9a8e-7f6d5c4b3a21';

  function jwtWith(claims: Record<string, unknown>): string {
    const b64url = (value: string) =>
      btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const exp = Math.floor(Date.now() / 1000) + 3600;
    return `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify({ sub: 'u', exp, ...claims }))}.firma`;
  }

  function withCookies(path: string, cookie: string): NextRequest {
    return new NextRequest(new URL(path, ORIGIN), { headers: new Headers({ cookie }) });
  }

  /** El valor de `st_tenant` que escribe la respuesta, o `null` si no la toca. */
  function tenantSet(res: Response): string | null {
    const all = res.headers.get('set-cookie') ?? '';
    return /(?:^|,\s*)st_tenant=([^;]*)/.exec(all)?.[1] ?? null;
  }

  it('si la cookie apunta a otra agencia, la corrige al tid, sin redirigir', () => {
    const res = middleware(request('/reservas', jwtWith({ tid: TID })));
    expect(location(res)).toBeNull();
    expect(tenantSet(res)).toBe(TID);
    expect(res.headers.get('set-cookie')).toMatch(/HttpOnly/i);
  });

  it('sin cookie de tenant, la escribe', () => {
    const res = middleware(withCookies('/', `st_session=${jwtWith({ tid: TID })}`));
    expect(tenantSet(res)).toBe(TID);
  });

  it('el render de ESTE pedido ya ve la cookie corregida', () => {
    const res = middleware(request('/reservas', jwtWith({ tid: TID })));
    // Next pasa al render los cambios de cabeceras del pedido con este prefijo.
    const forwarded = res.headers.get('x-middleware-request-cookie') ?? '';
    expect(forwarded).toContain(`st_tenant=${TID}`);
  });

  it('si ya coincide, no toca nada', () => {
    const res = middleware(
      withCookies('/', `st_session=${jwtWith({ tid: TID })}; st_tenant=${TID}`),
    );
    expect(tenantSet(res)).toBeNull();
  });

  it('un token sin tid (usuario sin agencias) o con un tid que no es uuid no escribe nada', () => {
    expect(tenantSet(middleware(request('/', jwtWith({}))))).toBeNull();
    expect(tenantSet(middleware(request('/', jwtWith({ tid: '../x' }))))).toBeNull();
  });
});

describe('middleware: acciones del panel desde otro origen (QA-H-03)', () => {
  function action(method: string, headers: Record<string, string>): NextRequest {
    return new NextRequest(new URL('/api/admin/tenants', ORIGIN), {
      method,
      headers: { cookie: `st_session=${jwtExpiringIn(600)}`, ...headers },
    });
  }

  it('un POST de un subdominio hermano se corta con 403 CROSS_ORIGIN', async () => {
    const res = middleware(
      action('POST', { 'sec-fetch-site': 'same-site', origin: 'https://otro.planetour.cloud' }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ reason: 'CROSS_ORIGIN' });
  });

  it('sin Sec-Fetch-Site, un Origin de otro host también se corta', () => {
    const res = middleware(
      action('DELETE', { origin: 'https://evil.example', host: 'panel.planetour.cloud' }),
    );
    expect(res.status).toBe(403);
  });

  it('el mismo POST desde el panel sigue de largo', () => {
    const res = middleware(action('POST', { 'sec-fetch-site': 'same-origin' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('x-middleware-next')).toBe('1');
  });

  it('un GET de otro origen no se corta: leer no cambia nada', () => {
    const res = middleware(action('GET', { 'sec-fetch-site': 'cross-site' }));
    expect(res.headers.get('x-middleware-next')).toBe('1');
  });

  it('las rutas /api no pasan por el login del panel', () => {
    const res = middleware(new NextRequest(new URL('/api/admin/tenants', ORIGIN)));
    expect(location(res)).toBeNull();
  });
});

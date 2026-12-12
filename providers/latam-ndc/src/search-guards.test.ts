import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FlightSearchCriteria } from '@sales-travel/domain';
import { LatamTokenService } from './auth/token.service';
import { LATAM_INFANT_WITH_SEAT_MESSAGE } from './airshopping/request.builder';
import { LatamApiError, LatamBusinessError, LatamUnsupportedSearchError } from './errors';
import { LatamNdcFlightSearchAdapter } from './latam-flight-search.adapter';

const cfg = {
  apiUrl: 'https://sandbox.api.latam.com',
  apiKey: 'k',
  apiSecret: 's',
  agencyId: 'A',
  agencyIata: '12345678',
  agencyName: 'Agencia',
  country: 'CO',
};

function criteria(paxCount: FlightSearchCriteria['paxCount']): FlightSearchCriteria {
  return {
    origin: 'BOG',
    destination: 'LIM',
    departureDate: '2027-02-10',
    paxCount,
    currency: 'COP',
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('infantes con asiento propio', () => {
  it('no sale a LATAM: corta antes del cable con un motivo para el vendedor', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const adapter = new LatamNdcFlightSearchAdapter(cfg);

    const err = await adapter
      .search(criteria({ adults: 1, children: 0, infants: 1, infantsWithSeat: 1 }), {
        tenantId: '11111111-1111-4111-8111-111111111111',
      })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(LatamUnsupportedSearchError);
    expect((err as Error).message).toBe(LATAM_INFANT_WITH_SEAT_MESSAGE);
    expect((err as LatamUnsupportedSearchError).failure.circuit).toBe('IGNORE');
    expect((err as LatamUnsupportedSearchError).sentToProvider).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('un infante en brazos sigue saliendo como INF', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const bodies: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (new URL(url).pathname === '/oauth/cc/token') {
          return Promise.resolve(
            new Response('{"access_token":"t","expires_in":3600}', { status: 200 }),
          );
        }
        bodies.push(typeof init?.body === 'string' ? init.body : '');
        return Promise.resolve(new Response('<html>no</html>', { status: 500 }));
      }),
    );
    const adapter = new LatamNdcFlightSearchAdapter(cfg);
    await adapter
      .search(criteria({ adults: 1, children: 0, infants: 1, infantsWithSeat: 0 }), {
        tenantId: '11111111-1111-4111-8111-111111111111',
      })
      .catch(() => undefined);

    expect(bodies.some((b) => b.includes('<PTC>INF</PTC>'))).toBe(true);
  });
});

describe('clasificación para el circuit breaker', () => {
  it('401 y 403 suspenden la cuenta, no el proveedor', () => {
    expect(new LatamApiError(401, 'x', '/p').failure).toEqual({
      circuit: 'OPEN_ACCOUNT',
      kind: 'CREDENTIALS_INVALID',
    });
    expect(new LatamApiError(403, 'x', '/p').failure?.circuit).toBe('OPEN_ACCOUNT');
  });

  it('red, 5xx y negocio no son de la cuenta', () => {
    expect(new LatamApiError(0, 'timeout', '/p').failure).toBeUndefined();
    expect(new LatamApiError(502, 'x', '/p').failure).toBeUndefined();
    expect(new LatamBusinessError([{ code: '1', desc: 'd' }], '/p').failure.circuit).toBe('IGNORE');
  });

  it('el token rechazado con 400 (invalid_client) es de la cuenta', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('{"error":"invalid_client"}', { status: 400 }))),
    );
    const err = await new LatamTokenService(cfg).getToken().catch((e: unknown) => e);
    expect((err as LatamApiError).failure?.circuit).toBe('OPEN_ACCOUNT');
    expect((err as LatamApiError).sentToProvider).toBe(false);
  });

  it('un 429 o un 503 del token no culpan a la cuenta', async () => {
    for (const status of [429, 503]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.resolve(new Response('', { status }))),
      );
      const err = await new LatamTokenService(cfg).getToken().catch((e: unknown) => e);
      expect((err as LatamApiError).failure).toBeUndefined();
    }
  });
});

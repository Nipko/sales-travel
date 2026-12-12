import { describe, expect, it } from 'vitest';
import { TravelportTokenService } from '../auth/token.service';
import { parseTravelportConfig } from '../config';
import { BASE_CONFIG, fakeFetch } from '../__fixtures__/fake-fetch';
import { TravelportApiError, TravelportBusinessError } from '../errors';
import { TravelportHttpClient } from './travelport-http.client';

const PATH = 'air/catalog/search/catalogproductofferings';

function client(status: number, body: unknown = {}) {
  const cfg = parseTravelportConfig(BASE_CONFIG as Parameters<typeof parseTravelportConfig>[0]);
  const fake = fakeFetch([{ method: 'POST', match: PATH, status, body }]);
  return new TravelportHttpClient(
    cfg,
    new TravelportTokenService(cfg, fake.fetch),
    undefined,
    fake.fetch,
  );
}

async function failureOf(status: number, body: unknown = {}): Promise<TravelportApiError> {
  const err = await client(status, body)
    .send({ method: 'POST', path: PATH, body: {} })
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(TravelportApiError);
  return err as TravelportApiError;
}

describe('clasificación para el circuit breaker', () => {
  it('401 y 403 suspenden sólo la cuenta (credencial BYOC rechazada)', async () => {
    for (const status of [401, 403]) {
      expect((await failureOf(status)).failure).toEqual({
        circuit: 'OPEN_ACCOUNT',
        kind: 'CREDENTIALS_INVALID',
      });
    }
  });

  it('5xx y 4xx sin detalle siguen contando como caída', async () => {
    expect((await failureOf(503)).failure).toBeUndefined();
    expect((await failureOf(404)).failure).toBeUndefined();
  });

  it('un error de negocio no toca el circuito', async () => {
    const err = await failureOf(400, {
      Result: { Error: [{ StatusCode: 400, SourceCode: '9001', Message: 'sin vuelos' }] },
    });
    expect(err).toBeInstanceOf(TravelportBusinessError);
    expect(err.failure?.circuit).toBe('IGNORE');
  });

  it('el token rechazado (400 invalid_grant) es de la cuenta; 429 del token no', () => {
    expect(new TravelportApiError(400, '/oauth/token', 'token rejected').failure?.circuit).toBe(
      'OPEN_ACCOUNT',
    );
    expect(new TravelportApiError(429, '/oauth/token', 'token rejected').failure).toBeUndefined();
    expect(new TravelportApiError(0, '/oauth/token', 'timeout').failure).toBeUndefined();
  });
});

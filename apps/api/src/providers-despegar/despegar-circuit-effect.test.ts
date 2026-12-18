import { DespegarApiError } from '@sales-travel/despegar-hotels';
import { describe, expect, it } from 'vitest';
import { BreakerRejectionError, CircuitBreakerService } from '../search/circuit-breaker.service.js';
import { despegarCircuitEffect } from './despegar-hotels.factory.js';

/*
 * El circuito de despegar-hotels es uno para toda la red y apaga también la búsqueda. 2026-12-18:
 * cinco reintentos de UNA cancelación con `408 CANCEL_FAILED` («Timeout while accessing jean»,
 * un servicio interno del sandbox) lo abrieron, y la búsqueda de Despegar quedó fuera.
 */

const cancelFailed = () =>
  new DespegarApiError(
    408,
    '{"code":"CANCEL_FAILED","message":"Cancel allowance failed: Timeout while accessing jean"}',
    '/reservations/10972003952/cancels/allowance',
  );

describe('despegarCircuitEffect', () => {
  it('un 4xx con código de Despegar es su respuesta, no una caída', () => {
    expect(despegarCircuitEffect(cancelFailed())).toBe('IGNORE');
    expect(
      despegarCircuitEffect(new DespegarApiError(410, '{"code":"PRODUCT_GONE"}', '/prebook')),
    ).toBe('IGNORE');
    expect(despegarCircuitEffect(new DespegarApiError(400, '{}', '/book'))).toBe('IGNORE');
  });

  it('un 408 o 429 sin código, los 5xx y lo que no es de Despegar cuentan como siempre', () => {
    expect(despegarCircuitEffect(new DespegarApiError(408, '', '/availability'))).toBeUndefined();
    expect(despegarCircuitEffect(new DespegarApiError(429, '{}', '/availability'))).toBeUndefined();
    expect(despegarCircuitEffect(new DespegarApiError(503, '{}', '/availability'))).toBeUndefined();
    expect(despegarCircuitEffect(new Error('socket hang up'))).toBeUndefined();
  });
});

describe('el breaker con el efecto de Despegar', () => {
  const falla = (err: unknown) => () => Promise.reject(err);
  const circuit = { effectOf: despegarCircuitEffect };

  it('cinco CANCEL_FAILED en post-venta no apagan la búsqueda', async () => {
    const breaker = new CircuitBreakerService();
    for (let i = 0; i < 6; i += 1) {
      await expect(
        breaker.execute('despegar-hotels', falla(cancelFailed()), {
          ...circuit,
          scope: 'post-sale',
        }),
      ).rejects.toBeInstanceOf(DespegarApiError);
    }
    await expect(
      breaker.execute('despegar-hotels', () => Promise.resolve('hoteles'), circuit),
    ).resolves.toBe('hoteles');
  });

  it('cinco 503 sí lo abren', async () => {
    const breaker = new CircuitBreakerService();
    for (let i = 0; i < 5; i += 1) {
      await expect(
        breaker.execute('despegar-hotels', falla(new DespegarApiError(503, '{}', '/x')), circuit),
      ).rejects.toBeInstanceOf(DespegarApiError);
    }
    await expect(
      breaker.execute('despegar-hotels', () => Promise.resolve('hoteles'), circuit),
    ).rejects.toBeInstanceOf(BreakerRejectionError);
  });
});

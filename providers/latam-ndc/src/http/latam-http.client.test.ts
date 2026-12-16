import { describe, expect, it } from 'vitest';
import {
  LATAM_DEFAULT_TIMEOUT_MS,
  LATAM_ORDER_CREATE_TIMEOUT_MS,
  timeoutFor,
} from './latam-http.client';

describe('timeoutFor', () => {
  it('OrderCreate espera más: la orden familiar ida y vuelta tardó 34 s en el sandbox', () => {
    expect(timeoutFor('/ndc/v192/order/create')).toBe(LATAM_ORDER_CREATE_TIMEOUT_MS);
    expect(LATAM_ORDER_CREATE_TIMEOUT_MS).toBeGreaterThan(34_000);
    // Por debajo de los 100 s con que Cloudflare corta la petición del panel.
    expect(LATAM_ORDER_CREATE_TIMEOUT_MS).toBeLessThan(100_000);
  });

  it('el pago espera lo mismo que la creación: también es una escritura que no se puede cortar', () => {
    expect(timeoutFor('/ndc/v192/order/change/payment')).toBe(LATAM_ORDER_CREATE_TIMEOUT_MS);
  });

  it('el resto conserva los 30 s, incluida la cancelación y el enlace de pago', () => {
    for (const path of [
      '/ndc/v192/airshopping',
      '/ndc/v192/offerPrice',
      '/ndc/v192/order/retrieve',
      '/ndc/v192/order/cancel/bnpl',
      '/ndc/v192/order/change/send/payment/link',
      '/ndc/v192/order/change/payment/extra',
      '/ndc/v192/order/create/extra',
    ]) {
      expect(timeoutFor(path)).toBe(LATAM_DEFAULT_TIMEOUT_MS);
    }
  });
});

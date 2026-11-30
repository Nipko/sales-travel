import { expect, test } from '@playwright/test';
import { como, nodo } from './support/cliente';

/**
 * Tanda 44: decisiones del founder del 2026-11-30 (docs/qa/01 §6), por HTTP.
 *
 * - QA-M-05: una agencia que no es consolidadora no puede cargar credenciales de Despegar (403
 *   PROVIDER_ACCOUNT_CONSOLIDATOR_ONLY); hereda la del consolidador.
 * - QA-H-30: una reserva de Despegar que no es de una orden de la agencia ni la hizo ella por el
 *   Book directo responde 404 en todas sus rutas, sin llegar a Despegar.
 *
 * QA-M-09 vive en carteras.api.ts (CAR-03); QA-H-46 y QA-M-08 en las pruebas del API.
 */

test('QA-M-05 una agencia no carga credenciales de Despegar', async () => {
  const adminA = await como('adminA');
  const r = await adminA.post('/provider-accounts', {
    tenantId: await nodo('e2e-agencia-a'),
    providerCode: 'despegar-hotels',
    credentials: { apiKey: 'clave-de-prueba' },
    config: { environment: 'sandbox' },
  });
  expect(r.status, r.text.slice(0, 200)).toBe(403);
  expect(r.text).toContain('consolidadora');
});

test('QA-H-30 reserva de Despegar ajena → 404 en lectura, cancelación y pedidos especiales', async () => {
  const adminA = await como('adminA');
  const ajena = '777000111';
  const malas: string[] = [];
  for (const [metodo, ruta, body] of [
    ['GET', `/hotels/reservations/${ajena}`, undefined],
    ['GET', `/hotels/reservations/${ajena}/cancel-quote`, undefined],
    ['GET', `/hotels/reservations/${ajena}/special-requests`, undefined],
    ['POST', `/hotels/reservations/${ajena}/cancel`, { reason: 'WRONG_PURCHASE_DATA' }],
    ['POST', `/hotels/reservations/${ajena}/special-requests`, { code: 'LATE_CHECKIN' }],
  ] as const) {
    const res = await adminA.pedir(metodo, ruta, body === undefined ? {} : { body });
    if (res.status !== 404)
      malas.push(`${metodo} ${ruta} → ${res.status} ${res.text.slice(0, 100)}`);
  }
  expect(malas, malas.join('\n')).toEqual([]);
});

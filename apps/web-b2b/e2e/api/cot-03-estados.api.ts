import { expect, test } from '@playwright/test';
import { como } from './support/cliente';

/**
 * COT-03 (docs/qa/01 §5 COT), con el flujo que fijó el founder el 2026-11-30 (QA-M-04, 0104):
 * borrador → enviada → aceptada | rechazada; enviada → vencida; vencida, rechazada o cancelada se
 * reabren como borrador; `booked` (reservada) lo pone sólo la reserva confirmada. Una transición
 * que no está → 409 QUOTATION_STATUS_TRANSITION con las salidas válidas.
 *
 * Con el proveedor de vuelos FALSO del stack E2E.
 */
test.skip(process.env['E2E_REAL'] === '1', 'el proveedor falso sólo vive en el stack E2E');

const enDias = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

async function nueva(): Promise<string> {
  const api = await como('vendedorA');
  const searchCriteria = {
    origin: 'BOG',
    destination: 'MDE',
    departureDate: enDias(110),
    paxCount: { adults: 1, children: 0, infants: 0 },
    currency: 'COP',
  };
  const b = await api.post<{ offers?: { provider: { name: string } }[] }>(
    '/search/flights',
    searchCriteria,
  );
  const offer = b.body.offers?.find((o) => o.provider.name === 'fake-flights');
  expect(offer, b.text.slice(0, 200)).toBeDefined();
  const r = await api.post<{ quotation: { id: string } }>('/quotations', {
    searchCriteria,
    selectedOffer: offer,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  expect(r.status, r.text.slice(0, 200)).toBeLessThan(300);
  return r.body.quotation.id;
}

async function pasar(id: string, status: string) {
  const api = await como('vendedorA');
  return api.pedir<{ quotation?: { status: string } }>('PATCH', `/quotations/${id}/status`, {
    body: { status },
  });
}

test('COT-03 el flujo con reapertura y las transiciones que ya no valen', async () => {
  const id = await nueva();
  const malas: string[] = [];
  const debe = async (status: string, esperado: number) => {
    const r = await pasar(id, status);
    if (r.status !== esperado) malas.push(`→ ${status}: ${r.status} ${r.text.slice(0, 120)}`);
    return r;
  };

  await debe('accepted', 409); // borrador no se acepta sin enviarse
  await debe('sent', 200);
  await debe('rejected', 200);
  const r = await debe('sent', 409); // rechazada sólo se reabre como borrador
  if (!r.text.includes('QUOTATION_STATUS_TRANSITION')) malas.push(`409 sin razón: ${r.text}`);
  await debe('draft', 200);
  await debe('sent', 200);
  await debe('expired', 200);
  await debe('accepted', 409); // vencida no se acepta
  await debe('draft', 200);
  await debe('cancelled', 200);
  await debe('sent', 409); // cancelada no vuelve a enviada
  await debe('booked', 400); // reservada no se pide: la pone la reserva
  expect(malas, malas.join('\n')).toEqual([]);
});

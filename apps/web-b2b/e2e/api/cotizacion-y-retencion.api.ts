import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { hayBuzon, ultimoCorreo } from '../support/correo';
import { como, nodo, sql, type Api } from './support/cliente';

/**
 * Tanda 30 (docs/qa/01 §5 COT, CAR y CHK), por HTTP con el proveedor falso:
 *
 * - COT-04: enviar la cotización sin email del cliente → 400; con email → llega a Mailpit con «[PRUEBA]».
 * - CAR-12 (mitad H): sólo quien financia el nodo bloquea las tarifas no reembolsables; el motivo pide 3
 *   caracteres; queda heredado y se vuelve a permitir.
 * - CAR-08 / CHK-17 (mitad H): POST /portfolios/hold-booking sobre una reserva del falso sólo acepta su
 *   total (otro monto → 400) y, como es de la cuenta de pruebas, no retiene nada (409, lote 10): la
 *   vía de la reserva confirmada no debita lo que la saga eximió. El falso nunca retiene al reservar
 *   (sólo Sabre liquida contra la cartera), así que «sin saldo», «cartera suspendida» y «moneda sin
 *   cartera» quedan para Sabre CERT y para los tests de `apps/api/src/portfolios`.
 */

test.skip(process.env['E2E_REAL'] === '1', 'el proveedor falso sólo vive en el stack E2E');
test.describe.configure({ mode: 'serial' });

interface ErrorApi {
  message: string;
  reason?: string;
}
interface Oferta {
  provider: { name: string; offerRef: string };
}

let vendedor: Api;
const searchCriteria = {
  origin: 'BOG',
  destination: 'MDE',
  departureDate: new Date(Date.now() + 55 * 86_400_000).toISOString().slice(0, 10),
  paxCount: { adults: 1, children: 0, infants: 0 },
  currency: 'COP',
};

async function ofertaFija(): Promise<Oferta> {
  const r = await vendedor.post<{ offers: Oferta[] }>('/search/flights', searchCriteria);
  expect(r.status, r.text).toBeLessThan(300);
  const o = r.body.offers.find(
    (x) => x.provider.name === 'fake-flights' && x.provider.offerRef.startsWith('FAKE-FIJO'),
  );
  expect(o, 'el falso da su tarifa fija').toBeDefined();
  return o!;
}

test.beforeAll(async () => {
  vendedor = await como('vendedorA');
});

test('COT-04 enviar la cotización por correo', async () => {
  test.skip(!(await hayBuzon()), 'este stack no tiene Mailpit (INF-3)');
  const offer = await ofertaFija();
  const creada = await vendedor.post<{ quotation: { id: string; quoteNumber: number } }>(
    '/quotations',
    {
      searchCriteria,
      selectedOffer: offer,
      customerName: 'Cliente QA30',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    },
  );
  expect(creada.status, creada.text).toBeLessThan(300);
  const { id, quoteNumber } = creada.body.quotation;

  const sinEmail = await vendedor.post<ErrorApi>(`/quotations/${id}/send-email`, {});
  expect(sinEmail.status).toBe(400);
  expect(sinEmail.body.message).toBe('La cotización no tiene email de cliente. Guárdalo primero.');

  const email = `qa30-${Date.now().toString(36)}@e2e.test`;
  const guardar = await vendedor.patch(`/quotations/${id}/customer`, { customerEmail: email });
  expect(guardar.status, guardar.text).toBeLessThan(300);
  const desde = new Date(Date.now() - 1_000);
  const envio = await vendedor.post<{ sent: boolean; to: string }>(
    `/quotations/${id}/send-email`,
    {},
  );
  expect(envio.status, envio.text).toBeLessThan(300);
  expect(envio.body).toMatchObject({ sent: true, to: email });
  const correo = await ultimoCorreo(email, { desde, esperaMs: 15_000 });
  expect(correo?.asunto).toMatch(
    new RegExp(`^\\[PRUEBA\\] Tu cotización de vuelo #${quoteNumber} · BOG → MDE$`),
  );
  expect(correo?.texto).toContain('Cotización de prueba');
});

test('CAR-12 bloquear las no reembolsables: sólo el financiador, con motivo, y vuelta a permitir', async () => {
  const cons = await como('consolidador');
  const nodoA = await nodo('e2e-agencia-a');
  const ruta = `/tenants/${nodoA}/booking-permissions`;
  try {
    const corto = await cons.put<ErrorApi>(ruta, { nonRefundableRates: 'blocked', reason: 'no' });
    expect(corto.status).toBe(400);

    const propia = await como('agencyAdminA');
    const noFinancia = await propia.put<ErrorApi>(ruta, {
      nonRefundableRates: 'blocked',
      reason: 'QA30 me bloqueo solo',
    });
    expect(noFinancia.status, 'un nodo no fija sus propios permisos').toBe(403);
    expect(noFinancia.body.reason).toBe('BOOKING_PERMISSIONS_FINANCIER_REQUIRED');

    const bloquear = await cons.put(ruta, {
      nonRefundableRates: 'blocked',
      reason: 'QA30 deuda vencida',
    });
    expect(bloquear.status, bloquear.text).toBeLessThan(300);
    const leido = await cons.get(ruta);
    expect(leido.text).toContain('blocked');

    const sub = await nodo('e2e-subagencia');
    const heredado = await (await como('adminA')).get(`/tenants/${sub}/booking-permissions`);
    expect(heredado.status, heredado.text).toBe(200);
    expect(heredado.text, 'la sub-agencia lo hereda').toContain('blocked');
  } finally {
    const permitir = await cons.put(ruta, {
      nonRefundableRates: 'allowed',
      reason: 'QA30 vuelve a permitir',
    });
    expect(permitir.status, permitir.text).toBeLessThan(300);
  }
});

test('CAR-08 / CHK-17 la retención sólo toma el total de la reserva y no retiene una reserva de pruebas', async () => {
  const offer = await ofertaFija();
  const orden = await vendedor.pedir<{ order: { id: string } }>('POST', '/orders', {
    headers: { 'idempotency-key': randomUUID() },
    body: {
      offer,
      searchCriteria,
      passengers: [
        {
          paxId: 'ADT_1',
          paxType: 'ADT',
          givenName: 'Retencion',
          surname: 'Cartera',
          birthdate: '1990-05-15',
          gender: 'F',
          citizenshipCountryCode: 'CO',
          identityDoc: { type: 'CC', number: '1020304050', issuingCountryCode: 'CO' },
        },
      ],
      contactInfo: { email: 'retencion@e2e.test', phone: '3001234567' },
    },
  });
  expect(orden.status, orden.text).toBeLessThan(300);
  const orderId = orden.body.order.id;
  const retener = (extra: Record<string, unknown>) =>
    vendedor.post<ErrorApi>('/portfolios/hold-booking', { orderId, ...extra });

  const otroTotal = await retener({ currency: 'COP', amountMinor: 1_000 });
  expect(otroTotal.status, 'sólo se retiene el total de la reserva').toBe(400);
  expect(otroTotal.body.message).toBe(
    'El total de la reserva cambió. Actualiza la reserva antes de retener saldo.',
  );

  // Lote 10: una reserva de la cuenta de pruebas no retiene saldo de cartera por ninguna vía.
  const prueba = await retener({});
  expect(prueba.status, prueba.text).toBe(409);
  expect(prueba.body.message).toContain('cuenta de pruebas del proveedor');
  const [asientos] = await sql<{ n: string }>(
    'SELECT count(*)::text AS n FROM portfolio_transactions WHERE lower(reference_id) = lower($1)',
    [orderId],
  );
  expect(asientos?.n, 'no se retuvo nada').toBe('0');
});

import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { como, nodo, type Api } from './support/cliente';

/**
 * TVP (docs/qa/01 §5.11 bis): Travelport preproducción en el ambiente de pruebas de la Mac.
 *
 * Las credenciales NO viven en el repo ni en `.env.e2e`: llegan como variables de entorno desde
 * Infisical (`development`, carpeta `/sandbox`), con `infisical run --path /sandbox -- ./pruebas.sh e2e`.
 * Sin ellas la tanda se salta.
 *
 * - TVP-01: el consolidador carga la cuenta BYOC (heredable) y el superadmin enciende Travelport para
 *   su rama (`opt-in`: apagado por defecto). Repetible: el alta es un upsert por etiqueta.
 * - TVP-02: la agencia A hereda la cuenta y la búsqueda BOG → MIA trae tarifas de Travelport en el
 *   entorno de pruebas del proveedor.
 * - TVP-03: la revalidación (AirPrice) de la tarifa elegida responde con precio.
 * - TVP-04: reserva sin cobro de un adulto con pasaporte: queda confirmada con PNR y se cancela al
 *   final, aunque falle un paso intermedio (`afterAll`), para no dejar reservas vivas en el sandbox.
 */

const ENV = process.env;
const faltan = [
  'TRAVELPORT_USERNAME',
  'TRAVELPORT_PASSWORD',
  'TRAVELPORT_CLIENT_ID',
  'TRAVELPORT_CLIENT_SECRET',
].filter((k) => !ENV[k]);
test.skip(ENV['E2E_REAL'] !== '1', 'Travelport sólo en el ambiente de pruebas de la Mac');
test.skip(faltan.length > 0, `faltan ${faltan.join(', ')} (infisical run --path /sandbox)`);
test.describe.configure({ mode: 'serial' });

interface Oferta {
  provider: { name: string; offerRef: string; environment?: string };
  total: { amount: number | string; currency: string };
}
interface Busqueda {
  offers: Oferta[];
  providers: { code: string; status: string; reason?: string }[];
}

const opcional = (k: string) => (ENV[k] ? ENV[k] : undefined);

function config(): Record<string, unknown> {
  const pcc = opcional('TRAVELPORT_PCC');
  const accessGroup = opcional('TRAVELPORT_ACCESS_GROUP');
  return {
    environment: opcional('TRAVELPORT_ENVIRONMENT') ?? 'pp',
    gds: opcional('TRAVELPORT_GDS') ?? '1G',
    contentSources: 'GDS',
    ticketingFormOfPayment: 'CASH',
    ...(pcc ? { pcc } : {}),
    ...(accessGroup ? { accessGroup } : {}),
  };
}

const searchCriteria = {
  origin: 'BOG',
  destination: 'MIA',
  departureDate: new Date(Date.now() + 45 * 86_400_000).toISOString().slice(0, 10),
  paxCount: { adults: 1, children: 0, infants: 0 },
  /** La de venta de la agencia A: la orden exige la misma que la oferta. */
  currency: 'COP',
};
const buscar = (api: Api) => api.post<Busqueda>('/search/flights', searchCriteria);

let ofertas: Oferta[] = [];
let orden: { id: string; pnr?: string; status?: string } | undefined;
let cancelada = false;

test.afterAll(async () => {
  if (!orden || cancelada) return;
  await (await como('vendedorA')).post(`/orders/${orden.id}/cancel`, {});
});

test('TVP-01 el consolidador carga Travelport desde Infisical y el superadmin lo enciende', async () => {
  const cons = await como('consolidador');
  const consolidador = await nodo('e2e-consolidador');
  const body = {
    tenantId: consolidador,
    providerCode: 'travelport',
    label: 'default',
    credentials: {
      username: ENV['TRAVELPORT_USERNAME'],
      password: ENV['TRAVELPORT_PASSWORD'],
      clientId: ENV['TRAVELPORT_CLIENT_ID'],
      clientSecret: ENV['TRAVELPORT_CLIENT_SECRET'],
    },
    config: config(),
    isInheritable: true,
    status: 'active',
  };
  let r = await cons.post<{ id: string }>('/provider-accounts', body);
  if (r.status === 403 && r.text.includes('MFA')) {
    await cons.stepUp();
    r = await cons.post<{ id: string }>('/provider-accounts', body);
  }
  // Nunca el cuerpo pedido en el mensaje: lleva los secretos.
  expect(r.status, r.text.slice(0, 300)).toBeLessThan(300);

  const sa = await como('superadmin');
  const on = await sa.put(`/admin/providers/travelport/tenants/${consolidador}`, {
    enabled: true,
    reason: 'QA Travelport preproducción en la Mac',
  });
  expect(on.status, on.text.slice(0, 300)).toBeLessThan(300);

  // La emisión en efectivo (BSP) también es opt-in en el gobierno de pagos: sin esta regla, emitir
  // responde 403 antes de llegar a Travelport.
  // Dos niveles: el proveedor en el gobierno (`method: ''`) y la forma de pago.
  for (const method of ['', 'cash']) {
    const regla = () =>
      sa.put('/admin/governance/rules', {
        tenantId: consolidador,
        provider: 'travelport',
        method,
        enabled: true,
        reason: 'QA Travelport preproducción en la Mac',
      });
    let r = await regla();
    if (r.status === 403 && r.text.includes('MFA_RECENT_REQUIRED')) {
      await sa.stepUp();
      r = await regla();
    }
    expect(r.status, r.text.slice(0, 300)).toBeLessThan(300);
  }

  const resuelta = await cons.get<{ providerCode?: string }>(
    `/provider-accounts/resolve?tenantId=${await nodo('e2e-agencia-a')}&providerCode=travelport`,
  );
  expect(resuelta.status, resuelta.text.slice(0, 300)).toBe(200);
});

test('TVP-02 la agencia A hereda la cuenta y BOG → MIA trae tarifas de Travelport de prueba', async () => {
  test.setTimeout(120_000);
  const r = await buscar(await como('vendedorA'));
  expect(r.status, r.text.slice(0, 300)).toBe(201);
  const tp = r.body.providers.find((p) => p.code === 'travelport');
  expect(tp, JSON.stringify(r.body.providers)).toBeDefined();
  expect(tp?.status, tp?.reason ?? '').toBe('ok');
  ofertas = r.body.offers.filter((o) => o.provider.name === 'travelport');
  expect(ofertas.length, 'tarifas de Travelport').toBeGreaterThan(0);
  expect(new Set(ofertas.map((o) => o.provider.environment))).toEqual(new Set(['test']));
  test.info().annotations.push({ type: 'tarifas', description: String(ofertas.length) });
});

test('TVP-03 la revalidación de la tarifa elegida responde con precio', async () => {
  test.setTimeout(120_000);
  expect(ofertas.length, 'sin tarifas de TVP-02').toBeGreaterThan(0);
  const r = await (
    await como('vendedorA')
  ).post<{ offer: Oferta; priceChanged?: boolean }>('/search/offer-price', {
    offer: ofertas[0],
    searchCriteria,
  });
  expect(r.status, r.text.slice(0, 400)).toBeLessThan(300);
  expect(r.body.offer.provider.name).toBe('travelport');
  test.info().annotations.push({
    type: 'precio',
    description: `${ofertas[0]!.total.amount} → ${r.body.offer.total.amount} ${r.body.offer.total.currency}`,
  });
});

test('TVP-04 reserva sin cobro con PNR y la cancela', async () => {
  test.setTimeout(180_000);
  expect(ofertas.length, 'sin tarifas de TVP-02').toBeGreaterThan(0);
  const vendedor = await como('vendedorA');
  const vence = new Date(Date.now() + 5 * 365 * 86_400_000).toISOString().slice(0, 10);
  const inicio = Date.now();
  const r = await vendedor.pedir<{ order: { id: string; pnr?: string; status?: string } }>(
    'POST',
    '/orders',
    {
      headers: { 'idempotency-key': randomUUID() },
      body: {
        offer: ofertas[0],
        searchCriteria,
        passengers: [
          {
            paxId: 'ADT_1',
            paxType: 'ADT',
            givenName: 'Prueba',
            surname: 'Travelport',
            birthdate: '1988-03-14',
            gender: 'M',
            citizenshipCountryCode: 'CO',
            identityDoc: {
              type: 'P',
              number: 'AB1234567',
              issuingCountryCode: 'CO',
              expiryDate: vence,
            },
          },
        ],
        contactInfo: { email: 'qa-travelport@e2e.test', phone: '3001234567' },
      },
    },
  );
  expect(r.status, r.text.slice(0, 500)).toBeLessThan(300);
  orden = r.body.order;
  expect(orden.pnr, 'PNR de Travelport').toMatch(/^[A-Z0-9]{5,8}$/);
  test.info().annotations.push({
    type: 'reserva',
    description: `PNR ${orden.pnr} en ${Math.round((Date.now() - inicio) / 1000)} s`,
  });

  const c = await vendedor.post(`/orders/${orden.id}/cancel`, {});
  expect(c.status, c.text.slice(0, 400)).toBeLessThan(300);
  cancelada = true;
});

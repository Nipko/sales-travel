import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { como, nodo, sql, type Api } from './support/cliente';

/**
 * Tanda 39 (docs/qa/01 §5 AUT) por HTTP, contra la arrendadora FALSA del stack E2E (INF-4,
 * apps/api/src/providers-fake/fake-cars.ts).
 *
 * - AUT-01: sugerencias sin tildes; tres autos por la búsqueda; en Santa Marta ninguno (lista vacía,
 *   no error).
 * - AUT-04 / AUT-05: el SUV cambia de precio al elegirlo; reservar con el precio de la búsqueda (o
 *   uno tocado) → 409 CAR_PRICE_MISMATCH con el cotizado; con el de la selección, se reserva.
 * - AUT-02: conductor con edad fuera de rango o correo inválido → 400 en su campo.
 * - AUT-03: confirmada al momento → orden confirmada; en espera (`onHold`) o «on request» → pendiente;
 *   la de espera se activa.
 * - AUT-06: consultar y cancelar por apellido y código; otra agencia con el mismo código no la ve; la
 *   orden queda cancelada.
 * - Rechazo de la arrendadora (dice que no quedó hecha, QA-H-70) y respuesta que no llega (pide
 *   revisarla antes de reintentar).
 */
test.skip(process.env['E2E_REAL'] === '1', 'la arrendadora falsa sólo vive en el stack E2E');

interface Money {
  amountMinor: number;
  currency: string;
}
interface Auto {
  sippCode: string;
  companyCode: string;
  rateAmount: Money;
  base: Money;
  tax: Money;
  paymentOption: 'ppd' | 'pod';
  rateType?: string;
}
interface Seleccion extends Auto {
  uniqid: string;
  rateCode?: string;
}
interface Respuesta {
  message?: string;
  reason?: string;
  fields?: { field: string; message: string }[];
  confirmationCode?: string;
  status?: string;
  success?: boolean;
  [k: string]: unknown;
}

const dentroDe = (dias: number) =>
  new Date(Date.now() + dias * 86_400_000).toISOString().slice(0, 10);

const busqueda = (lugar = 'BOG') => ({
  pickUpLocation: lugar,
  dropOffLocation: lugar,
  country: 'CO',
  pickUpDate: dentroDe(40),
  dropOffDate: dentroDe(43),
  pickUpHour: '1000',
  dropOffHour: '1000',
  rateType: 'best',
});

async function buscar(api: Api, lugar = 'BOG'): Promise<Auto[]> {
  const r = await api.post<{ cars: Auto[] }>('/cars/search', busqueda(lugar));
  expect(r.status, r.text.slice(0, 300)).toBeLessThan(300);
  return r.body.cars;
}

async function elegir(api: Api, sippCode: string): Promise<Seleccion> {
  const r = await api.post<Seleccion>('/cars/selection', {
    ...busqueda(),
    companyCode: 'FK',
    sippCode,
  });
  expect(r.status, r.text.slice(0, 300)).toBeLessThan(300);
  return r.body;
}

const major = (m: Money) => m.amountMinor / 100;

function reserva(sel: Seleccion, conductor: Record<string, unknown> = {}) {
  return {
    ...busqueda(),
    uniqid: sel.uniqid,
    paymentType: sel.paymentOption,
    rateType: sel.rateCode ?? 'best',
    companyCode: sel.companyCode,
    sippCode: sel.sippCode,
    firstName: 'Ana',
    lastName: 'Autos',
    age: 30,
    email: 'conductor-qa39@e2e.test',
    realBase: major(sel.base),
    realTax: major(sel.tax),
    total: major(sel.rateAmount),
    currency: sel.rateAmount.currency,
    ...conductor,
  };
}

const reservar = (api: Api, body: unknown) => api.post<Respuesta>('/cars/book', body);

async function estadoDeOrden(codigo: string): Promise<string | undefined> {
  const [o] = await sql<{ status: string }>(
    `SELECT status FROM orders WHERE provider = 'agent-cars' AND provider_order_id = $1`,
    [codigo],
  );
  return o?.status;
}

/**
 * Los autos retienen la cartera B2B antes de llamar al proveedor (CAMP-30), en cascada por la red:
 * el consolidador y la agencia A necesitan cartera en USD con saldo, como la necesitan hoteles y vuelos.
 */
async function prepararCarterasUsd(): Promise<void> {
  const sa = await como('superadmin');
  for (const tenantId of [await nodo('e2e-consolidador'), await nodo('e2e-agencia-a')]) {
    const vista = await sa.get<{
      portfolios: { id: string; currency: string; availableMinor: number }[];
    }>(`/tenants/${tenantId}/portfolios`);
    let usd = vista.body.portfolios.find((c) => c.currency === 'USD');
    if (!usd) {
      const alta = await sa.post<{
        portfolio: { id: string; currency: string; availableMinor: number };
      }>(`/tenants/${tenantId}/portfolios`, {
        currency: 'USD',
        creditLimitMinor: 0,
        reason: 'CAMP-30 autos falsos',
      });
      expect(alta.status, alta.text.slice(0, 300)).toBeLessThan(300);
      usd = alta.body.portfolio;
    }
    if (usd.availableMinor < 5_000_000) {
      const dep = await sa.pedir('POST', `/tenants/${tenantId}/portfolios/${usd.id}/deposits`, {
        body: { amountMinor: 10_000_000, reason: 'Saldo CAMP-30 autos falsos' },
        headers: { 'idempotency-key': randomUUID() },
      });
      expect(dep.status, dep.text.slice(0, 300)).toBeLessThan(300);
    }
  }
}

test.beforeAll(async () => {
  await prepararCarterasUsd();
});

test('AUT-01 sugerencias, tres autos y un lugar sin autos', async () => {
  const api = await como('vendedorA');
  const sug = await api.get<{ items: { iata?: string; value: string }[] }>(
    '/cars/suggestions?q=medellin',
  );
  expect(sug.status, sug.text.slice(0, 300)).toBe(200);
  expect(sug.body.items.map((l) => l.iata)).toEqual(['MDE']);

  const autos = await buscar(api);
  expect(autos.map((a) => a.sippCode)).toEqual(['ECMN', 'CDMR', 'IFAR']);
  expect(autos.find((a) => a.sippCode === 'CDMR')?.paymentOption).toBe('pod');
  expect(await buscar(api, 'SMR')).toEqual([]);
});

test('AUT-04 / AUT-05 el precio que vale es el que cotizó la selección, no el del cuerpo', async () => {
  const api = await como('vendedorA');
  const suvBuscado = (await buscar(api)).find((a) => a.sippCode === 'IFAR')!;
  const sel = await elegir(api, 'IFAR');
  expect(sel.rateAmount.amountMinor, 'subió al elegirlo').toBeGreaterThan(
    suvBuscado.rateAmount.amountMinor,
  );

  const viejo = await reservar(
    api,
    reserva(sel, {
      realBase: major(suvBuscado.base),
      realTax: major(suvBuscado.tax),
      total: major(suvBuscado.rateAmount),
    }),
  );
  expect(`${viejo.status} ${viejo.body.reason}`, viejo.text.slice(0, 300)).toBe(
    '409 CAR_PRICE_MISMATCH',
  );
  const tocado = await reservar(api, reserva(sel, { total: 1 }));
  expect(`${tocado.status} ${tocado.body.reason}`).toBe('409 CAR_PRICE_MISMATCH');

  const bien = await reservar(api, reserva(sel));
  expect(bien.status, bien.text.slice(0, 300)).toBe(201);
  expect(bien.body.status).toBe('confirmed');
  expect(await estadoDeOrden(bien.body.confirmationCode!)).toBe('confirmed');
});

test('AUT-02 conductor: edad y correo se validan en el borde', async () => {
  const api = await como('vendedorA');
  const sel = await elegir(api, 'ECMN');
  for (const [caso, conductor, campo] of [
    ['edad 0', { age: 0 }, 'age'],
    ['edad 120', { age: 120 }, 'age'],
    ['correo sin dominio', { email: 'conductor@' }, 'email'],
    ['sin apellido', { lastName: '' }, 'lastName'],
  ] as const) {
    const r = await reservar(api, reserva(sel, conductor));
    expect(r.status, caso).toBe(400);
    expect(
      r.body.fields?.map((f) => f.field),
      caso,
    ).toContain(campo);
  }
});

test('AUT-03 al momento, en espera (se activa) y «on request»', async () => {
  const api = await como('vendedorA');
  const ahora = await reservar(api, reserva(await elegir(api, 'ECMN')));
  expect(ahora.body.status).toBe('confirmed');

  const espera = await reservar(api, reserva(await elegir(api, 'ECMN'), { onHold: true }));
  expect(espera.status, espera.text.slice(0, 300)).toBe(201);
  expect(espera.body.status).toBe('on_hold');
  expect(await estadoDeOrden(espera.body.confirmationCode!)).toBe('pending');
  const activar = await api.post<Respuesta>('/cars/reservations/release', {
    lastName: 'Autos',
    referenceCode: espera.body.confirmationCode,
  });
  expect(activar.status, activar.text.slice(0, 300)).toBeLessThan(300);
  expect(activar.body.status).toBe('Confirmed');

  const pedida = await reservar(api, reserva(await elegir(api, 'ECMN'), { lastName: 'Espera' }));
  expect(pedida.body.status).toBe('on_request');
  expect(await estadoDeOrden(pedida.body.confirmationCode!)).toBe('pending');
});

test('AUT-06 consultar y cancelar por apellido y código, sólo la propia agencia', async () => {
  const api = await como('vendedorA');
  const hecha = await reservar(api, reserva(await elegir(api, 'ECMN')));
  const codigo = hecha.body.confirmationCode!;

  const leida = await api.post<Respuesta>('/cars/reservation', {
    lastName: 'autos',
    confirmationCode: codigo,
  });
  expect(leida.status, leida.text.slice(0, 300)).toBeLessThan(300);
  expect(leida.body.confirmationCode).toBe(codigo);

  const ajena = await (
    await como('vendedorB')
  ).post<Respuesta>('/cars/reservation', { lastName: 'Autos', confirmationCode: codigo });
  expect(ajena.status, 'otra agencia no la ve').toBe(404);
  expect(ajena.body.message).toBe(
    'No encontramos esa reserva entre las de tu agencia. Revisa el código de confirmación.',
  );

  const otroApellido = await api.post<Respuesta>('/cars/reservations/cancel', {
    lastName: 'Pérez',
    confirmationCode: codigo,
  });
  expect(otroApellido.status, 'con otro apellido no se cancela').toBe(404);
  expect(await estadoDeOrden(codigo)).not.toBe('cancelled');

  const cancelar = await api.post<Respuesta>('/cars/reservations/cancel', {
    lastName: 'Autos',
    confirmationCode: codigo,
  });
  expect(cancelar.status, cancelar.text.slice(0, 300)).toBeLessThan(300);
  expect(cancelar.body.success).toBe(true);
  expect(await estadoDeOrden(codigo)).toBe('cancelled');
});

test('rechazo de la arrendadora y respuesta que no llega: cada uno con su mensaje', async () => {
  const api = await como('vendedorA');
  const rechazo = await reservar(api, reserva(await elegir(api, 'ECMN'), { lastName: 'Rechazo' }));
  expect(rechazo.status).toBe(502);
  // QA-H-70: antes decía «no aceptó los datos de la búsqueda… busca de nuevo».
  expect(rechazo.body.message).toBe(
    'AgentCars no aceptó la reserva: Vehicle not available. No quedó hecha: revisa los datos del conductor o elige otro auto.',
  );

  const duda = await reservar(api, reserva(await elegir(api, 'ECMN'), { lastName: 'Incierto' }));
  expect(duda.status).toBe(502);
  expect(duda.body.message).toMatch(
    /^AgentCars no confirmó a tiempo y la reserva pudo quedar hecha/,
  );
  // El panel lo lee para no ofrecer «Renovar tarifa» + «Confirmar» (otra reserva).
  expect(duda.body.reason).toBe('CAR_CONFIRMATION_UNCERTAIN');
  expect(rechazo.body.reason).toBeUndefined();
});

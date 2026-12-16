import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { como, nodo, sql, type Api } from './support/cliente';

/**
 * Tanda 38 (docs/qa/01 §5 HOT) por HTTP, contra el proveedor de hoteles FALSO del stack E2E (INF-4):
 * Medellín con un hotel por perilla (apps/api/src/providers-fake/fake-hotels.ts).
 *
 * - HOT-10: los rechazos previos al Book, cada uno con su motivo: sólo paquete (409), cargos en el
 *   hotel y no reembolsable sin aceptar (400), total aceptado distinto (409); y el prebook vencido.
 * - HOT-11: el precio sube en la revalidación del Book → 409 con el precio nuevo, y se reserva al
 *   aceptarlo; baja → reserva igual y avisa `PRICE_DECREASED`.
 * - HOT-08: huéspedes con números o repetidos → 400 `GUESTS_INVALID` con el campo.
 * - HOT-12: la misma Idempotency-Key no reserva dos veces (409 con la orden de la primera); un Book
 *   pendiente o sin respuesta responde 202 para que la web consulte; un rechazo cierto, `failed`.
 * - HOT-05: el falso admite 2 niños por habitación; con 3 queda fuera con su motivo.
 */
test.skip(process.env['E2E_REAL'] === '1', 'el proveedor falso sólo vive en el stack E2E');

interface Pack {
  id: string;
  provider: { name: string; offerRef: string; raw?: { searchId?: string } };
  price: { total: { amountMinor: number; currency: string } };
}
interface Hotel {
  hotelId: string;
  name?: string;
  roompacks: Pack[];
}
interface Busqueda {
  hotels: Hotel[];
  providers: { code: string; status: string; reason?: string; skipReason?: string }[];
}
interface Prebook {
  prebookRef: string;
  roompack: Pack & { price: { total: { amountMinor: number; currency: string } } };
  signals: string[];
  repricing: { outcome: string };
  nonRefundable?: unknown;
}
interface ErrorApi {
  reason?: string;
  message?: string;
  fields?: { field: string; message: string }[];
  [k: string]: unknown;
}

const dentroDe = (dias: number) =>
  new Date(Date.now() + dias * 86_400_000).toISOString().slice(0, 10);

const DESTINO = 'fake-hotels:MDE';

async function buscar(
  api: Api,
  rooms: { adults: number; childrenAges: number[] }[] = [{ adults: 2, childrenAges: [] }],
): Promise<Busqueda> {
  const r = await api.post<Busqueda>('/hotels/availability', {
    destinationId: DESTINO,
    checkinDate: dentroDe(60),
    checkoutDate: dentroDe(62),
    currency: 'COP',
    rooms,
  });
  expect(r.status, r.text.slice(0, 300)).toBeLessThan(300);
  return r.body;
}

function tarifa(b: Busqueda, perilla: string): Pack {
  const pack = b.hotels
    .flatMap((h) => h.roompacks)
    .find((p) => p.provider.name === 'fake-hotels' && p.provider.offerRef.includes(`-${perilla}-`));
  expect(pack, `tarifa ${perilla} en la búsqueda`).toBeTruthy();
  return pack!;
}

async function prebook(api: Api, pack: Pack): Promise<Prebook> {
  const r = await api.post<Prebook>('/hotels/prebook', {
    providerCode: 'fake-hotels',
    searchId: pack.provider.raw?.searchId,
    offerRef: pack.provider.offerRef,
  });
  expect(r.status, r.text.slice(0, 300)).toBeLessThan(300);
  return r.body;
}

const huesped = (firstName: string, lastName: string, title = 'Mr') => ({
  paxType: 'ADT',
  title,
  firstName,
  lastName,
});

function reserva(p: Prebook, extra: Record<string, unknown> = {}) {
  return {
    providerCode: 'fake-hotels',
    prebookRef: p.prebookRef,
    acceptedTotal: (p.roompack as unknown as { pricing?: { finalMinor: number; currency: string } })
      .pricing
      ? {
          amountMinor: (p.roompack as unknown as { pricing: { finalMinor: number } }).pricing
            .finalMinor,
          currency: p.roompack.price.total.currency,
        }
      : p.roompack.price.total,
    rooms: [{ guests: [huesped('Ana', 'Hoteles'), huesped('Luz', 'Hoteles', 'Mrs')] }],
    contact: {
      email: 'huesped-qa38@e2e.test',
      phone: { countryCode: '+57', number: '3001234567' },
    },
    ...extra,
  };
}

const reservar = (api: Api, body: unknown, key: string = randomUUID()) =>
  api.pedir<ErrorApi & { orderId?: string; status?: string; warnings?: string[] }>(
    'POST',
    '/hotels/book',
    { body, headers: { 'idempotency-key': key } },
  );

/** Lo que el consolidador haría antes de vender hoteles: contacto de soporte y carteras con saldo. */
async function prepararRed(): Promise<void> {
  const sa = await como('superadmin');
  const consolidador = await nodo('e2e-consolidador');
  const marca = await sa.patch(`/tenants/${consolidador}/branding`, {
    supportEmail: 'soporte@e2e.test',
    supportPhone: '+57 300 123 4567',
  });
  expect(marca.status, marca.text.slice(0, 300)).toBeLessThan(300);
  for (const tenantId of [consolidador, await nodo('e2e-agencia-a')]) {
    const vista = await sa.get<{
      portfolios: { id: string; currency: string; availableMinor: number }[];
    }>(`/tenants/${tenantId}/portfolios`);
    let cop = vista.body.portfolios.find((c) => c.currency === 'COP');
    if (!cop) {
      const alta = await sa.post<{
        portfolio: { id: string; currency: string; availableMinor: number };
      }>(`/tenants/${tenantId}/portfolios`, {
        currency: 'COP',
        creditLimitMinor: 0,
        reason: 'QA38 hoteles falsos',
      });
      expect(alta.status, alta.text.slice(0, 300)).toBeLessThan(300);
      cop = alta.body.portfolio;
    }
    if (cop.availableMinor < 5_000_000_000) {
      const dep = await sa.pedir('POST', `/tenants/${tenantId}/portfolios/${cop.id}/deposits`, {
        body: { amountMinor: 10_000_000_000, reason: 'Saldo QA38 hoteles falsos' },
        headers: { 'idempotency-key': randomUUID() },
      });
      expect(dep.status, dep.text.slice(0, 300)).toBeLessThan(300);
    }
  }
}

test.beforeAll(async () => {
  await prepararRed();
});

test('INF-4 el falso sale en el autocompletado y en la búsqueda, y reserva', async () => {
  const api = await como('vendedorA');
  const sug = await api.get<{ id: string; label?: string }[]>(
    '/hotels/suggestions?q=Medell%C3%ADn',
  );
  expect(sug.status, sug.text.slice(0, 300)).toBe(200);
  expect(JSON.stringify(sug.body)).toContain(DESTINO);

  const b = await buscar(api);
  expect(b.providers.find((p) => p.code === 'fake-hotels')?.status).toBe('ok');
  expect(b.hotels.map((h) => h.name)).toEqual(
    expect.arrayContaining(['Hotel Falso Estable', 'Hotel Falso Cambia']),
  );
  const p = await prebook(api, tarifa(b, 'OK'));
  expect(p.repricing.outcome).toBe('UNCHANGED');
  const r = await reservar(api, reserva(p));
  expect(r.status, r.text.slice(0, 300)).toBe(201);
  expect(r.body.status).toBe('confirmed');
  // QA-H-69: el total salía como texto ("50000000") desde la orden.
  expect(typeof (r.body as unknown as { total: { amountMinor: unknown } }).total.amountMinor).toBe(
    'number',
  );
});

test('HOT-10 los rechazos previos al Book, cada uno con su motivo', async () => {
  const api = await como('vendedorA');
  const b = await buscar(api);
  const motivo = async (perilla: string, extra: Record<string, unknown> = {}) => {
    const r = await reservar(api, reserva(await prebook(api, tarifa(b, perilla)), extra));
    return `${r.status} ${r.body.reason ?? r.body.status ?? ''}`;
  };
  const vistos = {
    PKG: await motivo('PKG'),
    CARGO: await motivo('CARGO'),
    NR: await motivo('NR'),
    total: await motivo('OK', { acceptedTotal: { amountMinor: 100_00, currency: 'COP' } }),
    'CARGO aceptado': await motivo('CARGO', { atPropertyAcknowledged: true }),
    'NR aceptada': await motivo('NR', { nonRefundableAcknowledged: true }),
  };
  expect(vistos).toEqual({
    PKG: '409 PACKAGE_ONLY_RATE',
    CARGO: '400 AT_PROPERTY_NOT_ACKNOWLEDGED',
    NR: '400 NON_REFUNDABLE_NOT_ACKNOWLEDGED',
    total: '409 ACCEPTED_TOTAL_MISMATCH',
    'CARGO aceptado': '201 confirmed',
    'NR aceptada': '201 confirmed',
  });
});

test('HOT-10 un PreBook a menos de 30 s de vencer no se reserva', async () => {
  const api = await como('vendedorA');
  const b = await buscar(api, [{ adults: 7, childrenAges: [] }]);
  const p = await prebook(api, tarifa(b, 'OK'));
  await new Promise((r) => setTimeout(r, 12_000));
  const nombres = ['Ana', 'Luz', 'Eva', 'Sol', 'Paz', 'Ines', 'Rosa'];
  const r = await reservar(
    api,
    reserva(p, { rooms: [{ guests: nombres.map((n) => huesped(n, 'Vence')) }] }),
  );
  expect(`${r.status} ${r.body.reason}`, r.text.slice(0, 300)).toBe('409 PREBOOK_EXPIRED');
});

test('CAR-12 (mitad E) con las no reembolsables bloqueadas por el financiador, no se reservan', async () => {
  const cons = await como('consolidador');
  const ruta = `/tenants/${await nodo('e2e-agencia-a')}/booking-permissions`;
  const api = await como('vendedorA');
  const p = await prebook(api, tarifa(await buscar(api), 'NR'));
  const bloquear = await cons.put(ruta, { nonRefundableRates: 'blocked', reason: 'QA38 deuda' });
  expect(bloquear.status, bloquear.text).toBeLessThan(300);
  try {
    const r = await reservar(api, reserva(p, { nonRefundableAcknowledged: true }));
    expect(`${r.status} ${r.body.reason}`, r.text.slice(0, 300)).toBe('403 NON_REFUNDABLE_BLOCKED');
    expect(r.body.message).toBeTruthy();
  } finally {
    await cons.put(ruta, { nonRefundableRates: 'allowed', reason: 'QA38 vuelve a permitir' });
  }
});

test('HOT-11 sube: 409 con el precio nuevo y se reserva al aceptarlo; baja: reserva y avisa', async () => {
  const api = await como('vendedorA');
  const b = await buscar(api);
  const p = await prebook(api, tarifa(b, 'SUBE'));
  const sube = await reservar(api, reserva(p));
  expect(`${sube.status} ${sube.body.reason}`, sube.text.slice(0, 400)).toBe('409 PRICE_INCREASED');
  const detalle = (sube.body as unknown as { details: unknown }).details as {
    currentTotal: { amountMinor: number; currency: string };
    acceptedTotal: { amountMinor: number };
    prebookRef?: string;
  };
  expect(Number(detalle.currentTotal.amountMinor)).toBeGreaterThan(
    Number(detalle.acceptedTotal.amountMinor),
  );
  expect(detalle.prebookRef).toBeTruthy();
  const acepta = await reservar(api, {
    ...reserva(p),
    prebookRef: detalle.prebookRef,
    acceptedTotal: {
      amountMinor: Number(detalle.currentTotal.amountMinor),
      currency: detalle.currentTotal.currency,
    },
  });
  expect(`${acepta.status} ${acepta.body.status}`, acepta.text.slice(0, 300)).toBe('201 confirmed');

  const baja = await reservar(api, reserva(await prebook(api, tarifa(b, 'BAJA'))));
  expect(`${baja.status} ${baja.body.status}`, baja.text.slice(0, 300)).toBe('201 confirmed');
  expect(baja.body.warnings).toContain('PRICE_DECREASED');
});

test('HOT-08 huéspedes con números o repetidos → 400 GUESTS_INVALID con el campo', async () => {
  const api = await como('vendedorA');
  const p = await prebook(api, tarifa(await buscar(api), 'OK'));
  const numeros = await reservar(
    api,
    reserva(p, { rooms: [{ guests: [huesped('Ana2', 'Ruiz'), huesped('Luz', 'Ruiz', 'Mrs')] }] }),
  );
  expect(`${numeros.status} ${numeros.body.reason}`, numeros.text.slice(0, 300)).toBe(
    '400 GUESTS_INVALID',
  );
  expect(numeros.text).toContain('rooms.0.guests.0.firstName');
  const repetidos = await reservar(
    api,
    reserva(p, { rooms: [{ guests: [huesped('Ana', 'Ruiz'), huesped('ANA', 'ruiz')] }] }),
  );
  expect(`${repetidos.status} ${repetidos.body.reason}`).toBe('400 GUESTS_INVALID');
  expect(repetidos.text).toContain('rooms.0.guests.1');
});

test('HOT-12 la misma clave no reserva dos veces; un Book pendiente responde 202', async () => {
  const api = await como('vendedorA');
  const b = await buscar(api);
  const key = randomUUID();
  const cuerpo = reserva(await prebook(api, tarifa(b, 'OK')));
  const primera = await reservar(api, cuerpo, key);
  expect(primera.status, primera.text.slice(0, 300)).toBe(201);
  const segunda = await reservar(api, cuerpo, key);
  expect(segunda.status).toBe(409);
  expect(segunda.body).toMatchObject({ duplicateRequest: true, orderId: primera.body.orderId });
  const [n] = await sql<{ n: string }>(
    `SELECT count(*)::text AS n FROM orders WHERE provider = 'fake-hotels' AND create_request_key LIKE $1`,
    [`%${key}`],
  );
  expect(n?.n, 'una sola orden por clave').toBe('1');

  const pendiente = await reservar(
    api,
    reserva(await prebook(api, tarifa(b, 'OK')), {
      rooms: [{ guests: [huesped('Ana', 'Pendiente'), huesped('Luz', 'Pendiente', 'Mrs')] }],
    }),
  );
  expect(pendiente.status).toBe(202);
  expect(pendiente.body.status).toBe('pending');

  const desenlace = async (apellido: string) => {
    const r = await reservar(
      api,
      reserva(await prebook(api, tarifa(b, 'OK')), {
        rooms: [{ guests: [huesped('Ana', apellido), huesped('Luz', apellido, 'Mrs')] }],
      }),
    );
    return `${r.status} ${r.body.status} ${r.body.reason}`;
  };
  expect(await desenlace('Rechazo'), 'rechazo cierto').toBe('201 failed provider-rejected');
  expect(await desenlace('Incierto'), 'sin respuesta: se verifica').toBe('202 pending transport');
});

test('HOT-05 con 3 niños en una habitación el falso queda fuera con su motivo', async () => {
  const api = await como('vendedorA');
  const r = await api.post<Busqueda & ErrorApi>('/hotels/availability', {
    destinationId: DESTINO,
    checkinDate: dentroDe(60),
    checkoutDate: dentroDe(62),
    currency: 'COP',
    rooms: [{ adults: 2, childrenAges: [4, 6, 8] }],
  });
  const falso = r.body.providers?.find((p) => p.code === 'fake-hotels');
  expect(falso?.status).toBe('skipped');
  expect(falso?.skipReason).toBe('occupancy-limits');
  expect(falso?.reason).toBe('Admite hasta 2 niños por habitación.');
});

import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { como } from '../api/support/cliente';
import { storageStateFile } from '../support/auth';
import { apiComo, fechaEn, prepararRedParaVender } from '../support/venta';

/**
 * Tanda 42 en el navegador (docs/qa/01 §5 CHK-11), con el proveedor de vuelos FALSO del stack E2E:
 *
 * - «Buscar cliente registrado» encuentra a un viajero de Clientes y llena el pasajero con sus
 *   datos, marcado «Cliente registrado»; la reserva sale.
 * - Con «Guardar pasajeros y facturador en Clientes» puesto, el pasajero tecleado queda en Clientes.
 * - Si Clientes no contesta, la reserva no espera más que su tope (8 s) y sale igual.
 */
test.skip(process.env['E2E_REAL'] === '1', 'el proveedor falso sólo vive en el stack E2E');
test.use({ storageState: storageStateFile('vendedorA') });

/** Letras al azar: los nombres no pueden llevar números. */
const letras = (n: number) =>
  Array.from(
    randomUUID()
      .replace(/[^a-f]/g, '')
      .slice(0, n),
    (c) => String.fromCharCode(c.charCodeAt(0) + 10),
  ).join('');

async function cotizacion(dias: number): Promise<string> {
  const api = await apiComo('vendedorA');
  try {
    const searchCriteria = {
      origin: 'BOG',
      destination: 'MDE',
      departureDate: fechaEn(dias).toISOString().slice(0, 10),
      paxCount: { adults: 1, children: 0, infants: 0 },
      currency: 'COP',
    };
    const b = await api.post('search/flights', { data: searchCriteria });
    const { offers } = (await b.json()) as {
      offers: { provider: { name: string; offerRef: string } }[];
    };
    const offer = offers.find(
      (o) => o.provider.name === 'fake-flights' && o.provider.offerRef.startsWith('FAKE-FIJO'),
    );
    const r = await api.post('quotations', {
      data: {
        searchCriteria,
        selectedOffer: offer,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      },
    });
    expect(r.ok(), await r.text()).toBeTruthy();
    return ((await r.json()) as { quotation: { id: string } }).quotation.id;
  } finally {
    await api.dispose();
  }
}

const resumen = (page: Page) => page.getByRole('complementary', { name: 'Resumen del precio' });

async function abrir(page: Page, dias: number): Promise<string> {
  const id = await cotizacion(dias);
  await page.goto(`/cotizaciones/${id}`);
  await expect(page.getByRole('heading', { name: 'Reservar vuelo' })).toBeVisible();
  await expect(resumen(page).getByText('Precio confirmado')).toBeVisible({ timeout: 30_000 });
  return id;
}

async function tecleado(page: Page, apellido: string, doc: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Nombre(s) *' }).fill('PRUEBA');
  await page.getByRole('textbox', { name: 'Apellido(s) *' }).fill(apellido);
  await page.getByRole('textbox', { name: 'Fecha de nacimiento' }).fill('15/05/1990');
  await page.getByRole('textbox', { name: 'Número de documento *' }).fill(doc);
  await page.getByRole('textbox', { name: 'Email *' }).fill('pasajero-crm@e2e.test');
  await page.getByRole('textbox', { name: 'Teléfono *' }).fill('3001234567');
}

async function enClientes(apellido: string): Promise<number> {
  const api = await como('vendedorA');
  const r = await api.get<{ customers?: unknown[] }>(
    `/customers/search?q=${encodeURIComponent(apellido)}`,
  );
  expect(r.status, r.text.slice(0, 200)).toBe(200);
  return r.body.customers?.length ?? 0;
}

async function reservar(page: Page): Promise<void> {
  await resumen(page).getByRole('button', { name: 'Reservar' }).click();
  await expect(page).toHaveURL(/\/reservas\/[0-9a-f-]{36}$/, { timeout: 90_000 });
}

test.describe('clientes en el checkout', { tag: '@desktop' }, () => {
  test.setTimeout(180_000);

  test.beforeAll(async () => {
    await prepararRedParaVender();
  });

  test('CHK-11 «Buscar cliente registrado» llena el pasajero y reserva', async ({ page }) => {
    const apellido = `Registrada${letras(6)}`;
    const doc = `${Date.now()}`.slice(-10);
    const api = await como('vendedorA');
    const c = await api.post<{ customer: { id: string } }>('/customers/upsert', {
      customerType: 'person',
      firstName: 'Clara',
      lastName: apellido,
      documentType: 'CC',
      documentNumber: doc,
      documentIssuingCountry: 'CO',
      birthdate: '1988-04-12',
      gender: 'F',
      nationality: 'CO',
      email: 'clara-registrada@e2e.test',
      phone: '3001112233',
    });
    expect(c.status, c.text.slice(0, 300)).toBeLessThan(300);

    const cotizacionId = await abrir(page, 94);
    await page.getByRole('combobox', { name: 'Buscar cliente registrado' }).fill(apellido);
    await page.getByRole('option', { name: new RegExp(apellido) }).click();

    await expect(page.getByText('Cliente registrado', { exact: true })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Nombre(s) *' })).toHaveValue(/Clara/i);
    await expect(page.getByRole('textbox', { name: 'Apellido(s) *' })).toHaveValue(
      new RegExp(apellido, 'i'),
    );
    await expect(page.getByRole('textbox', { name: 'Número de documento *' })).toHaveValue(doc);

    const email = page.getByRole('textbox', { name: 'Email *' });
    if ((await email.inputValue()) === '') await email.fill('clara-registrada@e2e.test');
    const tel = page.getByRole('textbox', { name: 'Teléfono *' });
    if ((await tel.inputValue()) === '') await tel.fill('3001112233');
    await reservar(page);
    // Elegida de Clientes: no se duplica al guardar.
    expect(await enClientes(apellido)).toBe(1);
    // QA-M-04 (0104): confirmada la reserva, la cotización queda «reservada».
    const estado = await api.get<{ quotation: { status: string } }>(`/quotations/${cotizacionId}`);
    expect(estado.body.quotation.status).toBe('booked');
  });

  test('CHK-11 el pasajero tecleado queda en Clientes', async ({ page }) => {
    const apellido = `Nueva${letras(6)}`;
    await abrir(page, 96);
    await tecleado(page, apellido, `${Date.now()}`.slice(-10));
    await expect(
      page.getByRole('checkbox', { name: /Guardar pasajeros y facturador en Clientes/ }),
    ).toBeChecked();
    await reservar(page);
    await expect.poll(() => enClientes(apellido), { timeout: 15_000 }).toBe(1);
  });

  test('CHK-11 Clientes no contesta: la reserva sale igual', async ({ page }) => {
    await page.route('**/api/customers/upsert', () => {
      // Nunca contesta: el checkout corta a los 8 s y sigue.
    });
    const apellido = `Lenta${letras(6)}`;
    await abrir(page, 98);
    await tecleado(page, apellido, `${Date.now()}`.slice(-10));
    const inicio = Date.now();
    await reservar(page);
    expect(Date.now() - inicio, 'la reserva no espera a Clientes más de su tope').toBeLessThan(
      60_000,
    );
    expect(await enClientes(apellido)).toBe(0);
  });
});

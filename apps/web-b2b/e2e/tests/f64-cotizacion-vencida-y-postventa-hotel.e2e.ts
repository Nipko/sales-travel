import { expect, test } from '@playwright/test';
import { sql } from '../api/support/cliente';
import { storageStateFile } from '../support/auth';
import { apiComo, fechaEn, prepararRedParaVender } from '../support/venta';
import { como } from '../api/support/cliente';

/**
 * Tanda 40 en el navegador (docs/qa/01 §5 CHK y POS), con los proveedores FALSOS del stack E2E:
 *
 * - CHK-21: una cotización con vigencia del proveedor vencida, cuya tarifa el proveedor ya no tiene,
 *   dice «Precio expirado» y «Vuelve a buscar»; reservar igual no crea nada.
 * - POS-16: la ficha de una reserva de hotel (FK-1, reembolsable) baja el voucher en PDF, muestra la
 *   penalidad estimada («Sin cargo») antes de cancelar, y cancela.
 */
test.skip(process.env['E2E_REAL'] === '1', 'el proveedor falso sólo vive en el stack E2E');
test.use({ storageState: storageStateFile('vendedorA') });

async function cotizacion(): Promise<string> {
  const api = await apiComo('vendedorA');
  try {
    const searchCriteria = {
      origin: 'BOG',
      destination: 'MDE',
      departureDate: fechaEn(92).toISOString().slice(0, 10),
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

test.describe('cotización vencida', { tag: '@desktop' }, () => {
  test.setTimeout(120_000);

  test('CHK-21 la vigencia del proveedor vencida dice «Precio expirado»', async ({ page }) => {
    const id = await cotizacion();
    await sql(
      `UPDATE quotations
          SET expires_at = now() - interval '1 hour',
              selected_offer = jsonb_set(
                jsonb_set(selected_offer, '{expiresAtSource}', '"provider"'),
                '{provider,offerRef}', '"FAKE-FIJO-vencida"')
        WHERE id = $1`,
      [id],
    );
    await page.goto(`/cotizaciones/${id}`);
    await expect(page.getByText('Precio expirado', { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    const resumen = page.getByRole('complementary', { name: 'Resumen del precio' });
    await expect(resumen.getByText(/^Precio vencido el /)).toBeVisible();
    await expect(
      resumen.getByText('La tarifa ya no está disponible en el proveedor. Vuelve a buscar.'),
    ).toBeVisible({ timeout: 30_000 });

    // Reservar igual no crea nada: la revalidación del servidor dice lo mismo.
    const email = `qa40-vencida-${Date.now().toString(36)}@e2e.test`;
    await page.getByRole('textbox', { name: 'Nombre(s) *' }).fill('PRUEBA');
    await page.getByRole('textbox', { name: 'Apellido(s) *' }).fill('VENCIDA');
    await page.getByRole('textbox', { name: 'Fecha de nacimiento' }).fill('15/05/1990');
    await page.getByRole('textbox', { name: 'Número de documento *' }).first().fill('1020304050');
    await page.getByRole('textbox', { name: 'Email *' }).first().fill(email);
    await page.getByRole('textbox', { name: 'Teléfono *' }).first().fill('3001234567');
    await resumen.getByRole('button', { name: 'Reservar' }).click();
    await expect(page.getByText(/ya no está disponible en el proveedor/).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(page).toHaveURL(new RegExp(`/cotizaciones/${id}$`));
    const [n] = await sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM orders WHERE contact_info ->> 'email' = $1`,
      [email],
    );
    expect(n?.n, 'no se reservó').toBe('0');
  });
});

/** Una reserva confirmada de FK-1 (estable, reembolsable) del vendedor A, hecha por HTTP. */
async function reservaDeHotel(): Promise<string> {
  const api = await como('vendedorA');
  const dia = (n: number) => fechaEn(n).toISOString().slice(0, 10);
  const b = await api.post<{
    hotels: {
      roompacks: { provider: { name: string; offerRef: string; raw?: { searchId?: string } } }[];
    }[];
  }>('/hotels/availability', {
    destinationId: 'fake-hotels:MDE',
    checkinDate: dia(60),
    checkoutDate: dia(62),
    currency: 'COP',
    rooms: [{ adults: 2, childrenAges: [] }],
  });
  expect(b.status, b.text.slice(0, 200)).toBeLessThan(300);
  const pack = b.body.hotels
    .flatMap((h) => h.roompacks)
    .find((p) => p.provider.offerRef.includes('-OK-'))!;
  const p = await api.post<{
    prebookRef: string;
    roompack: {
      price: { total: { amountMinor: number; currency: string } };
      pricing?: { finalMinor: number };
    };
  }>('/hotels/prebook', {
    providerCode: 'fake-hotels',
    searchId: pack.provider.raw?.searchId,
    offerRef: pack.provider.offerRef,
  });
  expect(p.status, p.text.slice(0, 200)).toBeLessThan(300);
  const r = await api.pedir<{ orderId: string; status: string }>('POST', '/hotels/book', {
    body: {
      providerCode: 'fake-hotels',
      prebookRef: p.body.prebookRef,
      acceptedTotal: {
        amountMinor: p.body.roompack.pricing?.finalMinor ?? p.body.roompack.price.total.amountMinor,
        currency: p.body.roompack.price.total.currency,
      },
      rooms: [
        {
          guests: [
            { paxType: 'ADT', title: 'Mr', firstName: 'Ana', lastName: 'Postventa' },
            { paxType: 'ADT', title: 'Mrs', firstName: 'Luz', lastName: 'Postventa' },
          ],
        },
      ],
      contact: {
        email: 'huesped-qa40@e2e.test',
        phone: { countryCode: '+57', number: '3001234567' },
      },
    },
    headers: { 'idempotency-key': crypto.randomUUID() },
  });
  expect(r.status, r.text.slice(0, 200)).toBe(201);
  return r.body.orderId;
}

test.describe('post-venta de hotel', { tag: '@desktop' }, () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    await prepararRedParaVender();
  });

  test('POS-16 voucher, penalidad estimada y cancelar', async ({ page }) => {
    const id = await reservaDeHotel();
    await page.goto(`/reservas/${id}`);
    const ficha = page.getByRole('dialog', { name: /^Reserva #\d+/ });
    await expect(ficha.getByText('Hotel Falso Estable')).toBeVisible({ timeout: 30_000 });
    const [descarga] = await Promise.all([
      page.waitForEvent('download', { timeout: 30_000 }),
      ficha.getByRole('link', { name: 'Voucher (PDF)' }).click(),
    ]);
    expect(descarga.suggestedFilename()).toMatch(/^voucher-hotel-\d+\.pdf$/);

    await ficha.getByRole('button', { name: 'Cancelar reserva' }).click();
    const cancelar = page.getByRole('dialog', { name: /^Cancelar reserva #\d+/ });
    await expect(cancelar.getByText('Penalidad estimada')).toBeVisible();
    await expect(cancelar.getByText('Sin cargo', { exact: true })).toBeVisible();
    await cancelar.getByRole('button', { name: 'Sí, cancelar reserva' }).click();
    await expect
      .poll(
        async () =>
          (await sql<{ status: string }>('SELECT status FROM orders WHERE id = $1', [id]))[0]
            ?.status,
        { timeout: 30_000 },
      )
      .toBe('cancelled');
    await expect(cancelar.getByText(/^Reserva cancelada\./)).toBeVisible();
    await cancelar.getByRole('button', { name: 'Cerrar' }).click();
    await expect(ficha.getByText('Cancelada', { exact: true }).first()).toBeVisible({
      timeout: 15_000,
    });
  });
});

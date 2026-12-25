import { expect, test, type Page } from '@playwright/test';
import { storageStateFile } from '../support/auth';
import { elegirDias, fechaEn, prepararRedParaVender } from '../support/venta';

/**
 * Tanda 38 en el navegador (docs/qa/01 §5 HOT), con el proveedor de hoteles FALSO del stack E2E
 * (INF-4): Medellín con un hotel por perilla.
 *
 * - HOT-11: la tarifa que sube al confirmar muestra el precio nuevo con «Acepto el precio nuevo…» y,
 *   aceptado, reserva.
 * - HOT-08: un nombre con números y dos huéspedes iguales después de transliterar (`José` y `Jose`)
 *   vuelven a su campo y no se reserva. El rechazo del servidor (`GUESTS_INVALID`) lo cubre
 *   e2e/api/hoteles-falsos.api.ts.
 */
test.skip(process.env['E2E_REAL'] === '1', 'el proveedor falso sólo vive en el stack E2E');
test.use({ storageState: storageStateFile('vendedorA') });

async function buscarMedellin(page: Page, dias: number): Promise<void> {
  await page.goto('/hoteles');
  const destino = page.getByRole('combobox', { name: 'Destino' });
  await destino.fill('Medellín');
  await page
    .getByRole('option', { name: /^Medellín/ })
    .first()
    .click();
  await page.getByRole('button', { name: /^Entrada/ }).click();
  await elegirDias(page, fechaEn(dias), fechaEn(dias + 2));
  await page.getByRole('button', { name: 'Buscar hoteles' }).click();
  await expect(page.getByRole('heading', { name: /hoteles con disponibilidad/ })).toBeVisible({
    timeout: 60_000,
  });
}

test('HOT-01 el destino se encuentra por su código IATA', async ({ page }) => {
  await page.goto('/hoteles');
  const destino = page.getByRole('combobox', { name: 'Destino' });
  await destino.fill('ctg');
  const cartagena = page.getByRole('option', { name: /^Cartagena.*CTG/ });
  await expect(cartagena).toBeVisible();
  await cartagena.click();
  await expect(destino).toHaveValue('Cartagena');
});

async function reservarTarifa(page: Page, hotel: string, habitacion: string): Promise<void> {
  const tarjeta = page.locator('article').filter({ hasText: hotel });
  const ver = tarjeta.getByRole('button', { name: /^Ver habitaciones de/ });
  if (await ver.isVisible()) await ver.click();
  await tarjeta
    .getByRole('list', { name: `Tarifas de ${habitacion}` })
    .getByRole('button', { name: /^Reservar/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/hoteles\/checkout/, { timeout: 30_000 });
}

async function huespedes(page: Page, nombres: [string, string][]): Promise<void> {
  await page.getByRole('button', { name: 'Continuar con los huéspedes' }).click();
  const nombre = page.getByRole('textbox', { name: /^Nombre/ });
  const apellido = page.getByRole('textbox', { name: /^Apellido/ });
  for (const [i, [n, a]] of nombres.entries()) {
    await page
      .getByText(i === 0 ? 'Sr. (Mr)' : 'Sra. (Mrs)', { exact: true })
      .nth(i === 0 ? 0 : i)
      .click();
    await nombre.nth(i).fill(n);
    await apellido.nth(i).fill(a);
  }
  await page.getByRole('textbox', { name: /^Email/ }).fill('huesped-qa38@e2e.test');
  await page.getByRole('textbox', { name: /^Prefijo/ }).fill('+57');
  await page.getByRole('textbox', { name: /^Teléfono/ }).fill('3001234567');
}

test.describe('hoteles falsos en el navegador', { tag: '@desktop' }, () => {
  test.setTimeout(180_000);

  test.beforeAll(async () => {
    await prepararRedParaVender();
  });

  test('HOT-11 el precio sube al confirmar: se acepta y se reserva', async ({ page }) => {
    await buscarMedellin(page, 70);
    await reservarTarifa(page, 'Hotel Falso Cambia', 'Suite que sube');
    await huespedes(page, [
      ['Ana', 'Subida'],
      ['Luz', 'Subida'],
    ]);
    await page.getByRole('button', { name: 'Confirmar reserva' }).click();
    const acepto = page.getByRole('checkbox', { name: /^Acepto el precio nuevo de / });
    await expect(acepto).toBeVisible({ timeout: 30_000 });
    await acepto.check();
    await page.getByRole('button', { name: 'Confirmar reserva' }).click();
    await expect(page.getByText('Reserva confirmada', { exact: true })).toBeVisible({
      timeout: 60_000,
    });
    // 325.000 × 2 noches = 650.000 al revalidar; +5 % en la revalidación del Book.
    await expect(page.getByText(/\$\s682\.500(?!\d)/)).toBeVisible();
  });

  test('HOT-08 números y huéspedes repetidos (después de transliterar) vuelven a su campo', async ({
    page,
  }) => {
    await buscarMedellin(page, 72);
    await reservarTarifa(page, 'Hotel Falso Estable', 'Habitación estándar');
    await huespedes(page, [
      ['Ana2', 'Ruiz'],
      ['Luz', 'Ruiz'],
    ]);
    const confirmar = page.getByRole('button', { name: 'Confirmar reserva' });
    await confirmar.click();
    await expect(page.getByText('El nombre no puede tener números.')).toBeVisible();

    await page
      .getByRole('textbox', { name: /^Nombre/ })
      .nth(0)
      .fill('José');
    await page
      .getByRole('textbox', { name: /^Nombre/ })
      .nth(1)
      .fill('Jose');
    await confirmar.click();
    await expect(page.getByText(/^Hay otro huésped con el mismo nombre y apellido/)).toBeVisible();
    await expect(page.getByText('Reserva confirmada', { exact: true })).toHaveCount(0);
  });
});

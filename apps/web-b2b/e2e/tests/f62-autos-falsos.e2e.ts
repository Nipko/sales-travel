import { expect, test } from '@playwright/test';
import { sql } from '../api/support/cliente';
import { storageStateFile } from '../support/auth';
import { elegirDias, fechaEn } from '../support/venta';

/**
 * Tanda 39 en el navegador (docs/qa/01 §5 AUT), con la arrendadora FALSA del stack E2E (INF-4):
 *
 * - AUT-01: Bogotá sin tilde en el autocompletado; prepago trae los dos autos prepagos.
 * - AUT-03: «Confirmar ahora» deja «Reserva confirmada» con su código.
 * - AUT-06: «Gestionar reserva» la encuentra por apellido (en minúsculas) y código, y la cancela: la
 *   ficha dice «Cancelada» y la orden queda cancelada.
 */
test.skip(process.env['E2E_REAL'] === '1', 'la arrendadora falsa sólo vive en el stack E2E');
test.use({ storageState: storageStateFile('vendedorA') });

test.describe('autos falsos en el navegador', { tag: '@desktop' }, () => {
  test.setTimeout(180_000);

  test('AUT-01 / AUT-03 / AUT-06 buscar, reservar y cancelar desde «Gestionar reserva»', async ({
    page,
  }) => {
    await page.goto('/autos');
    const recogida = page.getByRole('combobox', { name: /Lugar de recogida/ });
    await recogida.fill('Bogota');
    await page.getByRole('option', { name: /BOG/ }).first().click();
    await page.getByRole('button', { name: /^Recogida/ }).click();
    await elegirDias(page, fechaEn(40), fechaEn(43));
    await page.getByRole('button', { name: 'Buscar autos' }).click();
    await expect(page.getByText(/^2 autos/).first()).toBeVisible({ timeout: 30_000 });
    await page
      .locator('article, li, div')
      .filter({ hasText: 'Kia Picanto o similar' })
      .getByRole('button', { name: /^Seleccionar/ })
      .first()
      .click();
    await page.getByRole('textbox', { name: /^Nombre/ }).fill('Ana');
    await page.getByRole('textbox', { name: /^Apellido/ }).fill('Navegador');
    await page.getByRole('textbox', { name: /^Correo/ }).fill('conductor-qa39@e2e.test');
    await page.getByRole('button', { name: 'Confirmar reserva' }).click();
    await expect(page.getByText('Reserva confirmada', { exact: true })).toBeVisible({
      timeout: 60_000,
    });
    const codigo = (await page.getByText(/^FKC[0-9A-F]{8}$/).innerText()).trim();

    await page.getByRole('button', { name: 'Gestionar reserva' }).click();
    const panel = page.getByRole('dialog', { name: 'Gestionar reserva de auto' });
    await panel.getByRole('textbox', { name: /^Apellido del conductor/ }).fill('navegador');
    await panel.getByRole('textbox', { name: /^Código de confirmación/ }).fill(codigo);
    await panel.getByRole('button', { name: 'Consultar' }).click();
    await expect(panel.getByText(codigo).first()).toBeVisible({ timeout: 30_000 });
    await panel.getByRole('button', { name: 'Cancelar reserva' }).click();
    await page
      .getByRole('alertdialog', { name: '¿Cancelar la reserva?' })
      .or(page.getByRole('dialog', { name: '¿Cancelar la reserva?' }))
      .getByRole('button', { name: 'Cancelar reserva' })
      .click();
    await expect
      .poll(
        async () =>
          (
            await sql<{ status: string }>(
              `SELECT status FROM orders WHERE provider = 'agent-cars' AND provider_order_id = $1`,
              [codigo],
            )
          )[0]?.status,
        { timeout: 30_000 },
      )
      .toBe('cancelled');
    await expect(panel.getByText('Reserva cancelada.')).toBeVisible();
    await expect(panel.getByText('Cancelada', { exact: true })).toBeVisible();
  });
});

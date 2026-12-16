import { expect, test } from '@playwright/test';
import { como, nodo, sql } from '../api/support/cliente';
import { storageStateFile } from '../support/auth';
import {
  criterioVueloFalso as criterio,
  reservaDeVueloFalso as reservar,
  type OfertaFalsa as Oferta,
} from '../support/vuelo-falso';

/**
 * Tanda 41 en el navegador (docs/qa/01 §5 INI): INI-01, el panel «Hoy» de Inicio. Cada situación se
 * arma sobre reservas del vuelo falso del vendedor A y se mueve en la base lo que decide la urgencia
 * (plazo de emisión, minutos en creación, vencimiento de la cotización, cartera):
 *
 * - plazo de emisión vencido y otro de menos de 24 h;
 * - una reserva más de 30 minutos en creación;
 * - una que falló (apellido RECHAZO);
 * - una cotización que vence en las próximas horas;
 * - la cartera en COP suspendida.
 *
 * El «Nada pendiente» del panel vacío lo cubre la prueba unitaria (lib/agency-today): en el stack
 * siempre hay algún proveedor real que falla y aparece en Hoy.
 */
test.skip(process.env['E2E_REAL'] === '1', 'el proveedor falso sólo vive en el stack E2E');
test.use({ storageState: storageStateFile('vendedorA') });

test.describe('Inicio · Hoy', { tag: '@desktop' }, () => {
  test.setTimeout(180_000);

  test('INI-01 cada urgencia aparece en Hoy con su acción', async ({ page }) => {
    const api = await como('vendedorA');
    const vencida = (await reservar(api, 'Vencida'))!;
    const pronto = (await reservar(api, 'Pronto'))!;
    const trabada = (await reservar(api, 'Trabada'))!;
    await reservar(api, 'Rechazo');
    await sql(
      `UPDATE flight_order_tracking SET ticketing_deadline_at = now() - interval '2 hours'
        WHERE order_id = $1`,
      [vencida],
    );
    await sql(
      `UPDATE flight_order_tracking SET ticketing_deadline_at = now() + interval '5 hours'
        WHERE order_id = $1`,
      [pronto],
    );
    await sql(
      `UPDATE orders SET status = 'pending', created_at = now() - interval '31 minutes'
        WHERE id = $1`,
      [trabada],
    );
    const cot = await api.post<{ quotation: { id: string } }>('/quotations', {
      searchCriteria: criterio(),
      selectedOffer: (await api.post<{ offers: Oferta[] }>('/search/flights', criterio())).body
        .offers[0],
      expiresAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
    });
    expect(cot.status, cot.text.slice(0, 200)).toBeLessThan(300);

    const cons = await como('consolidador');
    const nodoA = await nodo('e2e-agencia-a');
    const carteras = await cons.get<{ portfolios?: { id: string; currency: string }[] }>(
      `/tenants/${nodoA}/portfolios`,
    );
    const cop = carteras.body.portfolios?.find((p) => p.currency === 'COP');
    const cartera = (status: string) =>
      cons.patch(`/tenants/${nodoA}/portfolios/${cop!.id}`, { status, reason: `QA41 ${status}` });
    if (cop) expect((await cartera('suspended')).status).toBeLessThan(300);

    try {
      await page.goto('/');
      const hoy = page.getByRole('region', { name: 'Hoy' });
      await expect(hoy).toBeVisible({ timeout: 30_000 });
      await expect(hoy.getByText(/con el plazo de emisión vencido$/)).toBeVisible();
      await expect(hoy.getByText(/en menos de 24 h sin emitir$/)).toBeVisible();
      await expect(hoy.getByText(/más de 30 minutos en creación$/)).toBeVisible();
      await expect(hoy.getByText(/(falló|fallaron) en los últimos \d+ días$/)).toBeVisible();
      await expect(hoy.getByText(/(vence|vencen) en las próximas \d+ h$/)).toBeVisible();
      if (cop) await expect(hoy.getByText('La cartera en COP no deja reservar')).toBeVisible();

      // Lo vencido es lo primero, y lleva a la reserva.
      const primera = hoy.getByRole('listitem').first();
      await expect(primera).toContainText('con el plazo de emisión vencido');
      await primera.getByRole('link').click();
      await expect(page).toHaveURL(/\/reservas\/[0-9a-f-]{36}/);
    } finally {
      if (cop) await cartera('active');
      await sql(
        `UPDATE flight_order_tracking SET ticketing_deadline_at = NULL WHERE order_id = ANY($1)`,
        [[vencida, pronto]],
      );
      await sql(`UPDATE orders SET status = 'cancelled' WHERE id = ANY($1)`, [
        [vencida, pronto, trabada],
      ]);
    }
  });
});

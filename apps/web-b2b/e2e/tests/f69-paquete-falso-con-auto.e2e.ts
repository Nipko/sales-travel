import { expect, test } from '@playwright/test';
import { storageStateFile } from '../support/auth';
import { elegirDias, elegirLugar, fechaEn, prepararRedParaVender } from '../support/venta';

/**
 * Tanda 42 (docs/qa/01 §5 PAQ-02): el paquete de F17 con los proveedores FALSOS del stack E2E y con
 * auto. Vuelo BOG → MDE y hotel en Medellín salen de los falsos; la cotización los guarda y su PDF
 * se descarga.
 *
 * El auto: la arrendadora cotiza en USD y el paquete se arma en la moneda de venta (COP). Desde la
 * decisión del founder del 2026-11-30 (QA-M-11) entra con el precio convertido que trae la
 * arrendadora, y el carril dice de cuánto en USD se convirtió.
 */
test.skip(process.env['E2E_REAL'] === '1', 'el proveedor falso sólo vive en el stack E2E');
test.use({ storageState: storageStateFile('vendedorA') });

test.describe('PAQ-02 · paquete con proveedores falsos', { tag: '@desktop' }, () => {
  test.setTimeout(180_000);

  test.beforeAll(async () => {
    await prepararRedParaVender();
  });

  test('vuelo + hotel + auto BOG → MDE, cotización y PDF; el auto en USD entra convertido', async ({
    page,
  }) => {
    await page.goto('/paquetes');
    const auto = page.getByRole('button', { name: 'Auto', exact: true });
    if ((await auto.getAttribute('aria-pressed')) !== 'true') await auto.click();
    await expect(auto).toHaveAttribute('aria-pressed', 'true');

    await elegirLugar(page, 'Desde', 'BOG', /^Bogot[aá] \(BOG\)/);
    await elegirLugar(page, 'Destino', 'MDE', /^Medellín.*MDE/);
    await page.getByRole('button', { name: /^Ida/ }).click();
    await elegirDias(page, fechaEn(100), fechaEn(103));
    await page.getByRole('button', { name: 'Buscar paquete' }).click();

    for (const carril of ['Vuelo', 'Hotel', 'Auto']) {
      const region = page.getByRole('region', { name: carril });
      await expect(region.getByRole('button', { name: /^Cambiar · \d+$/ })).toBeVisible({
        timeout: 90_000,
      });
      await expect(region.getByRole('alert')).toHaveCount(0);
    }
    await expect(page.getByRole('region', { name: 'Hotel' })).toContainText('Hotel Falso');
    const autos = page.getByRole('region', { name: 'Auto' });
    await expect(autos).toContainText('Kia Picanto o similar');
    await expect(autos).toContainText(/Convertido de US\$/);
    await expect(autos).not.toContainText('en otra moneda');

    await page.getByRole('button', { name: 'Crear cotización' }).click();
    await expect(page).toHaveURL(/\/paquetes\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    await expect(page.getByText(/Cotización PQ-[0-9A-F]+/)).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 1, name: /^Medellín · 3 noches$/ }),
    ).toBeVisible();
    for (const seccion of ['Vuelos', 'Alojamiento', 'Auto']) {
      await expect(page.getByRole('heading', { name: seccion, level: 2 })).toBeVisible();
    }

    const href = await page.getByRole('link', { name: /PDF/ }).getAttribute('href');
    expect(href, 'el enlace al PDF').toBeTruthy();
    const pdf = await page.evaluate(async (url) => {
      const r = await fetch(url);
      return {
        status: r.status,
        type: r.headers.get('content-type'),
        bytes: (await r.arrayBuffer()).byteLength,
      };
    }, href!);
    expect(pdf.status).toBe(200);
    expect(pdf.type).toContain('application/pdf');
    expect(pdf.bytes).toBeGreaterThan(1_000);
  });
});

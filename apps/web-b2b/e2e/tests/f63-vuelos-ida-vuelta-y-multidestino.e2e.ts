import { expect, test, type Locator } from '@playwright/test';
import { storageStateFile } from '../support/auth';
import { elegirDias, elegirLugar, fechaEn } from '../support/venta';

test.skip(process.env['E2E_REAL'] === '1', 'el proveedor falso sólo vive en el stack E2E');
test.use({ storageState: storageStateFile('vendedorA') });

test.describe('vuelos con el falso', { tag: '@desktop' }, () => {
  test.setTimeout(180_000);

  test('VUE-02 ida y vuelta en dos pasos', async ({ page }) => {
    await page.goto('/cotizaciones');
    await elegirLugar(page, 'Origen', 'BOG', /^Bogot[aá] \(BOG\)/);
    await elegirLugar(page, 'Destino', 'MDE', /\(MDE\)/);
    await page.getByRole('button', { name: /^Ida / }).click();
    await elegirDias(page, fechaEn(60), fechaEn(64));
    // El buscador ofrece sólo dos cabinas (pedido del founder, 2026-12-24).
    await page.getByRole('button', { name: /^Cabina/ }).click();
    const cabinas = page.getByRole('dialog', { name: 'Cabina' }).getByRole('button');
    await expect(cabinas).toHaveText([/^Económica/, /^Ejecutiva/]);
    await cabinas.first().click();
    await page.getByRole('button', { name: 'Buscar', exact: true }).click();
    await expect(page.getByText('2 vuelos encontrados')).toBeVisible({ timeout: 45_000 });
    await page
      .getByRole('button', { name: /Ver tarifas$/ })
      .first()
      .click();
    await page
      .getByRole('button', { name: /^Elegir ida/ })
      .first()
      .click();
    // Paso 2: la ida queda fija arriba y el falso no sabe anclar, así que lo dice.
    await expect(page.getByRole('button', { name: 'Cambiar ida' })).toBeVisible();
    await expect(
      page.getByText(
        'Este proveedor no permite buscar más vueltas para una ida: se muestran las de la búsqueda.',
      ),
    ).toBeVisible();
    await expect(page.getByText(/^\d+ vueltas? combinan? con esta ida$/)).toBeVisible();
    await page
      .getByRole('button', { name: /Ver tarifas$/ })
      .first()
      .click();
    await page
      .getByRole('button', { name: /^Elegir vuelta y continuar/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\/cotizaciones\/[0-9a-f-]{36}/, { timeout: 45_000 });
    await expect(page.getByRole('heading', { name: 'BOG → MDE' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'MDE → BOG' })).toBeVisible();
    // CHK-03: al abrir la cotización revalida y lo dice.
    await expect(
      page
        .getByRole('complementary', { name: 'Resumen del precio' })
        .getByText('Precio confirmado'),
    ).toBeVisible({ timeout: 30_000 });
  });

  test('VUE-09 orden y filtros sobre la lista', async ({ page }) => {
    await page.goto('/cotizaciones');
    await page.getByText('Solo ida', { exact: true }).click();
    await elegirLugar(page, 'Origen', 'BOG', /^Bogot[aá] \(BOG\)/);
    await elegirLugar(page, 'Destino', 'MDE', /\(MDE\)/);
    await page.getByRole('button', { name: /^Ida / }).click();
    await elegirDias(page, fechaEn(66));
    await page.getByRole('button', { name: 'Buscar', exact: true }).click();
    await expect(page.getByText('2 vuelos encontrados')).toBeVisible({ timeout: 45_000 });
    const filas = page.getByRole('button', { name: /Ver tarifas$/ });

    const orden = page.getByRole('radiogroup', { name: 'Ordenar vuelos' });
    await orden.getByRole('radio', { name: /^Más barato/ }).click();
    await expect(orden.getByRole('radio', { name: /^Más barato/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(filas.first()).toContainText('1 escala');
    await orden.getByRole('radio', { name: /^Más rápido/ }).click();
    await expect(filas.first()).toContainText('Directo');

    await page.getByRole('radio', { name: /^Directo/ }).check();
    await expect(page.getByText('1 vuelo encontrado')).toBeVisible();
    await expect(filas).toHaveCount(1);
    await expect(filas.first()).toContainText('Directo');
    await page.getByRole('radio', { name: /^Cualquiera/ }).check();
    await expect(page.getByText('2 vuelos encontrados')).toBeVisible();

    const porSalida = page.getByRole('button', { name: 'Por hora de salida' });
    await porSalida.click();
    await expect(porSalida).toHaveAttribute('aria-pressed', 'true');
  });

  test('VUE-03 multidestino: cada tramo empieza donde llegó el anterior y los errores son por tramo', async ({
    page,
  }) => {
    await page.goto('/cotizaciones');
    await page.getByText('Multidestino', { exact: true }).click();
    const origen = page.getByRole('combobox', { name: 'Origen', exact: true });
    const destino = page.getByRole('combobox', { name: 'Destino', exact: true });
    const fecha = page.getByRole('button', { name: /^Fecha: / });
    const elegir = async (combo: Locator, texto: string, opcion: RegExp) => {
      await combo.click();
      await combo.fill(texto);
      await page.getByRole('option', { name: opcion }).first().click();
    };
    const buscar = page.getByRole('button', { name: 'Buscar', exact: true });

    await elegir(origen.nth(0), 'BOG', /^Bogot[aá] \(BOG\)/);
    await elegir(destino.nth(0), 'MDE', /\(MDE\)/);
    await fecha.nth(0).click();
    await elegirDias(page, fechaEn(70));
    await expect(origen.nth(1), 'el tramo 2 sale de donde llegó el 1').toHaveValue(/MDE/);

    await elegir(destino.nth(1), 'MDE', /\(MDE\)/);
    await fecha.nth(1).click();
    await elegirDias(page, fechaEn(75));
    await buscar.click();
    await expect(page.getByText('El tramo 2 tiene el mismo origen y destino.')).toBeVisible();

    // El calendario del tramo 2 no ofrece días antes del 1; mover el 1 después del 2 sí se puede.
    await elegir(destino.nth(1), 'CTG', /\(CTG\)/);
    await fecha.nth(0).click();
    await elegirDias(page, fechaEn(80));
    await buscar.click();
    await expect(page.getByText('El tramo 2 no puede salir antes que el tramo 1.')).toBeVisible();
    await fecha.nth(0).click();
    await elegirDias(page, fechaEn(70));

    await page.getByRole('button', { name: 'Agregar tramo' }).click();
    await expect(origen.nth(2), 'el tramo 3 sale de donde llegó el 2').toHaveValue(/CTG/);
    await page.getByRole('button', { name: 'Quitar el tramo 3' }).click();

    await buscar.click();
    await expect(page.getByText(/^\d+ vuelos? encontrados?$/)).toBeVisible({ timeout: 45_000 });
  });
});

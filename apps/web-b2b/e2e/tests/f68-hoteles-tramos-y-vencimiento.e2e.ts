import { expect, test, type Page } from '@playwright/test';
import { storageStateFile } from '../support/auth';
import { elegirDias, fechaEn, prepararRedParaVender } from '../support/venta';

/**
 * Tanda 42 en el navegador (docs/qa/01 §5 HOT), con el proveedor de hoteles FALSO del stack E2E:
 *
 * - HOT-06: Cartagena tiene 105 hoteles, más que un tramo (100). La lista se pinta de a 20 con
 *   «Mostrar 20 más», «Ver más hoteles» consulta los 5 que faltan, el orden por precio pone primero
 *   al más barato (FK-101) o al más caro (FK-102), el filtro de estrellas deja sólo esa categoría y
 *   la vista «Mapa» lleva a cada ubicación. La sesión de tramos vencida (`SEARCH_PAGING_EXPIRED`)
 *   vive en la memoria del API y no se puede vencer desde afuera: la cubren hotel-paging.test.ts y
 *   hotel-results-pager.render.test.ts.
 * - HOT-07: con el reloj del navegador adelantado, el aviso de los 20 minutos y el de las tarifas
 *   vencidas a los 27; la tarifa elegida sigue en el checkout a los 50 minutos y a los 61 ya no.
 */
test.skip(process.env['E2E_REAL'] === '1', 'el proveedor falso sólo vive en el stack E2E');
test.use({ storageState: storageStateFile('vendedorA') });

async function buscar(page: Page, ciudad: RegExp, texto: string, dias: number): Promise<void> {
  await page.goto('/hoteles');
  await page.getByRole('combobox', { name: 'Destino' }).fill(texto);
  await page.getByRole('option', { name: ciudad }).first().click();
  await page.getByRole('button', { name: /^Entrada/ }).click();
  await elegirDias(page, fechaEn(dias), fechaEn(dias + 2));
  await page.getByRole('button', { name: 'Buscar hoteles' }).click();
  await expect(page.getByRole('heading', { name: /hoteles? con disponibilidad/ })).toBeVisible({
    timeout: 60_000,
  });
}

const tarjetas = (page: Page) => page.locator('article');
const titulo = (page: Page) => page.getByRole('heading', { name: /hoteles? con disponibilidad/ });

test.describe('hoteles: tramos y vencimientos', { tag: '@desktop' }, () => {
  test.setTimeout(240_000);

  test.beforeAll(async () => {
    await prepararRedParaVender();
  });

  test('HOT-06 de a 20, «Ver más hoteles», orden, filtro de estrellas y mapa', async ({ page }) => {
    await buscar(page, /^Cartagena/, 'Cartagena', 74);
    await expect(titulo(page)).toContainText('100 hoteles');
    await expect(tarjetas(page)).toHaveCount(20);
    await expect(page.getByText('Consultamos 100 de 105 hoteles', { exact: false })).toBeVisible();

    await page.getByRole('button', { name: /^Mostrar 20 más/ }).click();
    await expect(tarjetas(page)).toHaveCount(40);

    const orden = page.getByRole('combobox', { name: 'Ordenar por' });
    await orden.selectOption('precio-asc');
    await expect(tarjetas(page).first()).toContainText('Hotel Relleno 101');
    await orden.selectOption('precio-desc');
    await expect(tarjetas(page).first()).toContainText('Hotel Relleno 102');
    await orden.selectOption('recomendados');

    // Filtro de 5 estrellas: uno de cada cinco del catálogo, según cuáles trajo el primer tramo.
    await page
      .getByRole('group', { name: 'Estrellas' })
      .getByRole('checkbox', { name: /^5/ })
      .check();
    await expect(titulo(page)).toContainText(/\d+ de 100 hoteles/);
    const cinco = Number(/(\d+) de 100/.exec((await titulo(page).textContent()) ?? '')?.[1]);
    expect(cinco).toBeGreaterThan(10);
    await expect(tarjetas(page)).toHaveCount(Math.min(cinco, 20));
    await expect(tarjetas(page).filter({ hasText: /Hotel Relleno 1(01|02|03|04)\b/ })).toHaveCount(
      0,
    );
    await page.getByRole('list', { name: 'Filtros puestos' }).getByRole('button').first().click();
    await expect(titulo(page)).toContainText('100 hoteles');

    await page
      .getByRole('group', { name: 'Cómo ver los resultados' })
      .getByRole('button', { name: 'Mapa' })
      .click();
    const enMapa = page.getByRole('link', { name: /^Ver en el mapa/ });
    await expect(enMapa.first()).toBeVisible();
    await expect(enMapa.first()).toHaveAttribute('href', /10\.\d+.*-75\.\d+/);
    await page
      .getByRole('group', { name: 'Cómo ver los resultados' })
      .getByRole('button', { name: 'Lista' })
      .click();

    const mas20 = page.getByRole('button', { name: /^Mostrar \d+ más/ });
    while (await mas20.isVisible()) await mas20.click();
    await expect(tarjetas(page)).toHaveCount(100);
    await page.getByRole('button', { name: 'Ver más hoteles' }).click();
    await expect(titulo(page)).toContainText('105 hoteles', { timeout: 60_000 });
    await expect(page.getByText('Consultamos los 105 hoteles', { exact: false })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Ver más hoteles' })).toHaveCount(0);
  });

  test('HOT-07 aviso a los 20 minutos y tarifas vencidas a los 27', async ({ page }) => {
    await page.clock.install();
    await buscar(page, /^Medellín/, 'Medellín', 76);
    await expect(page.getByRole('timer')).toContainText(/Tarifas vigentes por 2\d:\d\d/);

    await page.clock.fastForward('20:30');
    await expect(
      page.getByText('Quedan menos de 7 minutos para reservar estas tarifas.'),
    ).toBeVisible();

    await page.clock.fastForward('07:00');
    await expect(page.getByText('Las tarifas vencieron.')).toBeVisible();
    await expect(page.getByRole('timer')).toHaveCount(0);
  });

  test('HOT-07 la tarifa elegida se guarda 60 minutos', async ({ page }) => {
    await buscar(page, /^Medellín/, 'Medellín', 78);
    const tarjeta = tarjetas(page).filter({ hasText: 'Hotel Falso Estable' });
    const ver = tarjeta.getByRole('button', { name: /^Ver habitaciones de/ });
    if (await ver.isVisible()) await ver.click();
    await tarjeta
      .getByRole('list', { name: 'Tarifas de Habitación estándar' })
      .getByRole('button', { name: /^Reservar/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\/hoteles\/checkout/, { timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'Continuar con los huéspedes' })).toBeVisible({
      timeout: 30_000,
    });

    const envejecer = (minutos: number) =>
      page.evaluate((ms) => {
        for (const key of Object.keys(localStorage)) {
          if (!key.startsWith('hoteles:tarifas')) continue;
          const entries = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<
            string,
            { savedAt: number }
          >;
          for (const e of Object.values(entries)) e.savedAt -= ms;
          localStorage.setItem(key, JSON.stringify(entries));
        }
      }, minutos * 60_000);

    await envejecer(50);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Continuar con los huéspedes' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText('No encontramos la tarifa elegida.')).toHaveCount(0);

    await envejecer(11);
    await page.reload();
    await expect(page.getByText('No encontramos la tarifa elegida.')).toBeVisible();
  });
});

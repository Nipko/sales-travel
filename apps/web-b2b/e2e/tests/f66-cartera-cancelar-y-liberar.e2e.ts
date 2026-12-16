import { expect, test, type Page } from '@playwright/test';
import { como, sql } from '../api/support/cliente';
import { storageStateFile } from '../support/auth';
import { prepararRedParaVender } from '../support/venta';
import { reservaDeVueloFalso } from '../support/vuelo-falso';

/**
 * Tanda 41 en el navegador (docs/qa/01 §5 CAR): CAR-11, «Cancelar y liberar» una reserva retenida
 * desde Cartera B2B, con el vuelo falso. «Reservas retenidas» lista las órdenes pendientes de emitir
 * que retienen saldo: la reserva se retiene y se deja pendiente, como una real a la espera de la
 * emisión. Desde lote 10 `POST /portfolios/hold-booking` no retiene una reserva de la cuenta de
 * pruebas (el vuelo falso lo es), así que la retención se toma directo con `wallet_hold_retain`, la
 * misma función de la base, con el tenant y el vendedor de la orden.
 *
 * - QA-H-72: la lista salía siempre vacía porque `GET /orders` mandaba el total como texto.
 * - QA-H-73: la tarjeta decía «Pasajeros» en vez de los nombres de un vuelo.
 * - El proveedor confirma la cancelación: el aviso lo dice y el saldo vuelve.
 * - El proveedor no contesta (apellido NOCANCELA): «No pudimos confirmar cómo quedó la reserva…» y
 *   el saldo sigue retenido.
 */
test.skip(process.env['E2E_REAL'] === '1', 'el proveedor falso sólo vive en el stack E2E');
// Cancelar y liberar es de quien administra la agencia (lib/wallet-access).
test.use({ storageState: storageStateFile('adminA') });

async function retenida(apellido: string): Promise<{ id: string; numero: number }> {
  const api = await como('vendedorA');
  const id = (await reservaDeVueloFalso(api, apellido))!;
  // Una sola sentencia: el contexto (local a su transacción) se fija en la subconsulta, que no se
  // aplana por llevar funciones volátiles, antes de que corra la retención.
  const [hold] = await sql<{ hold_status: string }>(
    `SELECT r.hold_status
       FROM (SELECT o.id, o.user_id,
                    set_config('app.current_tenant_id', o.tenant_id::text, true) AS t,
                    set_config('app.current_user_id', o.user_id::text, true) AS u
               FROM orders o WHERE o.id = $1) s
       CROSS JOIN LATERAL wallet_hold_retain(s.id, s.user_id) r`,
    [id],
  );
  expect(hold?.hold_status).toBe('captured');
  const [o] = await sql<{ order_number: number }>(
    `UPDATE orders SET status = 'pending' WHERE id = $1 RETURNING order_number`,
    [id],
  );
  // QA-H-72: el total salía como texto y la Cartera descartaba la orden de «Reservas retenidas».
  const lista = await api.get<{ orders: { id: string; totalAmount: unknown }[] }>('/orders');
  expect(typeof lista.body.orders.find((x) => x.id === id)?.totalAmount).toBe('number');
  return { id, numero: Number(o!.order_number) };
}

async function saldoCop(): Promise<number> {
  const [w] = await sql<{ saldo: string }>(
    `SELECT p.balance_minor::text AS saldo
       FROM agency_portfolios p JOIN tenants t ON t.id = p.tenant_id
      WHERE t.slug = 'e2e-agencia-a' AND p.currency = 'COP'`,
  );
  return Number(w?.saldo);
}

async function cancelarYLiberar(page: Page, numero: number): Promise<void> {
  await page.goto('/carteras');
  await page.getByRole('tab', { name: 'Reservas retenidas' }).click();
  const fila = page
    .locator('li, tr, article')
    .filter({ hasText: `#${String(numero)}` })
    .first();
  await expect(fila).toBeVisible({ timeout: 30_000 });
  // QA-H-73: antes decía «Pasajeros» en vez de los nombres de un vuelo.
  await expect(fila).toContainText('Prueba ');
  await fila.getByRole('button', { name: 'Cancelar y liberar' }).click();
  await page
    .getByRole('alertdialog')
    .or(page.getByRole('dialog', { name: 'Cancelar la reserva y liberar el saldo' }))
    .getByRole('button', { name: 'Cancelar y liberar' })
    .click();
}

test.describe('Cartera B2B · cancelar y liberar', { tag: '@desktop' }, () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    await prepararRedParaVender();
  });

  test('CAR-11 con la cancelación confirmada, el saldo vuelve', async ({ page }) => {
    const antes = await saldoCop();
    const { id, numero } = await retenida('Liberar');
    expect(await saldoCop(), 'retiene').toBeLessThan(antes);
    await cancelarYLiberar(page, numero);
    await expect(
      page.getByText('Cancelación confirmada por el proveedor y saldo retenido liberado.'),
    ).toBeVisible({ timeout: 30_000 });
    await expect.poll(saldoCop, { timeout: 20_000 }).toBe(antes);
    const [o] = await sql<{ status: string }>('SELECT status FROM orders WHERE id = $1', [id]);
    expect(o?.status).toBe('cancelled');
  });

  test('CAR-11 si el proveedor no contesta, avisa revisar y no libera', async ({ page }) => {
    const { numero } = await retenida('NoCancela');
    const retenido = await saldoCop();
    await cancelarYLiberar(page, numero);
    await expect(page.getByText('No pudimos confirmar cómo quedó la reserva.')).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      page.getByText(/Revisa la reserva en Mis Reservas antes de reintentar\.$/),
    ).toBeVisible();
    expect(await saldoCop(), 'el saldo sigue retenido').toBe(retenido);
  });
});

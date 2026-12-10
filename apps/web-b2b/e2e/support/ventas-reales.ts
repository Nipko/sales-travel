import { expect } from '@playwright/test';
import { sql } from '../api/support/cliente';

/**
 * Ventas confirmadas REALES de un vendedor, para las pruebas de Reportes e Inicio (TRV-20, INI-05).
 *
 * Se clonan de su última orden en cualquier estado, una por moneda, y se les quita la marca de prueba
 * (`selected_offer.provider.environment`): los reportes no cuentan las reservas de la cuenta de
 * pruebas del proveedor (CAMP-09), y en el stack E2E todo lo que se reserva sale del proveedor falso,
 * que cotiza como cuenta de pruebas. Sin esto, Reportes quedaba vacío y las pruebas sin dato.
 *
 * No se supone que exista una venta confirmada: en una base que no se resetea (la Mac, docs/qa/02)
 * otras pruebas las cancelan todas.
 */
export async function sembrarVentasReales(
  email: string,
  monedas: readonly string[],
): Promise<string[]> {
  const cols = await sql<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'orders' AND is_generated = 'NEVER'
        AND column_name NOT IN ('id', 'order_number', 'currency', 'status', 'create_request_key',
                                'provider_booking_ref', 'created_at', 'updated_at')
      ORDER BY ordinal_position`,
  );
  const destino = cols.map((c) => `"${c.column_name}"`).join(', ');
  const origen = cols
    .map((c) =>
      c.column_name === 'selected_offer'
        ? `"selected_offer" #- '{provider,environment}'`
        : `"${c.column_name}"`,
    )
    .join(', ');
  const valores = monedas.map((_, i) => `(${i + 1}, $${i + 2}::text)`).join(', ');
  const filas = await sql<{ id: string }>(
    `WITH base AS (
       SELECT * FROM orders
        WHERE user_id = (SELECT id FROM users WHERE email = $1)
        ORDER BY created_at DESC LIMIT 1
     )
     INSERT INTO orders (${destino}, order_number, currency, status, created_at, updated_at)
     SELECT ${origen},
            (SELECT coalesce(max(order_number), 0) FROM orders WHERE tenant_id = base.tenant_id)
              + m.n,
            m.moneda, 'confirmed', now(), now()
       FROM base CROSS JOIN (VALUES ${valores}) AS m(n, moneda)
     RETURNING id`,
    [email, ...monedas],
  );
  expect(filas, `hay una orden de ${email} para clonar en ${monedas.join(' y ')}`).toHaveLength(
    monedas.length,
  );
  return filas.map((f) => f.id);
}

/** Borra las ventas sembradas por {@link sembrarVentasReales}. */
export async function borrarVentas(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await sql('DELETE FROM orders WHERE id = ANY($1::uuid[])', [ids]).catch(() => []);
}

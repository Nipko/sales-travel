-- 0106_backfill_booked_quotations.sql
-- (CAMP-19, docs/qa/02-campana-2026-12.md)
--
-- Desde 0104 una cotización pasa a «reservada» cuando su orden se confirma (trigger
-- orders_book_quotation). Las órdenes confirmadas o emitidas ANTES de 0104 dejaron su cotización en
-- «borrador»: en Cotizaciones guardadas todo se veía como borrador aunque ya se hubiera reservado.
--
-- Mismo criterio que el trigger: sólo cotizaciones en borrador, enviada o aceptada, de una orden
-- confirmada o emitida del mismo tenant. El trigger de transiciones exige `app.quotation_booking`
-- para pasar a `booked`; se enciende sólo dentro de esta transacción. Idempotente.

SELECT set_config('app.quotation_booking', 'on', true);

UPDATE quotations q
   SET status = 'booked'
  FROM orders o
 WHERE o.quotation_id = q.id
   AND o.tenant_id = q.tenant_id
   AND o.status IN ('confirmed', 'ticketed')
   AND q.status IN ('draft', 'sent', 'accepted');

SELECT set_config('app.quotation_booking', 'off', true);

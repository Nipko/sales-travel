-- 0105_flight_order_lifecycle_check.sql
-- Conciliación automática de reservas de vuelo vencidas o atascadas (CAMP-08, docs/qa/02).
--
-- Una reserva de vuelo confirmada y sin emitir cuyo plazo de emisión venció, o cuya primera salida
-- ya pasó, seguía «Confirmada» para siempre: la aerolínea la cancela por su lado y sólo una
-- «Consultar estado» manual lo veía (y ni siquiera movía el estado de la orden). El barrido de
-- post-venta ahora la relee al proveedor —la misma lectura que «Consultar estado»— y refleja lo que
-- diga. Lo mismo con las órdenes que quedaron `pending` en creación con localizador.
--
-- `lifecycle_checked_at` es el candado y el ritmo de esa relectura: el barrido lo toma con un CAS
-- (NULL o más viejo que el intervalo de relectura pasa a la hora del barrido) ANTES de llamar al
-- proveedor. Dos corridas o dos réplicas a la vez no leen la misma reserva, y una reserva que el
-- proveedor no contesta no se relee cada 15 minutos: se vuelve a intentar al cumplirse el intervalo.
-- Lo escribe sólo el barrido; la lectura manual no lo toca.
--
-- Nada de esta migración nombra a un proveedor. Sin PII.

ALTER TABLE flight_order_tracking
  ADD COLUMN lifecycle_checked_at TIMESTAMPTZ;

COMMENT ON COLUMN flight_order_tracking.lifecycle_checked_at IS
  'Cuándo el barrido de post-venta tomó por última vez la relectura de esta reserva para conciliar su estado (plazo de emisión vencido, salida pasada o creación atascada). Candado y ritmo: se toma con CAS antes de llamar al proveedor, haya contestado o no. NULL: nunca. Ver db/migrations/0105.';

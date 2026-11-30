-- 0103_despegar_direct_reservations.sql
-- (QA-H-30; plan de pruebas TRV-08 y TRV-06; decisión del founder 2026-11-30, con QA-M-05)
--
-- Las rutas directas de Despegar (`/hotels/reservations/:id/*`: lectura, cancelación, cotización de
-- cancelación, salto de precio y pedidos especiales) reciben el id de reserva DE DESPEGAR y lo
-- mandaban al ACL sin mirar de quién era. Con la cuenta del consolidador compartida por su red, una
-- agencia podía leer o cancelar la reserva de otra adivinando el id.
--
-- Una reserva es de una agencia si es la reserva de una orden suya (`orders.provider_order_id`, el
-- flujo neutral que usa el panel) o si la hizo ella por el Book directo, que no abre orden. Esta
-- tabla anota lo segundo; el servicio responde 404 a lo que no es de ninguna de las dos.

CREATE TABLE despegar_direct_reservations (
  -- Id de Despegar: único entre todos los tenants (una reserva no es de dos agencias).
  reservation_id  TEXT         PRIMARY KEY CHECK (btrim(reservation_id) <> '' AND char_length(reservation_id) <= 128),
  tenant_id       UUID         NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  created_by      UUID         REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX idx_despegar_direct_reservations_tenant ON despegar_direct_reservations (tenant_id);

-- RLS forzada por tenant, igual que orders y hotel_order_tracking (0021, 0042).
ALTER TABLE despegar_direct_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE despegar_direct_reservations FORCE  ROW LEVEL SECURITY;

CREATE POLICY despegar_direct_reservations_tenant_isolation ON despegar_direct_reservations
  USING       (tenant_id::text = current_setting('app.current_tenant_id', true))
  WITH CHECK  (tenant_id::text = current_setting('app.current_tenant_id', true));

-- Sólo se anota: una fila no se reescribe ni se borra desde el API.
REVOKE UPDATE, DELETE, TRUNCATE ON despegar_direct_reservations FROM app_user;

COMMENT ON TABLE despegar_direct_reservations IS
  'Reservas de Despegar hechas por el Book directo (sin orden) y la agencia dueña. Las rutas /hotels/reservations/:id sólo atienden reservas de una orden del tenant o de esta tabla. Ver db/migrations/0103 (QA-H-30).';

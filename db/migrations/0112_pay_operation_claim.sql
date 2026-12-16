-- Un solo pago en curso por orden (CAMP-105).
--
-- El pago de LATAM (efectivo, GOV o tarjeta) se registra primero como una operación `pending`
-- mientras se llama al proveedor, y se cierra con lo que contestó. Sin este índice, dos pestañas (o
-- dos clics) abrían dos pagos a la vez y la reserva se cobraba dos veces. Mismo patrón que la
-- cancelación (0037).

CREATE UNIQUE INDEX uq_order_operations_pending_pay
  ON order_operations (tenant_id, order_id)
  WHERE type = 'pay' AND status = 'pending';

COMMENT ON INDEX uq_order_operations_pending_pay IS
  'Un solo pago en curso por orden: el segundo intento recibe 409 (CAMP-105).';

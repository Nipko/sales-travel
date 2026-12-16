-- 0104_quotation_status_flow.sql
-- (QA-M-04; plan de pruebas COT-03; decisión del founder 2026-11-30)
--
-- Hasta acá una cotización pasaba de cualquier estado a cualquier otro (una cancelada volvía a
-- «enviada», una vencida a «aceptada»). El founder fijó el flujo con reapertura:
--
--   borrador → enviada → aceptada | rechazada
--   enviada  → vencida
--   borrador | enviada | aceptada → cancelada
--   vencida | rechazada | cancelada → borrador   (re-cotizar)
--   borrador | enviada | aceptada → reservada    (sólo el sistema, al confirmarse su reserva)
--   reservada: final
--
-- Dos estados nuevos: `rejected` (el cliente dijo que no) y `booked` (se convirtió en reserva). El
-- API valida lo mismo y responde 409 con las transiciones válidas; el trigger es la red de abajo.

ALTER TABLE quotations DROP CONSTRAINT quotations_status_check;
ALTER TABLE quotations ADD CONSTRAINT quotations_status_check
  CHECK (status IN ('draft', 'sent', 'accepted', 'rejected', 'expired', 'cancelled', 'booked'));

CREATE FUNCTION quotation_status_allowed(p_from TEXT, p_to TEXT) RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE AS $$
  SELECT p_from = p_to OR (p_from, p_to) IN (
    ('draft', 'sent'), ('draft', 'cancelled'), ('draft', 'booked'),
    ('sent', 'accepted'), ('sent', 'rejected'), ('sent', 'expired'), ('sent', 'cancelled'),
    ('sent', 'booked'),
    ('accepted', 'cancelled'), ('accepted', 'booked'),
    ('expired', 'draft'), ('rejected', 'draft'), ('cancelled', 'draft')
  );
$$;

CREATE FUNCTION quotations_status_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT quotation_status_allowed(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'cotización %: no se pasa de % a %', OLD.id, OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'booked' AND current_setting('app.quotation_booking', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'cotización %: sólo una reserva confirmada la pasa a reservada', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER quotations_status_transition
  BEFORE UPDATE OF status ON quotations
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION quotations_status_transition();

-- La orden confirmada pasa su cotización a reservada. Corre con los permisos del dueño de la función
-- para no depender de la RLS de quien confirma (un job, la conciliación): filtra por el tenant de
-- la orden, así que nunca toca la cotización de otro.
CREATE FUNCTION orders_book_quotation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM set_config('app.quotation_booking', 'on', true);
  UPDATE quotations
     SET status = 'booked'
   WHERE id = NEW.quotation_id
     AND tenant_id = NEW.tenant_id
     AND status IN ('draft', 'sent', 'accepted');
  PERFORM set_config('app.quotation_booking', 'off', true);
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION orders_book_quotation() FROM PUBLIC;

CREATE TRIGGER orders_book_quotation
  AFTER INSERT OR UPDATE OF status ON orders
  FOR EACH ROW
  WHEN (NEW.quotation_id IS NOT NULL AND NEW.status IN ('confirmed', 'ticketed'))
  EXECUTE FUNCTION orders_book_quotation();

COMMENT ON FUNCTION quotation_status_allowed(TEXT, TEXT) IS
  'Transiciones de estado de una cotización (QA-M-04, db/migrations/0104). El API (quotation-status.ts) usa la misma tabla.';

-- 0115_pqr_requests.sql
-- Peticiones, quejas y reclamos (PQR) con número de radicado.
--
-- Qué resuelve: quien vende por medios electrónicos tiene que dejar constancia de cada PQR con un
-- número de radicado, la fecha y la hora, y un mecanismo para seguirla (Ley 1480 de 2011, art. 50,
-- lit. g). Hasta ahora sólo había un correo de contacto. El formulario es público (`/pqr`); la
-- atiende el superadmin en Plataforma → PQR.
--
-- Cómo se protege. Son datos personales de cualquiera, sin nodo: no llevan tenant_id porque no son
-- de una agencia sino del operador de la plataforma. Las dos tablas las lee sólo el superadmin
-- (is_platform_superadmin(), 0075). El público entra por dos funciones SECURITY DEFINER acotadas:
--   - file_pqr(): radica una y devuelve su fecha. Tope de 10 por correo en 24 horas: la
--     confirmación sale por correo y sin tope serviría para llenarle el buzón a otra persona.
--   - pqr_status(): el estado y las respuestas de UNA, con el radicado Y el correo juntos. El
--     radicado lleva 8 caracteres al azar: con un consecutivo, quien conoce el correo de alguien
--     podría probar números hasta leer lo que se le respondió.
--
-- Lo radicado no se reescribe: app_user sólo puede cambiar `status` y `answered_at`, no hay DELETE y
-- la historia (pqr_events) sólo se agrega.
--
-- El plazo (`due_on`) lo calcula la API en días hábiles de Colombia (apps/api/src/pqr/business-days.ts)
-- con la misma hora que queda en `received_at`: la de la transacción.

-- ============================================================================
-- 1. Las tablas
-- ============================================================================
CREATE TABLE pqr_requests (
  id               UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  radicado         TEXT          NOT NULL UNIQUE
                                 CHECK (radicado ~ '^PQR-[0-9]{4}-[2-9A-HJ-NP-Z]{8}$'),
  kind             TEXT          NOT NULL
                                 CHECK (kind IN ('petition', 'complaint', 'claim', 'data_query', 'data_claim')),
  status           TEXT          NOT NULL DEFAULT 'received'
                                 CHECK (status IN ('received', 'in_progress', 'answered')),
  person_name      VARCHAR(120)  NOT NULL CHECK (btrim(person_name) <> ''),
  person_email     VARCHAR(254)  NOT NULL CHECK (person_email = lower(person_email)),
  person_phone     VARCHAR(40)   NULL,
  agency_name      VARCHAR(160)  NULL,
  booking_ref      VARCHAR(60)   NULL,
  description      VARCHAR(4000) NOT NULL CHECK (btrim(description) <> ''),
  -- Qué texto de autorización de datos aceptó (Ley 1581 de 2012, art. 9). La fecha es received_at.
  consent_version  VARCHAR(40)   NOT NULL,
  received_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  due_on           DATE          NOT NULL,
  -- La primera respuesta: es la que cuenta para el plazo.
  answered_at      TIMESTAMPTZ   NULL,
  CONSTRAINT pqr_requests_answered CHECK ((status = 'answered') = (answered_at IS NOT NULL))
);

COMMENT ON TABLE pqr_requests IS
  'PQR radicadas en el formulario público. Datos personales: sólo las lee el superadmin; el público entra por file_pqr() y pqr_status(). Ver db/migrations/0115.';

CREATE INDEX pqr_requests_open_idx     ON pqr_requests (due_on, received_at) WHERE status <> 'answered';
CREATE INDEX pqr_requests_answered_idx ON pqr_requests (answered_at DESC)    WHERE status = 'answered';
CREATE INDEX pqr_requests_email_idx    ON pqr_requests (person_email, received_at DESC);

CREATE TABLE pqr_events (
  id             UUID           PRIMARY KEY DEFAULT uuid_generate_v4(),
  pqr_id         UUID           NOT NULL REFERENCES pqr_requests(id),
  kind           TEXT           NOT NULL
                                CHECK (kind IN ('received', 'in_progress', 'answer', 'email_sent', 'email_failed')),
  -- Sólo la respuesta lleva texto.
  body           VARCHAR(8000)  NULL,
  actor_user_id  UUID           NULL REFERENCES users(id),
  created_at     TIMESTAMPTZ    NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pqr_events_body CHECK ((kind = 'answer') = (body IS NOT NULL))
);

COMMENT ON TABLE pqr_events IS
  'La historia de cada PQR, sólo se agrega: radicada, en trámite, respuestas y si el correo de cada respuesta salió. Ver db/migrations/0115.';

CREATE INDEX pqr_events_pqr_idx ON pqr_events (pqr_id, created_at);

-- ============================================================================
-- 2. Quién lee y quién escribe: sólo el superadmin
-- ============================================================================
ALTER TABLE pqr_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE pqr_requests FORCE  ROW LEVEL SECURITY;
ALTER TABLE pqr_events   ENABLE ROW LEVEL SECURITY;
ALTER TABLE pqr_events   FORCE  ROW LEVEL SECURITY;

CREATE POLICY pqr_requests_superadmin_read ON pqr_requests
  FOR SELECT USING (public.is_platform_superadmin());
CREATE POLICY pqr_requests_superadmin_update ON pqr_requests
  FOR UPDATE USING (public.is_platform_superadmin()) WITH CHECK (public.is_platform_superadmin());

CREATE POLICY pqr_events_superadmin_read ON pqr_events
  FOR SELECT USING (public.is_platform_superadmin());
-- Y firmada por quien actúa: nadie responde a nombre de otro.
CREATE POLICY pqr_events_superadmin_insert ON pqr_events
  FOR INSERT WITH CHECK (
    public.is_platform_superadmin()
    AND actor_user_id::text = current_setting('app.current_user_id', true)
  );

REVOKE ALL ON pqr_requests, pqr_events FROM app_user;
GRANT SELECT ON pqr_requests TO app_user;
GRANT UPDATE (status, answered_at) ON pqr_requests TO app_user;
GRANT SELECT, INSERT ON pqr_events TO app_user;

-- ============================================================================
-- 3. El público radica
-- ============================================================================
-- Sin filas = ese correo ya radicó 10 en las últimas 24 horas. El candado por correo hace que dos
-- pedidos a la vez no pasen los dos el tope.
CREATE FUNCTION file_pqr(
  p_radicado        TEXT,
  p_kind            TEXT,
  p_person_name     TEXT,
  p_person_email    TEXT,
  p_person_phone    TEXT,
  p_agency_name     TEXT,
  p_booking_ref     TEXT,
  p_description     TEXT,
  p_consent_version TEXT,
  p_due_on          DATE
)
RETURNS TABLE (id UUID, received_at TIMESTAMPTZ)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_email    TEXT := lower(btrim(p_person_email));
  v_id       UUID;
  v_received TIMESTAMPTZ;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('pqr:' || v_email, 0));
  IF (SELECT count(*) FROM public.pqr_requests r
       WHERE r.person_email = v_email AND r.received_at > now() - interval '24 hours') >= 10 THEN
    RETURN;
  END IF;

  INSERT INTO public.pqr_requests AS r
    (radicado, kind, person_name, person_email, person_phone, agency_name, booking_ref,
     description, consent_version, due_on)
  VALUES
    (p_radicado, p_kind, p_person_name, v_email, p_person_phone, p_agency_name, p_booking_ref,
     p_description, p_consent_version, p_due_on)
  RETURNING r.id, r.received_at INTO v_id, v_received;

  INSERT INTO public.pqr_events (pqr_id, kind) VALUES (v_id, 'received');

  RETURN QUERY SELECT v_id, v_received;
END;
$$;

COMMENT ON FUNCTION file_pqr(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, DATE) IS
  'Radica una PQR desde el formulario público y devuelve su id y su fecha. Sin filas si ese correo ya radicó 10 en 24 horas. Ver db/migrations/0115.';

REVOKE ALL ON FUNCTION file_pqr(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION file_pqr(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, DATE) TO app_user;

-- ============================================================================
-- 4. El público la sigue
-- ============================================================================
-- Ni el nombre, ni el teléfono, ni lo que escribió: sólo en qué va y qué se le respondió.
CREATE FUNCTION pqr_status(p_radicado TEXT, p_person_email TEXT)
RETURNS TABLE (
  radicado    TEXT,
  kind        TEXT,
  status      TEXT,
  received_at TIMESTAMPTZ,
  due_on      DATE,
  answers     JSONB
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT r.radicado, r.kind, r.status, r.received_at, r.due_on,
         coalesce((SELECT jsonb_agg(jsonb_build_object('body', e.body, 'at', e.created_at)
                                    ORDER BY e.created_at)
                     FROM public.pqr_events e
                    WHERE e.pqr_id = r.id AND e.kind = 'answer'), '[]'::jsonb)
    FROM public.pqr_requests r
   WHERE r.radicado = upper(btrim(p_radicado))
     AND r.person_email = lower(btrim(p_person_email));
$$;

COMMENT ON FUNCTION pqr_status(TEXT, TEXT) IS
  'El estado y las respuestas de una PQR, para quien tiene su radicado y el correo con que la radicó. Ver db/migrations/0115.';

REVOKE ALL ON FUNCTION pqr_status(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pqr_status(TEXT, TEXT) TO app_user;

-- 0114_wallet_self_credit_and_deposit_reference.sql
--
-- Dos agujeros de las carteras por los que se acreditaba saldo sin un segundo par de ojos.
--
-- 1. Quien tiene membership activa en el nodo dueño de la cartera no le acredita saldo. Los cuatro
--    ojos de 0109 sólo impedían que quien INFORMÓ un depósito lo resolviera; pero un usuario con
--    membership en la agencia y en quien la financia (admin de los dos) se registraba un
--    DEPOSIT_PAYMENT o un ajuste positivo directamente (`POST .../deposits | /adjustments`) o
--    aprobaba el depósito que informó un compañero de su agencia, y se acreditaba saldo solo. Ahora
--    la guarda de portfolio_transactions lo rechaza: nueva regla `portfolio_self_credit` (42501,
--    403 en la API). Un ajuste negativo sigue permitido: registra lo que la agencia debe, no le da
--    nada. El superadmin sin membership en ese nodo sigue pudiendo; la cartera de la plataforma
--    queda fuera: la gestiona sólo su superadmin y no tiene a nadie más arriba.
--
-- 2. La misma transferencia no se acredita dos veces. Una agencia podía informar dos veces el mismo
--    depósito (otra Idempotency-Key, otro usuario) y quien la financia aprobar los dos. Ahora un
--    depósito informado no nace si en el mismo nodo y moneda hay otro pendiente o aprobado con la
--    misma referencia (sin mayúsculas ni espacios en los bordes), y no se aprueba si ya hay otro
--    aprobado con ella. Regla `deposit_report_duplicate_reference` (STW01, 409).
--
--    Por qué un trigger y no un índice único: `reference` es texto libre que escribe la agencia
--    desde 0052, y en las bases de QA (y quizá en producción) puede haber ya dos informes vivos con
--    la misma referencia. Un CREATE UNIQUE INDEX fallaría al migrar, o habría que reescribir
--    informes ya resueltos, que son inmutables (0052). Con el trigger los informes viejos quedan
--    como están, y si hay dos pendientes iguales se aprueba uno y el otro se rechaza: la aprobación
--    es donde se acredita, así que es donde hay que frenarlo. La concurrencia la serializa un
--    advisory lock por (nodo, moneda, referencia) dentro de la transacción; el índice parcial de
--    abajo sólo acelera la búsqueda.
--
-- Las funciones que se redefinen quedan idénticas salvo por lo que se dice; CREATE OR REPLACE
-- conserva dueño, permisos y comentario (que se reescribe donde cambia lo que hace).

-- ============================================================================
-- Las reglas nuevas
-- ============================================================================
CREATE OR REPLACE FUNCTION raise_portfolio_violation(p_rule TEXT, p_table TEXT, p_detail TEXT)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  msg    TEXT;
  advice TEXT;
  code   TEXT := 'STW01';
BEGIN
  msg := CASE p_rule
    WHEN 'portfolio_identity_immutable' THEN
      'la moneda y el nodo de una cartera no cambian: para operar en otra moneda se habilita otra cartera'
    WHEN 'portfolio_financier_required' THEN
      'sólo quien financia al nodo puede fijar el cupo o el estado de su cartera y registrarle depósitos o ajustes'
    WHEN 'deposit_report_born_pending' THEN
      'un depósito informado nace pendiente: lo aprueba o lo rechaza quien financia a la agencia'
    WHEN 'deposit_report_not_pending' THEN
      'el depósito informado ya fue resuelto: se aprueba o se rechaza una sola vez'
    WHEN 'deposit_report_transition' THEN
      'un depósito informado sólo pasa de pendiente a aprobado o a rechazado'
    WHEN 'deposit_report_immutable' THEN
      'lo que informó la agencia no se modifica: si está mal, se rechaza y la agencia lo informa de nuevo'
    WHEN 'deposit_report_resolver' THEN
      'quien resuelve un depósito informado tiene que ser el usuario que actúa'
    WHEN 'portfolio_entry_author' THEN
      'un depósito o un ajuste de cartera lo firma el usuario que actúa'
    WHEN 'deposit_report_ledger_entry' THEN
      'la aprobación tiene que apuntar al depósito que acreditó ese monto en esa cartera'
    WHEN 'deposit_report_self_resolution' THEN
      'quien informó un depósito no lo resuelve: lo aprueba o lo rechaza otra persona'
    WHEN 'portfolio_self_credit' THEN
      'quien tiene acceso al nodo no le acredita saldo a su cartera: lo hace otra persona de quien lo financia'
    WHEN 'deposit_report_duplicate_reference' THEN
      'ya hay un depósito informado con esa referencia en esa moneda, pendiente o aprobado'
    ELSE 'la operación viola las reglas de las carteras'
  END;
  advice := CASE
    WHEN p_rule = 'portfolio_identity_immutable' THEN
      'El saldo, el cupo y los movimientos de una cartera están en su moneda: para otra moneda, quien financia al nodo le abre otra cartera.'
    WHEN p_rule IN ('portfolio_financier_required', 'deposit_report_resolver', 'portfolio_entry_author') THEN
      'Quien financia a un nodo es su ancestro inmediato: Planetour (su superadmin) para lo que cuelga de la plataforma, el consolidador para sus agencias y la agencia para sus sub-agencias; el superadmin, a todos. La operación corre con app.current_user_id del usuario que actúa y app.current_tenant_id del dueño de la cartera.'
    WHEN p_rule = 'deposit_report_self_resolution' THEN
      'Cuatro ojos: el depósito lo verifica contra el banco otra persona de quien financia a la agencia (otro admin, o el superadmin de Planetour).'
    WHEN p_rule = 'portfolio_self_credit' THEN
      'Cuatro ojos: un DEPOSIT_PAYMENT o un MANUAL_ADJUSTMENT positivo lo registra alguien de quien financia al nodo sin membership activa en él (otro admin, o el superadmin de Planetour). Un ajuste negativo no acredita nada y sigue permitido.'
    WHEN p_rule = 'deposit_report_duplicate_reference' THEN
      'La misma transferencia no se acredita dos veces: si es otro depósito, se informa con su propia referencia; si el anterior estaba mal, quien financia lo rechaza y se informa de nuevo.'
    ELSE
      'Un depósito informado nace pendiente y quien financia a la agencia lo aprueba (con el DEPOSIT_PAYMENT que acredita ese monto en esa cartera) o lo rechaza (con motivo), una sola vez.'
  END;
  IF p_rule IN ('portfolio_financier_required', 'deposit_report_resolver', 'portfolio_entry_author',
                'portfolio_self_credit') THEN
    code := '42501';
  END IF;

  RAISE EXCEPTION USING
    ERRCODE    = code,
    CONSTRAINT = p_rule,
    TABLE      = p_table,
    MESSAGE    = msg,
    DETAIL     = p_detail,
    HINT       = advice;
END;
$$;

-- ============================================================================
-- 1. Nadie se acredita saldo a la cartera de un nodo en el que tiene acceso
-- ============================================================================
-- ¿El usuario de app.current_user_id tiene membership activa (cualquier rol) en el nodo dueño de la
-- cartera, y ese nodo no es la plataforma? SECURITY DEFINER para leer memberships sin depender de su
-- RLS (como can_finance_tenant); devuelve un booleano y nada más. Sin usuario en el request, false:
-- la guarda ya rechaza antes por can_finance_tenant.
CREATE FUNCTION portfolio_actor_is_owner_member(p_tenant_id UUID)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  actor_setting TEXT := current_setting('app.current_user_id', true);
BEGIN
  IF p_tenant_id IS NULL
     OR actor_setting IS NULL
     OR actor_setting !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.memberships m
      JOIN public.tenants t ON t.id = m.tenant_id
     WHERE m.user_id = actor_setting::uuid
       AND m.tenant_id = p_tenant_id
       AND m.status = 'active'
       AND t.tenant_type <> 'platform'
  );
END;
$$;

COMMENT ON FUNCTION portfolio_actor_is_owner_member(uuid) IS
  '¿El usuario de app.current_user_id tiene membership activa en el nodo (que no sea la plataforma)? Entonces no le acredita saldo a su cartera (regla portfolio_self_credit). Ver db/migrations/0114.';

REVOKE ALL ON FUNCTION portfolio_actor_is_owner_member(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION portfolio_actor_is_owner_member(uuid) TO app_user;

CREATE OR REPLACE FUNCTION portfolio_transactions_financier_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  wallet_tenant UUID;
BEGIN
  IF NEW.transaction_type NOT IN ('DEPOSIT_PAYMENT', 'MANUAL_ADJUSTMENT') THEN
    RETURN NEW;
  END IF;
  IF current_role_bypasses_rls() THEN
    RETURN NEW;
  END IF;

  -- Bajo la RLS de agency_portfolios: si la cartera no es del tenant del request, no se ve y la
  -- guarda falla cerrado (el WITH CHECK de portfolio_transactions también la rechazaría).
  SELECT tenant_id INTO wallet_tenant FROM agency_portfolios WHERE id = NEW.portfolio_id;
  IF wallet_tenant IS NOT NULL AND can_finance_tenant(wallet_tenant) THEN
    -- Quién y cuándo del asiento no se declaran: los firma el usuario que actúa (can_finance_tenant
    -- ya validó que es un UUID) con la hora de la base, como la resolución de un depósito informado.
    IF NEW.created_by IS DISTINCT FROM current_setting('app.current_user_id', true)::uuid THEN
      PERFORM raise_portfolio_violation(
        'portfolio_entry_author',
        'portfolio_transactions',
        format('asiento %s en la cartera %s (tenant %s): firmado por %s, actúa %s',
               NEW.transaction_type, NEW.portfolio_id, wallet_tenant, NEW.created_by,
               current_setting('app.current_user_id', true)));
    END IF;
    -- Financiar al nodo y ser parte de él a la vez es acreditarse saldo solo (0114).
    IF (NEW.transaction_type = 'DEPOSIT_PAYMENT' OR NEW.amount_minor > 0)
       AND portfolio_actor_is_owner_member(wallet_tenant) THEN
      PERFORM raise_portfolio_violation(
        'portfolio_self_credit',
        'portfolio_transactions',
        format('asiento %s de %s en la cartera %s (tenant %s): el usuario %s tiene membership en ese nodo',
               NEW.transaction_type, NEW.amount_minor, NEW.portfolio_id, wallet_tenant,
               current_setting('app.current_user_id', true)));
    END IF;
    NEW.created_at := now();
    RETURN NEW;
  END IF;

  PERFORM raise_portfolio_violation(
    'portfolio_financier_required',
    'portfolio_transactions',
    format('asiento %s en la cartera %s (tenant %s): usuario %s',
           NEW.transaction_type, NEW.portfolio_id, COALESCE(wallet_tenant::text, '?'),
           COALESCE(NULLIF(current_setting('app.current_user_id', true), ''), 'ninguno')));
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION portfolio_transactions_financier_guard() IS
  'Trigger de portfolio_transactions: un DEPOSIT_PAYMENT o un MANUAL_ADJUSTMENT exige ser quien financia al dueño de la cartera (can_finance_tenant) o un rol que se salta la RLS, va firmado por el usuario que actúa (created_by) y con la hora de la base (created_at); y si acredita (depósito o ajuste positivo), quien actúa no tiene membership activa en ese nodo (0114). 42501 portfolio_financier_required | portfolio_entry_author | portfolio_self_credit. Ver db/migrations/0052 y 0114.';

-- ============================================================================
-- 2. Una referencia, un depósito
-- ============================================================================
CREATE INDEX idx_portfolio_deposit_reports_reference
  ON portfolio_deposit_reports (tenant_id, currency, lower(btrim(reference)))
  WHERE status IN ('pending', 'approved');

-- SECURITY INVOKER: la búsqueda corre con la RLS de quien escribe, y los dos caminos (informar y
-- aprobar) corren con el tenant de la agencia dueña del informe, que ve todos los suyos.
CREATE FUNCTION portfolio_deposit_reports_reference_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  ref_key  TEXT := lower(btrim(NEW.reference));
  statuses TEXT[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    statuses := ARRAY['pending', 'approved'];
  ELSIF NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved' THEN
    -- Dos pendientes iguales de antes de 0114: se aprueba uno; el segundo choca con el aprobado.
    statuses := ARRAY['approved'];
  ELSE
    RETURN NEW;
  END IF;

  -- Dos informes o dos aprobaciones de la misma referencia que compiten: el segundo espera y, en
  -- READ COMMITTED, su consulta de abajo ya ve lo que confirmó el primero.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'deposit_report_reference:' || NEW.tenant_id::text || ':' || NEW.currency || ':' || ref_key, 0));

  IF EXISTS (
       SELECT 1
         FROM portfolio_deposit_reports r
        WHERE r.tenant_id = NEW.tenant_id
          AND r.currency = NEW.currency
          AND lower(btrim(r.reference)) = ref_key
          AND r.status = ANY (statuses)
          AND r.id <> NEW.id
     ) THEN
    PERFORM raise_portfolio_violation(
      'deposit_report_duplicate_reference',
      'portfolio_deposit_reports',
      format('depósito informado %s de la cartera %s (tenant %s, %s)',
             NEW.id, NEW.portfolio_id, NEW.tenant_id, NEW.currency));
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION portfolio_deposit_reports_reference_guard() IS
  'Trigger de portfolio_deposit_reports: no nace un informe si en el mismo nodo y moneda hay otro pendiente o aprobado con la misma referencia (lower(btrim)), y no se aprueba si ya hay otro aprobado con ella. STW01 deposit_report_duplicate_reference. Trigger y no índice único: puede haber duplicados anteriores. Ver db/migrations/0114.';

CREATE TRIGGER portfolio_deposit_reports_reference_guard
  BEFORE INSERT OR UPDATE OF status ON portfolio_deposit_reports
  FOR EACH ROW EXECUTE FUNCTION portfolio_deposit_reports_reference_guard();

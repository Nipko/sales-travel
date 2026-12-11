-- 0109_wallet_reviews.sql
--
-- Dos arreglos de las carteras. Las funciones se redefinen idénticas salvo por lo que se dice;
-- CREATE OR REPLACE conserva dueño, permisos y comentario.
--
-- 1. Cuatro ojos en los depósitos informados: quien informó un depósito no lo resuelve. Sin esto,
--    un usuario con membership en la agencia y en quien la financia (o el superadmin que informa en
--    nombre de una agencia) se aprobaba su propio depósito y se acreditaba saldo solo. Nueva regla
--    `deposit_report_self_resolution`, STW01 (409) como las demás reglas de la transición. Como la
--    de `deposit_report_resolver`, no frena a quien se salta la RLS (migraciones, seeds, consola).
--
-- 2. `platform_overview_wallets` contaba como sobregiradas las carteras con status 'overlimit', un
--    estado que nada escribe: la alerta del resumen nunca saltaba. Ahora cuenta las que quedaron por
--    debajo de su cupo (saldo + cupo < 0), que es lo que la alerta dice ("sobre el cupo").

-- ============================================================================
-- 1. Cuatro ojos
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
    ELSE 'la operación viola las reglas de las carteras'
  END;
  advice := CASE
    WHEN p_rule = 'portfolio_identity_immutable' THEN
      'El saldo, el cupo y los movimientos de una cartera están en su moneda: para otra moneda, quien financia al nodo le abre otra cartera.'
    WHEN p_rule IN ('portfolio_financier_required', 'deposit_report_resolver', 'portfolio_entry_author') THEN
      'Quien financia a un nodo es su ancestro inmediato: Planetour (su superadmin) para lo que cuelga de la plataforma, el consolidador para sus agencias y la agencia para sus sub-agencias; el superadmin, a todos. La operación corre con app.current_user_id del usuario que actúa y app.current_tenant_id del dueño de la cartera.'
    WHEN p_rule = 'deposit_report_self_resolution' THEN
      'Cuatro ojos: el depósito lo verifica contra el banco otra persona de quien financia a la agencia (otro admin, o el superadmin de Planetour).'
    ELSE
      'Un depósito informado nace pendiente y quien financia a la agencia lo aprueba (con el DEPOSIT_PAYMENT que acredita ese monto en esa cartera) o lo rechaza (con motivo), una sola vez.'
  END;
  IF p_rule IN ('portfolio_financier_required', 'deposit_report_resolver', 'portfolio_entry_author') THEN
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

CREATE OR REPLACE FUNCTION portfolio_deposit_reports_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  actor_setting TEXT := current_setting('app.current_user_id', true);
  actor         UUID;
  detail        TEXT := format('depósito informado %s de la cartera %s (tenant %s)',
                               NEW.id, NEW.portfolio_id, NEW.tenant_id);
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'pending' THEN
      PERFORM raise_portfolio_violation('deposit_report_born_pending', 'portfolio_deposit_reports', detail);
    END IF;
    NEW.reported_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  IF OLD.status <> 'pending' THEN
    PERFORM raise_portfolio_violation('deposit_report_not_pending', 'portfolio_deposit_reports', detail);
  END IF;
  IF NEW.status NOT IN ('approved', 'rejected') THEN
    PERFORM raise_portfolio_violation('deposit_report_transition', 'portfolio_deposit_reports', detail);
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.portfolio_id, NEW.amount_minor, NEW.currency, NEW.reference,
      NEW.deposited_on, NEW.notes, NEW.idempotency_key, NEW.reported_by, NEW.reported_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.portfolio_id, OLD.amount_minor, OLD.currency, OLD.reference,
      OLD.deposited_on, OLD.notes, OLD.idempotency_key, OLD.reported_by, OLD.reported_at) THEN
    PERFORM raise_portfolio_violation('deposit_report_immutable', 'portfolio_deposit_reports', detail);
  END IF;

  IF NOT current_role_bypasses_rls() THEN
    IF actor_setting ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      actor := actor_setting::uuid;
    END IF;
    IF actor IS NULL OR NEW.resolved_by IS DISTINCT FROM actor THEN
      PERFORM raise_portfolio_violation('deposit_report_resolver', 'portfolio_deposit_reports', detail);
    END IF;
    IF NEW.resolved_by = NEW.reported_by THEN
      PERFORM raise_portfolio_violation('deposit_report_self_resolution', 'portfolio_deposit_reports', detail);
    END IF;
  END IF;

  IF NEW.status = 'approved' AND NOT EXISTS (
       SELECT 1
         FROM portfolio_transactions pt
        WHERE pt.id = NEW.portfolio_transaction_id
          AND pt.portfolio_id = NEW.portfolio_id
          AND pt.transaction_type = 'DEPOSIT_PAYMENT'
          AND pt.amount_minor = NEW.amount_minor
     ) THEN
    PERFORM raise_portfolio_violation('deposit_report_ledger_entry', 'portfolio_deposit_reports', detail);
  END IF;

  NEW.resolved_at := now();
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION portfolio_deposit_reports_guard() IS
  'Trigger de portfolio_deposit_reports: nace pending, pasa una sola vez a approved o rejected, lo informado no cambia, quien resuelve es el usuario del request y no quien lo informó (0109), y una aprobación apunta al DEPOSIT_PAYMENT de esa cartera por ese monto. Fija reported_at y resolved_at. Errores STW01 / 42501. Ver db/migrations/0052 y 0109.';

-- ============================================================================
-- 2. Las carteras por debajo de su cupo
-- ============================================================================
CREATE OR REPLACE FUNCTION platform_overview_wallets(p_root UUID)
RETURNS TABLE (
  currency                    TEXT,
  wallets                     BIGINT,
  credit_limit_minor          NUMERIC,
  debt_minor                  NUMERIC,
  funds_minor                 NUMERIC,
  overlimit                   BIGINT,
  suspended                   BIGINT,
  platform_credit_limit_minor NUMERIC,
  platform_debt_minor         NUMERIC
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  PERFORM public.platform_console_require_superadmin();

  RETURN QUERY
    WITH w AS (
      SELECT upper(btrim(p.currency)) AS cur,
             p.credit_limit_minor,
             p.balance_minor,
             p.status,
             (f.id IS NULL OR f.tenant_type = 'platform') AS by_platform
        FROM public.agency_portfolios p
        JOIN public.platform_console_scope(p_root) s ON s.tenant_id = p.tenant_id
        LEFT JOIN public.tenants f ON f.id = public.tenant_financier_id(p.tenant_id)
    )
    SELECT w.cur::text,
           count(*)::bigint,
           COALESCE(sum(w.credit_limit_minor), 0)::numeric,
           COALESCE(sum(-w.balance_minor) FILTER (WHERE w.balance_minor < 0), 0)::numeric,
           COALESCE(sum(w.balance_minor) FILTER (WHERE w.balance_minor > 0), 0)::numeric,
           count(*) FILTER (WHERE w.balance_minor::numeric + w.credit_limit_minor < 0)::bigint,
           count(*) FILTER (WHERE w.status = 'suspended')::bigint,
           COALESCE(sum(w.credit_limit_minor) FILTER (WHERE w.by_platform), 0)::numeric,
           COALESCE(sum(-w.balance_minor) FILTER (WHERE w.by_platform AND w.balance_minor < 0), 0)::numeric
      FROM w
     GROUP BY w.cur;
END;
$$;

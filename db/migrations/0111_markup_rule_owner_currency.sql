-- 0111_markup_rule_owner_currency.sql
--
-- Dos arreglos de las reglas de markup (markup_rules) y de la cascada que las aplica.
--
-- 1. Dueño de la regla. El override que el consolidador le pone a una agencia desde /red se guarda
--    con tenant_id = agencia, y la regla no decía quién la configuró: el admin de la agencia podía
--    borrarla, y la cascada la atribuía a la agencia (su vista de pricing la contaba como margen
--    propio y la retención de cartera por nivel se la acreditaba a ella, no al consolidador).
--    Nueva columna `owner_tenant_id`: el nodo que configuró la regla, ancestro-o-igual de
--    `tenant_id`. Las filas existentes quedan con owner = tenant_id, que es como se aplicaban.
--    La cascada ordena y atribuye cada regla por el nivel de su dueño.
--
-- 2. Moneda del markup fijo. Un `fixed` está en minor units de una moneda, pero la regla no la
--    guardaba: se aplicaba si la tarifa estaba en la moneda de la agencia que VENDE, así un fijo
--    de COP 20.000 de un consolidador colombiano se cobraba como PEN 20.000 a una agencia peruana.
--    Nueva columna `currency` (sólo para `fixed`; NULL en porcentajes): se rellena con la moneda
--    del dueño, y un fijo sólo se aplica a una tarifa en su misma moneda. Un fijo sin moneda (dueño
--    con default_currency inválida, sólo filas viejas) no se aplica nunca.
--
-- Las funciones se redefinen con su última definición (0016, 0017, 0107) salvo por lo que se dice.
-- applicable_markup_rules cambia sus columnas de salida (suma `currency`), así que se recrea.

ALTER TABLE markup_rules
  ADD COLUMN IF NOT EXISTS owner_tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS currency CHAR(3);

UPDATE markup_rules SET owner_tenant_id = tenant_id WHERE owner_tenant_id IS NULL;

UPDATE markup_rules mr
   SET currency = CASE WHEN upper(btrim(t.default_currency)) ~ '^[A-Z]{3}$'
                       THEN upper(btrim(t.default_currency)) END
  FROM tenants t
 WHERE t.id = mr.owner_tenant_id
   AND mr.rule_type = 'fixed'
   AND mr.currency IS NULL;

UPDATE markup_rules SET currency = NULL WHERE rule_type = 'percentage' AND currency IS NOT NULL;

ALTER TABLE markup_rules ALTER COLUMN owner_tenant_id SET NOT NULL;

ALTER TABLE markup_rules
  ADD CONSTRAINT markup_rules_currency_format
  CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$');

-- Un fijo nuevo siempre trae moneda (la pone el trigger); NOT VALID porque una fila vieja cuyo dueño
-- no tenía moneda válida queda sin ella, y no se aplica.
ALTER TABLE markup_rules
  ADD CONSTRAINT markup_rules_fixed_has_currency
  CHECK (rule_type <> 'fixed' OR currency IS NOT NULL) NOT VALID;

CREATE INDEX IF NOT EXISTS idx_markup_rules_owner ON markup_rules(owner_tenant_id);

COMMENT ON COLUMN markup_rules.owner_tenant_id IS
  'Nodo que configuró la regla (ancestro-o-igual de tenant_id). Sólo quien administra este nodo la borra; la cascada la atribuye a su nivel. Ver 0111.';
COMMENT ON COLUMN markup_rules.currency IS
  'Moneda (ISO-4217) del monto de una regla fixed; NULL en percentage. Un fijo sólo se aplica a tarifas en esta moneda. Ver 0111.';

-- Los INSERT que no dicen dueño ni moneda (seeds, tests, la API vieja) siguen funcionando: dueño =
-- el nodo de la regla y, para un fijo, la moneda de ese dueño. El dueño tiene que ser ancestro-o-igual
-- del nodo: si no, la regla se aplicaría a una red que el dueño no administra.
CREATE OR REPLACE FUNCTION markup_rules_owner_currency()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ok BOOLEAN;
  v_currency TEXT;
BEGIN
  IF NEW.owner_tenant_id IS NULL THEN
    NEW.owner_tenant_id := NEW.tenant_id;
  END IF;

  IF NEW.owner_tenant_id IS DISTINCT FROM NEW.tenant_id THEN
    SELECT o.path OPERATOR(public.@>) t.path INTO v_ok
      FROM public.tenants o, public.tenants t
     WHERE o.id = NEW.owner_tenant_id AND t.id = NEW.tenant_id;
    IF v_ok IS NOT TRUE THEN
      RAISE EXCEPTION 'markup_rules: el dueño % no es ancestro del nodo %',
        NEW.owner_tenant_id, NEW.tenant_id
        USING ERRCODE = 'check_violation', CONSTRAINT = 'markup_rules_owner_ancestor';
    END IF;
  END IF;

  IF NEW.rule_type = 'fixed' THEN
    IF NEW.currency IS NULL THEN
      SELECT upper(btrim(default_currency)) INTO v_currency
        FROM public.tenants WHERE id = NEW.owner_tenant_id;
      IF v_currency ~ '^[A-Z]{3}$' THEN
        NEW.currency := v_currency;
      END IF;
    ELSE
      NEW.currency := upper(btrim(NEW.currency));
    END IF;
  ELSE
    NEW.currency := NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION markup_rules_owner_currency() FROM PUBLIC;

DROP TRIGGER IF EXISTS markup_rules_owner_currency ON markup_rules;
CREATE TRIGGER markup_rules_owner_currency
  BEFORE INSERT OR UPDATE OF tenant_id, owner_tenant_id, rule_type, currency ON markup_rules
  FOR EACH ROW EXECUTE FUNCTION markup_rules_owner_currency();

-- ============================================================================
-- Cascada
-- ============================================================================

-- La cascada en una moneda: el núcleo de las demás. Las reglas de ancestros-o-igual del tenant, en
-- orden por el nivel de su DUEÑO y luego priority. El paso se atribuye al dueño (tenantId, nombre y
-- nivel): es su margen. Un fijo sólo entra si su moneda es la de la tarifa.
CREATE OR REPLACE FUNCTION compute_price_waterfall(
  p_tenant_id UUID,
  p_vertical  TEXT,
  p_net_minor BIGINT,
  p_currency  TEXT
)
RETURNS TABLE (
  net_minor          BIGINT,
  final_minor        BIGINT,
  total_markup_minor BIGINT,
  breakdown          JSONB
)
LANGUAGE plpgsql SECURITY DEFINER STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  running    NUMERIC := p_net_minor;
  v_add      NUMERIC;
  bd         JSONB := '[]'::jsonb;
  v_currency TEXT;
  r          RECORD;
BEGIN
  v_currency := upper(btrim(p_currency));
  IF v_currency IS NULL THEN
    SELECT upper(btrim(default_currency)) INTO v_currency FROM public.tenants WHERE id = p_tenant_id;
  END IF;

  FOR r IN
    SELECT mr.owner_tenant_id AS owner_id, o.name AS owner_name, nlevel(o.path) AS lvl,
           mr.rule_type, mr.value_minor, mr.currency
      FROM public.markup_rules mr
      JOIN public.tenants t   ON t.id   = mr.tenant_id
      JOIN public.tenants o   ON o.id   = mr.owner_tenant_id
      JOIN public.tenants tgt ON tgt.id = p_tenant_id
     WHERE mr.status = 'active'
       AND t.path OPERATOR(public.@>) tgt.path
       AND (mr.vertical = p_vertical OR mr.vertical = 'all')
     ORDER BY nlevel(o.path) ASC, mr.priority ASC, mr.id
  LOOP
    IF r.rule_type = 'percentage' THEN
      v_add := round(running * (r.value_minor::numeric / 10000));
    ELSIF r.currency IS NULL OR v_currency IS NULL OR r.currency <> v_currency THEN
      CONTINUE;
    ELSE
      v_add := r.value_minor;
    END IF;
    running := running + v_add;
    bd := bd || jsonb_build_object(
      'tenantId', r.owner_id,
      'tenantName', r.owner_name,
      'level', r.lvl,
      'ruleType', r.rule_type,
      'addedMinor', v_add
    );
  END LOOP;

  RETURN QUERY SELECT p_net_minor, running::bigint, (running - p_net_minor)::bigint, bd;
END;
$$;

GRANT EXECUTE ON FUNCTION compute_price_waterfall(UUID, TEXT, BIGINT, TEXT) TO app_user;
REVOKE ALL ON FUNCTION compute_price_waterfall(UUID, TEXT, BIGINT, TEXT) FROM PUBLIC;

-- Sin moneda, la del tenant: el simulador y el costo por nivel de 0060 calculan en ella.
CREATE OR REPLACE FUNCTION compute_price_waterfall(
  p_tenant_id UUID,
  p_vertical  TEXT,
  p_net_minor BIGINT
)
RETURNS TABLE (
  net_minor          BIGINT,
  final_minor        BIGINT,
  total_markup_minor BIGINT,
  breakdown          JSONB
)
LANGUAGE sql SECURITY DEFINER STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT * FROM public.compute_price_waterfall(p_tenant_id, p_vertical, p_net_minor, NULL::text);
$$;

CREATE OR REPLACE FUNCTION compute_price_waterfall_in_currency(
  p_tenant_id UUID,
  p_vertical  TEXT,
  p_net_minor BIGINT,
  p_currency  TEXT
)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT w.breakdown
    FROM public.compute_price_waterfall(p_tenant_id, p_vertical, p_net_minor, p_currency) w;
$$;

COMMENT ON FUNCTION compute_price_waterfall_in_currency(uuid, text, bigint, text) IS
  'Breakdown de compute_price_waterfall en p_currency: cada paso atribuido al nivel del dueño de la regla, y un fixed sólo si su moneda es p_currency (0111). Helper de 0107, sin GRANT.';

COMMENT ON FUNCTION wallet_hold_level_cost(uuid, text, bigint, integer, text) IS
  'Costo para el nivel p_level de una venta de p_tenant en p_currency: p_net + addedMinor de los niveles < p_level (nivel del dueño de cada regla), con los fijos sólo en su moneda (0111). Helper de 0107, sin GRANT.';

DROP FUNCTION IF EXISTS applicable_markup_rules(UUID, TEXT);

CREATE FUNCTION applicable_markup_rules(p_tenant_id UUID, p_vertical TEXT)
RETURNS TABLE (
  tenant_id   UUID,
  tenant_name TEXT,
  lvl         INT,
  rule_type   TEXT,
  value_minor BIGINT,
  currency    TEXT
)
LANGUAGE sql SECURITY DEFINER STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT mr.owner_tenant_id, o.name::text, nlevel(o.path), mr.rule_type::text, mr.value_minor,
         mr.currency::text
  FROM public.markup_rules mr
  JOIN public.tenants t   ON t.id   = mr.tenant_id
  JOIN public.tenants o   ON o.id   = mr.owner_tenant_id
  JOIN public.tenants tgt ON tgt.id = p_tenant_id
  WHERE mr.status = 'active'
    AND t.path OPERATOR(public.@>) tgt.path
    AND (mr.vertical = p_vertical OR mr.vertical = 'all')
  ORDER BY nlevel(o.path) ASC, mr.priority ASC, mr.id;
$$;

COMMENT ON FUNCTION applicable_markup_rules(uuid, text) IS
  'Reglas activas que alcanzan a p_tenant_id en p_vertical, en orden de cascada. tenant_id/tenant_name/lvl son los del DUEÑO de la regla (0111); currency, la del fijo (NULL en porcentajes).';

REVOKE ALL ON FUNCTION applicable_markup_rules(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION applicable_markup_rules(UUID, TEXT) TO app_user;

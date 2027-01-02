-- 0117_wallet_hold_at_counter.sql
-- (CAMP-166, docs/qa/02-campana-2026-12.md; decisión del founder del 2027-01-02)
--
-- En un auto prepagado el cliente paga una parte al reservar y otra (impuestos y cargos) en el
-- mostrador de la arrendadora. Las carteras retenían el total: la agencia comprometía saldo por
-- plata que nadie le cobra. Ahora retienen sólo lo que AgentCars le cobra a la agencia.
--
-- La orden sigue diciendo el precio de venta entero (orders.total_amount) y la API guarda la parte
-- del mostrador en selected_offer.pricing.atCounterMinor. Como pasa tal cual, sin markup de nadie, se
-- resta igual en todos los niveles: venta − mostrador en el nodo que vende y costo − mostrador en su
-- red. Los porcentajes de markup se siguen calculando sobre el neto entero, como el precio de venta.
-- Sin ese campo (vuelos, hoteles y las órdenes anteriores) no cambia nada. El pago en destino no
-- llega acá: la API no retiene.
--
-- Las cuatro funciones son las de 0107, idénticas salvo esa resta. Las dos del aviso previo, que
-- corren sin orden, la reciben por parámetro: por el DEFAULT, la API anterior las sigue llamando
-- con seis argumentos durante el despliegue.

CREATE FUNCTION wallet_hold_at_counter(p_offer JSONB, p_currency TEXT)
RETURNS BIGINT
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  raw TEXT;
BEGIN
  IF jsonb_typeof(p_offer) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_offer -> 'pricing') IS DISTINCT FROM 'object'
     OR (p_offer -> 'pricing' ->> 'currency') IS DISTINCT FROM p_currency THEN
    RETURN 0;
  END IF;
  raw := p_offer -> 'pricing' ->> 'atCounterMinor';
  -- Un valor que no se entiende no descuenta nada: se retiene de más, nunca de menos.
  IF raw IS NULL OR raw !~ '^[0-9]{1,15}$' THEN
    RETURN 0;
  END IF;
  RETURN raw::bigint;
END;
$$;

COMMENT ON FUNCTION wallet_hold_at_counter(jsonb, text) IS
  'Parte de la venta que el cliente paga en el mostrador del proveedor (selected_offer.pricing.atCounterMinor, autos prepagados), en la moneda p_currency; 0 si no viene o no se entiende. No se retiene en ningún nivel. Helper de 0117, sin GRANT.';

REVOKE ALL ON FUNCTION wallet_hold_at_counter(jsonb, text) FROM PUBLIC;

COMMENT ON COLUMN wallet_hold_groups.sale_amount_minor IS
  'Precio de venta retenido en la cartera del nodo que vende (orders.total_amount menos lo que se paga en el mostrador, 0117), en unidades menores de currency.';

CREATE OR REPLACE FUNCTION wallet_hold_retain(p_order_id UUID, p_actor UUID)
RETURNS TABLE (
  group_id            UUID,
  hold_status         TEXT,
  own_portfolio_id    UUID,
  own_transaction_id  UUID,
  network_levels      SMALLINT,
  mode                TEXT
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET lock_timeout = '2s'
AS $$
#variable_conflict use_column
DECLARE
  me          UUID;
  ord         RECORD;
  v_currency  TEXT;
  v_amount    BIGINT;
  v_counter   BIGINT;
  v_initial   TEXT;
  v_mode      TEXT;
  v_owner_id  UUID;
  v_owner_level INTEGER;
  v_source    TEXT;
  v_resolved  BOOLEAN;
  prior       public.wallet_hold_groups;
  own         public.agency_portfolios;
  anc         public.agency_portfolios;
  v_decision  TEXT;
  v_reason    TEXT;
  v_net       BIGINT;
  v_vertical  TEXT;
  v_cost      NUMERIC;
  c_tenant    UUID[]     := '{}';
  c_depth     SMALLINT[] := '{}';
  c_lvl       INTEGER[]  := '{}';
  c_cost      NUMERIC[]  := '{}';
  c_wallet    UUID[]     := '{}';
  v_group     UUID;
  v_own_tx    UUID;
  v_tx        UUID;
  v_level     public.wallet_hold_levels;
  v_written   SMALLINT   := 0;
  i           INTEGER;
  r           RECORD;
BEGIN
  me := public.wallet_hold_current_tenant();
  PERFORM public.wallet_hold_assert_actor(p_actor, me);

  SELECT o.id, o.status, o.total_amount, o.currency, o.provider, o.provider_account_id,
         (o.provider_raw IS NULL) AS no_outcome, o.create_request_key, o.order_number,
         o.selected_offer, o.search_criteria
    INTO ord
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.tenant_id = me
     FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM public.raise_wallet_hold_violation(
      'hold_order_not_found', format('order=%s tenant=%s', p_order_id, me));
  END IF;

  IF ord.status = 'pending' AND ord.no_outcome AND ord.create_request_key IS NOT NULL THEN
    v_initial := 'held';
  ELSIF ord.status = 'confirmed' THEN
    v_initial := 'captured';
  ELSE
    PERFORM public.raise_wallet_hold_violation(
      'hold_order_not_holdable', format('order=%s tenant=%s status=%s', ord.id, me, ord.status));
  END IF;

  -- Una orden ya eximida no tiene nada que retener: se devuelve lo registrado, sin otro evento.
  SELECT wg.* INTO prior FROM public.wallet_hold_groups wg WHERE wg.order_id = ord.id;
  IF prior.id IS NOT NULL AND prior.status = 'exempt' THEN
    group_id := prior.id;
    hold_status := prior.status;
    own_portfolio_id := NULL;
    own_transaction_id := NULL;
    network_levels := 0;
    mode := prior.mode;
    RETURN NEXT;
    RETURN;
  END IF;
  IF prior.id IS NOT NULL
     OR EXISTS (SELECT 1
                  FROM public.portfolio_transactions pt
                 WHERE pt.transaction_type = 'BOOKING_HOLD'
                   AND lower(pt.reference_id) = lower(ord.id::text)) THEN
    PERFORM public.raise_wallet_hold_violation(
      'hold_already_exists', format('order=%s tenant=%s', ord.id, me));
  END IF;

  -- La moneda como la normaliza la API (normalizeCurrency): sin espacios y en mayúsculas.
  v_currency := upper(btrim(ord.currency));
  IF ord.total_amount IS NULL
     OR ord.total_amount < 1
     OR ord.total_amount > 9007199254740991
     OR v_currency IS NULL
     OR v_currency !~ '^[A-Z]{3}$' THEN
    PERFORM public.raise_wallet_hold_violation(
      'hold_amount_invalid', format('order=%s tenant=%s', ord.id, me));
  END IF;
  -- Lo que el cliente le paga a la arrendadora en el mostrador no lo cobra nadie de la red.
  v_counter := public.wallet_hold_at_counter(ord.selected_offer, v_currency);
  v_amount := ord.total_amount - v_counter;
  IF v_amount < 1 THEN
    PERFORM public.raise_wallet_hold_violation(
      'hold_amount_invalid', format('order=%s tenant=%s', ord.id, me));
  END IF;

  -- La cartera propia se bloquea antes de derivar el dueño y la cadena, como siempre (así un move
  -- concurrente ya terminó o espera); se decide después de saber si hace falta.
  SELECT ap.* INTO own
    FROM public.agency_portfolios ap
   WHERE ap.tenant_id = me AND ap.currency = v_currency
     FOR UPDATE;

  v_mode := public.wallet_hold_mode(me);
  SELECT o.owner_id, o.owner_level, o.source
    INTO v_owner_id, v_owner_level, v_source
    FROM public.wallet_hold_owner(me, ord.provider, ord.provider_account_id) o;
  v_resolved := FOUND;

  -- Sin saber quién le paga al proveedor no se sabe si hace falta cartera ni hasta dónde retener:
  -- se falla cerrado, antes que decidir la cartera propia. Con 'off' la cadena no se usa: una
  -- cuenta que ya no se resuelve (una credencial rotada antes de la retención manual de una orden
  -- confirmada) no frena la retención propia, como antes de 0060; queda registrada como
  -- 'unresolved' (y nunca es la cuenta propia).
  IF NOT v_resolved THEN
    IF v_mode <> 'off' THEN
      PERFORM public.raise_wallet_hold_violation(
        'hold_owner_unresolvable',
        format('order=%s tenant=%s account=%s', ord.id, me, COALESCE(ord.provider_account_id::text, '?')));
    END IF;
    v_owner_id := NULL;
    v_owner_level := NULL;
    v_source := 'unresolved';
  END IF;

  -- Con la cuenta propia (O = T) no se retiene nada ni hace falta cartera: queda el grupo sin
  -- niveles, con el rastro en el nodo que vende. El evento dice qué cuenta se tomó como propia (la
  -- de la orden; NULL sólo si vende la plataforma sin cuenta en la orden), por si después se
  -- desactiva: la orden la sigue referenciando y no se puede borrar.
  IF v_resolved AND public.wallet_hold_is_own_account(me, v_owner_id, v_source) THEN
    INSERT INTO public.wallet_hold_groups
      (order_id, origin_tenant_id, order_number, currency, sale_amount_minor, provider_code,
       provider_account_id, credential_owner_tenant_id, credential_source, mode, status, created_by)
    VALUES
      (ord.id, me, ord.order_number, v_currency, v_amount, ord.provider,
       ord.provider_account_id, v_owner_id, v_source, v_mode, 'exempt', p_actor)
    RETURNING id INTO v_group;

    PERFORM public.wallet_hold_emit(
      me, p_actor, 'portfolio.hold.exempted', ord.id,
      jsonb_build_object(
        'orderId', ord.id,
        'orderNumber', ord.order_number,
        'originTenantId', me,
        'amountMinor', v_amount,
        'currency', v_currency,
        'status', 'exempt',
        'reason', 'own_account',
        'providerCode', ord.provider,
        'providerAccountId', ord.provider_account_id,
        'credentialSource', v_source,
        'mode', v_mode,
        'source', 'db:wallet_hold_retain'
      ));

    group_id := v_group;
    hold_status := 'exempt';
    own_portfolio_id := NULL;
    own_transaction_id := NULL;
    network_levels := 0;
    mode := v_mode;
    RETURN NEXT;
    RETURN;
  END IF;

  -- La cartera propia, con sus motivos de siempre, antes que la red.
  v_decision := public.wallet_hold_decide(own, v_amount);
  IF v_decision <> 'ok' THEN
    PERFORM public.raise_wallet_hold_violation(
      'hold_' || v_decision,
      format('order=%s depth=0 tenant=%s portfolio=%s', ord.id, me, COALESCE(own.id::text, '?')));
  END IF;

  IF v_mode <> 'off' THEN
    FOR r IN SELECT * FROM public.wallet_hold_chain(me, v_owner_level) LOOP
      c_tenant := c_tenant || r.tenant_id;
      c_depth  := c_depth || r.depth;
      c_lvl    := c_lvl || r.lvl;
    END LOOP;
  END IF;

  IF cardinality(c_tenant) > 0 THEN
    v_vertical := COALESCE(ord.search_criteria ->> 'vertical', 'flights');
    v_net := public.wallet_hold_net(ord.selected_offer, v_currency, v_vertical);
    FOR i IN 1 .. cardinality(c_tenant) LOOP
      v_cost := NULL;
      IF v_net IS NOT NULL THEN
        v_cost := public.wallet_hold_level_cost(me, v_vertical, v_net, c_lvl[i], v_currency)
                  - v_counter;
        IF v_cost < 1 OR v_cost > 9007199254740991 OR v_cost <> trunc(v_cost) THEN
          v_cost := NULL;
        END IF;
      END IF;
      c_cost := c_cost || v_cost;
    END LOOP;

    IF v_mode = 'enforce' THEN
      i := array_position(c_cost, NULL);
      IF i IS NOT NULL THEN
        PERFORM public.raise_wallet_hold_violation(
          'network_cost_unavailable',
          format('order=%s depth=%s tenant=%s portfolio=?', ord.id, c_depth[i], c_tenant[i]));
      END IF;

      FOR i IN 1 .. cardinality(c_tenant) LOOP
        SELECT ap.* INTO anc
          FROM public.agency_portfolios ap
         WHERE ap.tenant_id = c_tenant[i] AND ap.currency = v_currency
           FOR UPDATE;
        v_decision := public.wallet_hold_decide(anc, c_cost[i]::bigint);
        IF v_decision <> 'ok' THEN
          PERFORM public.raise_wallet_hold_violation(
            CASE WHEN v_decision = 'currency_not_enabled'
                 THEN 'network_currency_not_enabled'
                 ELSE 'network_funds_unavailable' END,
            format('order=%s depth=%s tenant=%s portfolio=%s',
                   ord.id, c_depth[i], c_tenant[i], COALESCE(anc.id::text, '?')));
        END IF;
        c_wallet := c_wallet || anc.id;
      END LOOP;
    ELSE
      -- observe: la misma evaluación, sin bloquear ni escribir asientos en la red.
      FOR i IN 1 .. cardinality(c_tenant) LOOP
        v_reason := NULL;
        IF c_cost[i] IS NULL THEN
          v_reason := 'network_cost_unavailable';
        ELSE
          SELECT ap.* INTO anc
            FROM public.agency_portfolios ap
           WHERE ap.tenant_id = c_tenant[i] AND ap.currency = v_currency;
          v_decision := public.wallet_hold_decide(anc, c_cost[i]::bigint);
          IF v_decision = 'currency_not_enabled' THEN
            v_reason := 'network_currency_not_enabled';
          ELSIF v_decision <> 'ok' THEN
            v_reason := 'network_funds_unavailable';
          END IF;
        END IF;
        IF v_reason IS NOT NULL THEN
          PERFORM public.wallet_hold_emit(
            c_tenant[i], NULL, 'portfolio.network_hold.would_block', ord.id,
            jsonb_build_object(
              'orderId', ord.id,
              'orderNumber', ord.order_number,
              'originTenantId', me,
              'depth', c_depth[i],
              'currency', v_currency,
              'reason', v_reason,
              'amountMinor', c_cost[i],
              'source', 'db:wallet_hold_retain'
            ));
        END IF;
      END LOOP;
    END IF;
  END IF;

  -- Recién ahora se escribe: el grupo, la retención propia y la de cada nivel de la red.
  INSERT INTO public.wallet_hold_groups
    (order_id, origin_tenant_id, order_number, currency, sale_amount_minor, provider_code,
     provider_account_id, credential_owner_tenant_id, credential_source, mode, status, created_by,
     captured_at)
  VALUES
    (ord.id, me, ord.order_number, v_currency, v_amount, ord.provider,
     ord.provider_account_id, v_owner_id, v_source, v_mode, v_initial, p_actor,
     CASE WHEN v_initial = 'captured' THEN now() END)
  RETURNING id INTO v_group;

  INSERT INTO public.portfolio_transactions
    (portfolio_id, amount_minor, transaction_type, reference_id, notes, created_by)
  VALUES
    (own.id, -v_amount, 'BOOKING_HOLD', ord.id::text,
     CASE WHEN v_initial = 'held'
          THEN 'Retención de saldo antes de reservar con el proveedor'
          ELSE 'Retención preventiva de saldo por reserva pendiente de emisión' END,
     p_actor)
  RETURNING id INTO v_own_tx;

  -- La fila está bloqueada y la decisión tomada; el predicado repite el cupo y el rango por si otra
  -- ruta escribió el saldo sin tomar el mismo bloqueo.
  UPDATE public.agency_portfolios ap
     SET balance_minor = ap.balance_minor - v_amount
   WHERE ap.id = own.id
     AND ap.status = 'active'
     AND ap.balance_minor::numeric + GREATEST(ap.credit_limit_minor, 0) >= v_amount
     AND ap.balance_minor::numeric - v_amount BETWEEN -9007199254740991 AND 9007199254740991;
  IF NOT FOUND THEN
    PERFORM public.raise_wallet_hold_violation(
      'hold_funds_insufficient', format('order=%s depth=0 tenant=%s portfolio=%s', ord.id, me, own.id));
  END IF;

  INSERT INTO public.wallet_hold_levels
    (group_id, order_id, depth, tenant_id, portfolio_id, origin_tenant_id, order_number, currency,
     amount_minor, basis, hold_transaction_id, status)
  VALUES
    (v_group, ord.id, 0, me, own.id, me, ord.order_number, v_currency,
     v_amount, 'sale', v_own_tx, v_initial)
  RETURNING * INTO v_level;
  PERFORM public.wallet_hold_level_event(
    v_level, v_mode, p_actor, 'portfolio.hold.retained', 'db:wallet_hold_retain', NULL);

  FOR i IN 1 .. cardinality(c_wallet) LOOP
    INSERT INTO public.portfolio_transactions
      (portfolio_id, amount_minor, transaction_type, reference_id, notes, created_by)
    VALUES
      (c_wallet[i], -(c_cost[i]::bigint), 'NETWORK_HOLD', ord.id::text,
       'Retención por una reserva de tu red', p_actor)
    RETURNING id INTO v_tx;

    UPDATE public.agency_portfolios ap
       SET balance_minor = ap.balance_minor - c_cost[i]::bigint
     WHERE ap.id = c_wallet[i]
       AND ap.status = 'active'
       AND ap.balance_minor::numeric + GREATEST(ap.credit_limit_minor, 0) >= c_cost[i]
       AND ap.balance_minor::numeric - c_cost[i] BETWEEN -9007199254740991 AND 9007199254740991;
    IF NOT FOUND THEN
      PERFORM public.raise_wallet_hold_violation(
        'network_funds_unavailable',
        format('order=%s depth=%s tenant=%s portfolio=%s', ord.id, c_depth[i], c_tenant[i], c_wallet[i]));
    END IF;

    INSERT INTO public.wallet_hold_levels
      (group_id, order_id, depth, tenant_id, portfolio_id, origin_tenant_id, order_number,
       currency, amount_minor, basis, hold_transaction_id, status)
    VALUES
      (v_group, ord.id, c_depth[i], c_tenant[i], c_wallet[i], me, ord.order_number,
       v_currency, c_cost[i]::bigint, 'cost', v_tx, v_initial)
    RETURNING * INTO v_level;
    PERFORM public.wallet_hold_level_event(
      v_level, v_mode, p_actor, 'portfolio.hold.retained', 'db:wallet_hold_retain', NULL);
    v_written := v_written + 1;
  END LOOP;

  group_id := v_group;
  hold_status := v_initial;
  own_portfolio_id := own.id;
  own_transaction_id := v_own_tx;
  network_levels := v_written;
  mode := v_mode;
  RETURN NEXT;
END;
$$;

DROP FUNCTION wallet_hold_preview(text, uuid, text, text, bigint, bigint);

CREATE FUNCTION wallet_hold_preview(
  p_provider_code        TEXT,
  p_provider_account_id  UUID,
  p_vertical             TEXT,
  p_currency             TEXT,
  p_sale_minor           BIGINT,
  p_net_minor            BIGINT,
  p_at_counter_minor     BIGINT DEFAULT 0
)
RETURNS TABLE (status TEXT, reason TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  me            UUID;
  v_mode        TEXT;
  v_owner_id    UUID;
  v_owner_level INTEGER;
  v_source      TEXT;
  own           public.agency_portfolios;
  anc           public.agency_portfolios;
  v_decision    TEXT;
  v_cost        NUMERIC;
  r             RECORD;
BEGIN
  me := public.wallet_hold_current_tenant();

  IF p_sale_minor IS NULL OR p_sale_minor < 1 OR p_sale_minor > 9007199254740991
     OR (p_net_minor IS NOT NULL AND (p_net_minor < 1 OR p_net_minor > 9007199254740991))
     OR p_at_counter_minor IS NULL OR p_at_counter_minor < 0 OR p_at_counter_minor >= p_sale_minor
     OR p_currency IS NULL OR p_currency !~ '^[A-Z]{3}$'
     OR p_vertical IS NULL OR p_vertical !~ '^[a-z_]{1,32}$'
     OR p_provider_code IS NULL OR btrim(p_provider_code) = '' THEN
    status := 'unknown'; reason := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  -- Como wallet_hold_retain: con 'off' la cuenta no tiene que resolverse, y con la cuenta propia
  -- del nodo no se retiene nada (en cualquier modo).
  v_mode := public.wallet_hold_mode(me);
  SELECT o.owner_id, o.owner_level, o.source INTO v_owner_id, v_owner_level, v_source
    FROM public.wallet_hold_owner(me, p_provider_code, p_provider_account_id) o;
  IF NOT FOUND THEN
    IF v_mode <> 'off' THEN
      status := 'unknown'; reason := NULL;
      RETURN NEXT;
      RETURN;
    END IF;
  ELSIF public.wallet_hold_is_own_account(me, v_owner_id, v_source) THEN
    status := 'exempt'; reason := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT ap.* INTO own
    FROM public.agency_portfolios ap
   WHERE ap.tenant_id = me AND ap.currency = p_currency;
  v_decision := public.wallet_hold_decide(own, p_sale_minor - p_at_counter_minor);
  IF v_decision <> 'ok' THEN
    status := 'blocked'; reason := 'hold_' || v_decision;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_mode = 'enforce' THEN
    FOR r IN SELECT * FROM public.wallet_hold_chain(me, v_owner_level) LOOP
      v_cost := NULL;
      IF p_net_minor IS NOT NULL THEN
        v_cost := public.wallet_hold_level_cost(me, p_vertical, p_net_minor, r.lvl, p_currency)
                  - p_at_counter_minor;
        IF v_cost < 1 OR v_cost > 9007199254740991 OR v_cost <> trunc(v_cost) THEN
          v_cost := NULL;
        END IF;
      END IF;
      IF v_cost IS NULL THEN
        status := 'blocked'; reason := 'network_cost_unavailable';
        RETURN NEXT;
        RETURN;
      END IF;

      SELECT ap.* INTO anc
        FROM public.agency_portfolios ap
       WHERE ap.tenant_id = r.tenant_id AND ap.currency = p_currency;
      v_decision := public.wallet_hold_decide(anc, v_cost::bigint);
      IF v_decision <> 'ok' THEN
        status := 'blocked';
        reason := CASE WHEN v_decision = 'currency_not_enabled'
                       THEN 'network_currency_not_enabled'
                       ELSE 'network_funds_unavailable' END;
        RETURN NEXT;
        RETURN;
      END IF;
    END LOOP;
  END IF;

  status := 'ok'; reason := NULL;
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION wallet_hold_preview(text, uuid, text, text, bigint, bigint, bigint) IS
  'Anticipa wallet_hold_retain para una venta del nodo app.current_tenant_id sin bloquear ni escribir: ok | blocked (reason = regla STW02 del primer nivel que falla) | exempt (la cuenta propia del nodo, con el criterio de wallet_hold_is_own_account: no retiene nada ni exige cartera) | unknown (parámetros inválidos, o cuenta no resoluble fuera del modo off). p_provider_account_id NULL = la cuenta que la bóveda resuelve para el nodo, o la raíz si no hay (credenciales de entorno). Nunca montos, saldos ni qué nivel falló. p_at_counter_minor: lo que el cliente paga en el mostrador, incluido en la venta y el neto, que no se retiene. Ver db/migrations/0060 y 0117.';

REVOKE ALL ON FUNCTION wallet_hold_preview(text, uuid, text, text, bigint, bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wallet_hold_preview(text, uuid, text, text, bigint, bigint, bigint) TO app_user;

CREATE OR REPLACE FUNCTION wallet_hold_report_block(p_order_id UUID)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  me          UUID;
  ord         RECORD;
  v_currency  TEXT;
  v_owner     RECORD;
  v_net       BIGINT;
  v_vertical  TEXT;
  v_cost      NUMERIC;
  v_reason    TEXT;
  anc         public.agency_portfolios;
  v_decision  TEXT;
  r           RECORD;
BEGIN
  me := public.wallet_hold_current_tenant();

  SELECT o.id, o.currency, o.provider, o.provider_account_id, o.order_number,
         o.selected_offer, o.search_criteria
    INTO ord
    FROM public.orders o
   WHERE o.id = p_order_id AND o.tenant_id = me;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_currency := upper(btrim(ord.currency));
  IF v_currency IS NULL OR v_currency !~ '^[A-Z]{3}$' OR public.wallet_hold_mode(me) <> 'enforce' THEN
    RETURN;
  END IF;

  SELECT * INTO v_owner FROM public.wallet_hold_owner(me, ord.provider, ord.provider_account_id);
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_vertical := COALESCE(ord.search_criteria ->> 'vertical', 'flights');
  v_net := public.wallet_hold_net(ord.selected_offer, v_currency, v_vertical);

  FOR r IN SELECT * FROM public.wallet_hold_chain(me, v_owner.owner_level) LOOP
    v_reason := NULL;
    v_cost := NULL;
    IF v_net IS NOT NULL THEN
      v_cost := public.wallet_hold_level_cost(me, v_vertical, v_net, r.lvl, v_currency)
                - public.wallet_hold_at_counter(ord.selected_offer, v_currency);
      IF v_cost < 1 OR v_cost > 9007199254740991 OR v_cost <> trunc(v_cost) THEN
        v_cost := NULL;
      END IF;
    END IF;

    IF v_cost IS NULL THEN
      v_reason := 'network_cost_unavailable';
    ELSE
      SELECT ap.* INTO anc
        FROM public.agency_portfolios ap
       WHERE ap.tenant_id = r.tenant_id AND ap.currency = v_currency;
      v_decision := public.wallet_hold_decide(anc, v_cost::bigint);
      IF v_decision = 'currency_not_enabled' THEN
        v_reason := 'network_currency_not_enabled';
      ELSIF v_decision <> 'ok' THEN
        v_reason := 'network_funds_unavailable';
      END IF;
    END IF;

    IF v_reason IS NOT NULL THEN
      -- Dos reportes a la vez de la misma orden no duplican el aviso.
      PERFORM pg_advisory_xact_lock(hashtextextended('wallet_hold_report_block:' || ord.id::text, 0));
      IF NOT EXISTS (
        SELECT 1
          FROM public.domain_events e
         WHERE e.tenant_id = r.tenant_id
           AND e.event_type = 'portfolio.network_hold.blocked'
           AND e.aggregate_type = 'order'
           AND e.aggregate_id = ord.id::text
      ) THEN
        PERFORM public.wallet_hold_emit(
          r.tenant_id, NULL, 'portfolio.network_hold.blocked', ord.id,
          jsonb_build_object(
            'orderId', ord.id,
            'orderNumber', ord.order_number,
            'originTenantId', me,
            'depth', r.depth,
            'currency', v_currency,
            'reason', v_reason,
            'amountMinor', v_cost,
            'source', 'db:wallet_hold_report_block'
          ));
      END IF;
      RETURN;
    END IF;
  END LOOP;
END;
$$;

DROP FUNCTION wallet_hold_report_preview_block(text, uuid, text, text, bigint, bigint);

CREATE FUNCTION wallet_hold_report_preview_block(
  p_provider_code        TEXT,
  p_provider_account_id  UUID,
  p_vertical             TEXT,
  p_currency             TEXT,
  p_sale_minor           BIGINT,
  p_net_minor            BIGINT,
  p_at_counter_minor     BIGINT DEFAULT 0
)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  me          UUID;
  v_owner     RECORD;
  v_cost      NUMERIC;
  v_reason    TEXT;
  anc         public.agency_portfolios;
  v_decision  TEXT;
  r           RECORD;
BEGIN
  me := public.wallet_hold_current_tenant();

  IF p_sale_minor IS NULL OR p_sale_minor < 1 OR p_sale_minor > 9007199254740991
     OR (p_net_minor IS NOT NULL AND (p_net_minor < 1 OR p_net_minor > 9007199254740991))
     OR p_at_counter_minor IS NULL OR p_at_counter_minor < 0 OR p_at_counter_minor >= p_sale_minor
     OR p_currency IS NULL OR p_currency !~ '^[A-Z]{3}$'
     OR p_vertical IS NULL OR p_vertical !~ '^[a-z_]{1,32}$'
     OR p_provider_code IS NULL OR btrim(p_provider_code) = ''
     OR public.wallet_hold_mode(me) <> 'enforce' THEN
    RETURN;
  END IF;

  SELECT * INTO v_owner FROM public.wallet_hold_owner(me, p_provider_code, p_provider_account_id);
  IF NOT FOUND THEN
    RETURN;
  END IF;

  FOR r IN SELECT * FROM public.wallet_hold_chain(me, v_owner.owner_level) LOOP
    v_reason := NULL;
    v_cost := NULL;
    IF p_net_minor IS NOT NULL THEN
      v_cost := public.wallet_hold_level_cost(me, p_vertical, p_net_minor, r.lvl, p_currency)
                - p_at_counter_minor;
      IF v_cost < 1 OR v_cost > 9007199254740991 OR v_cost <> trunc(v_cost) THEN
        v_cost := NULL;
      END IF;
    END IF;

    IF v_cost IS NULL THEN
      v_reason := 'network_cost_unavailable';
    ELSE
      SELECT ap.* INTO anc
        FROM public.agency_portfolios ap
       WHERE ap.tenant_id = r.tenant_id AND ap.currency = p_currency;
      v_decision := public.wallet_hold_decide(anc, v_cost::bigint);
      IF v_decision = 'currency_not_enabled' THEN
        v_reason := 'network_currency_not_enabled';
      ELSIF v_decision <> 'ok' THEN
        v_reason := 'network_funds_unavailable';
      END IF;
    END IF;

    IF v_reason IS NOT NULL THEN
      -- Dos PreBooks a la vez del mismo nodo no duplican el aviso.
      PERFORM pg_advisory_xact_lock(hashtextextended(
        'wallet_hold_report_preview_block:' || r.tenant_id::text || ':' || me::text || ':' || p_currency,
        0));
      IF NOT EXISTS (
        SELECT 1
          FROM public.domain_events e
         WHERE e.aggregate_type = 'tenant'
           AND e.aggregate_id = me::text
           AND e.tenant_id = r.tenant_id
           AND e.event_type = 'portfolio.network_hold.blocked'
           AND e.payload ->> 'currency' = p_currency
           AND e.occurred_at > now() - interval '24 hours'
      ) THEN
        INSERT INTO public.domain_events
          (tenant_id, actor_user_id, event_type, aggregate_type, aggregate_id, payload)
        VALUES
          (r.tenant_id, NULL, 'portfolio.network_hold.blocked', 'tenant', me::text,
           jsonb_build_object(
             'originTenantId', me,
             'depth', r.depth,
             'currency', p_currency,
             'reason', v_reason,
             'amountMinor', v_cost,
             'stage', 'prebook',
             'source', 'db:wallet_hold_report_preview_block'
           ));
      END IF;
      RETURN;
    END IF;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION wallet_hold_report_preview_block(text, uuid, text, text, bigint, bigint, bigint) IS
  'Deja portfolio.network_hold.blocked (aggregate = el nodo app.current_tenant_id, actor NULL, sin nombres, stage prebook) en el tenant del primer nivel de la red que bloquearía la venta, derivado como wallet_hold_preview y sin bloquear. Uno por (ancestro, nodo, moneda) cada 24 h; fuera de enforce, con parámetros inválidos, una cuenta que no se resuelve o sin bloqueo, no hace nada. p_at_counter_minor: lo que el cliente paga en el mostrador, incluido en la venta y el neto, que no se retiene. Ver db/migrations/0060 y 0117.';

REVOKE ALL ON FUNCTION wallet_hold_report_preview_block(text, uuid, text, text, bigint, bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wallet_hold_report_preview_block(text, uuid, text, text, bigint, bigint, bigint) TO app_user;

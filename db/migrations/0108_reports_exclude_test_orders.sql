-- 0108_reports_exclude_test_orders.sql
-- (CAMP-67, docs/qa/02-campana-2026-12.md)
--
-- Las reservas contra la cuenta de pruebas de un proveedor (selected_offer.provider.environment =
-- 'test') no son ventas. Reportes ya las excluye (LIVE_ORDER, CAMP-09), pero Mi Red y el resumen,
-- la tendencia y el ranking de la consola de la plataforma las seguían contando: los 954,88 BRL
-- del sandbox de LATAM aparecían como vendidos. Las cuatro funciones se redefinen idénticas salvo
-- por ese filtro. CREATE OR REPLACE conserva dueño y permisos.

CREATE OR REPLACE FUNCTION network_sales_summary(p_root_tenant_id UUID)
RETURNS TABLE (
  t_id                UUID,
  t_name              TEXT,
  t_type              TEXT,
  t_depth             INT,
  orders_total        BIGINT,
  orders_confirmed    BIGINT,
  quotations_total    BIGINT
)
LANGUAGE sql SECURITY DEFINER STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH root AS (SELECT path FROM tenants WHERE id = p_root_tenant_id),
  net AS (
    SELECT t.id, t.name, t.tenant_type, nlevel(t.path) AS depth
    FROM tenants t CROSS JOIN root
    WHERE t.path OPERATOR(public.<@) root.path   -- descendientes-o-igual del root
  )
  SELECT
    n.id,
    n.name,
    n.tenant_type,
    n.depth,
    COALESCE(o.cnt, 0),
    COALESCE(o.confirmed, 0),
    COALESCE(q.cnt, 0)
  FROM net n
  LEFT JOIN (
    SELECT tenant_id,
           count(*)                                                       AS cnt,
           count(*) FILTER (WHERE status IN ('confirmed', 'ticketed'))    AS confirmed
    FROM orders o
    WHERE (o.selected_offer #>> '{provider,environment}') IS DISTINCT FROM 'test'
    GROUP BY tenant_id
  ) o ON o.tenant_id = n.id
  LEFT JOIN (
    SELECT tenant_id, count(*) AS cnt
    FROM quotations
    GROUP BY tenant_id
  ) q ON q.tenant_id = n.id
  ORDER BY n.depth, n.name;
$$;

CREATE OR REPLACE FUNCTION platform_overview_orders(p_root UUID, p_from TIMESTAMPTZ, p_to TIMESTAMPTZ)
RETURNS TABLE (
  currency          TEXT,
  provider          TEXT,
  declared_vertical TEXT,
  status            TEXT,
  orders            BIGINT,
  amount_minor      NUMERIC
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  PERFORM public.platform_console_require_superadmin();
  PERFORM public.platform_console_check_period(p_from, p_to);

  RETURN QUERY
    SELECT upper(btrim(o.currency))::text,
           o.provider::text,
           (o.search_criteria ->> 'vertical')::text,
           o.status::text,
           count(*)::bigint,
           COALESCE(sum(o.total_amount), 0)::numeric
      FROM public.orders o
      JOIN public.platform_console_scope(p_root) s ON s.tenant_id = o.tenant_id
     WHERE o.created_at >= p_from
       AND o.created_at <  p_to
       AND (o.selected_offer #>> '{provider,environment}') IS DISTINCT FROM 'test'
     GROUP BY 1, 2, 3, 4;
END;
$$;

CREATE OR REPLACE FUNCTION platform_overview_trend(
  p_root UUID,
  p_from TIMESTAMPTZ,
  p_to   TIMESTAMPTZ,
  p_tz   TEXT
)
RETURNS TABLE (
  month        TEXT,
  currency     TEXT,
  orders       BIGINT,
  amount_minor NUMERIC
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  PERFORM public.platform_console_require_superadmin();
  PERFORM public.platform_console_check_period(p_from, p_to);

  RETURN QUERY
    SELECT to_char(o.created_at AT TIME ZONE p_tz, 'YYYY-MM')::text,
           upper(btrim(o.currency))::text,
           count(*)::bigint,
           COALESCE(sum(o.total_amount), 0)::numeric
      FROM public.orders o
      JOIN public.platform_console_scope(p_root) s ON s.tenant_id = o.tenant_id
     WHERE o.created_at >= p_from
       AND o.created_at <  p_to
       AND (o.selected_offer #>> '{provider,environment}') IS DISTINCT FROM 'test'
       AND o.status IN ('confirmed', 'ticketed')
     GROUP BY 1, 2;
END;
$$;

CREATE OR REPLACE FUNCTION platform_overview_top_nodes(
  p_root  UUID,
  p_from  TIMESTAMPTZ,
  p_to    TIMESTAMPTZ,
  p_limit INTEGER
)
RETURNS TABLE (
  tenant_id    UUID,
  name         TEXT,
  slug         TEXT,
  tenant_type  TEXT,
  is_branch    BOOLEAN,
  status       TEXT,
  orders_total BIGINT,
  currency     TEXT,
  orders       BIGINT,
  amount_minor NUMERIC
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  PERFORM public.platform_console_require_superadmin();
  PERFORM public.platform_console_check_period(p_from, p_to);

  RETURN QUERY
    WITH confirmed AS (
      SELECT o.tenant_id AS node,
             upper(btrim(o.currency)) AS cur,
             o.total_amount AS amount
        FROM public.orders o
        JOIN public.platform_console_scope(p_root) s ON s.tenant_id = o.tenant_id
       WHERE o.created_at >= p_from
         AND o.created_at <  p_to
         AND (o.selected_offer #>> '{provider,environment}') IS DISTINCT FROM 'test'
         AND o.status IN ('confirmed', 'ticketed')
    ),
    ranked AS (
      SELECT c.node, count(*) AS n
        FROM confirmed c
        JOIN public.tenants t ON t.id = c.node
       GROUP BY c.node, t.name
       ORDER BY count(*) DESC, t.name, c.node
       LIMIT LEAST(GREATEST(COALESCE(p_limit, 10), 1), 50)
    )
    SELECT t.id,
           t.name::text,
           t.slug::text,
           t.tenant_type::text,
           t.is_branch,
           t.status::text,
           r.n::bigint,
           c.cur::text,
           count(*)::bigint,
           COALESCE(sum(c.amount), 0)::numeric
      FROM ranked r
      JOIN public.tenants t ON t.id = r.node
      JOIN confirmed c      ON c.node = r.node
     GROUP BY t.id, t.name, t.slug, t.tenant_type, t.is_branch, t.status, r.n, c.cur
     ORDER BY r.n DESC, t.name, t.id, c.cur;
END;
$$;

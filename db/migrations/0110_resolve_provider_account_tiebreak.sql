-- 0110_resolve_provider_account_tiebreak.sql
--
-- resolve_provider_account (0012) ordenaba sólo por nlevel(t.path) DESC. Un nodo con dos cuentas
-- activas del mismo proveedor (labels 'default' y 'backup', por ejemplo) empataba, y LIMIT 1 elegía
-- según el plan de ejecución: la misma búsqueda podía salir con una cuenta y la reserva con la otra,
-- y la post-venta queda atada a la cuenta con la que se reservó (0045). Se redefine idéntica salvo
-- por el desempate: dentro del mismo nivel gana 'default', luego la más antigua, luego el id.
--
-- search_path endurecido como el resto de las funciones SECURITY DEFINER recientes: con `public`
-- solo, un esquema temporal podía sombrear tablas u operadores. CREATE OR REPLACE conserva dueño y
-- permisos; el GRANT se repite porque 0012 lo dio explícito.

CREATE OR REPLACE FUNCTION resolve_provider_account(p_tenant_id UUID, p_provider_code TEXT)
RETURNS provider_accounts
LANGUAGE sql SECURITY DEFINER STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH me AS (SELECT path FROM public.tenants WHERE id = p_tenant_id)
  SELECT pa.*
  FROM public.provider_accounts pa
  JOIN public.tenants t ON t.id = pa.tenant_id
  CROSS JOIN me
  WHERE pa.provider_code = p_provider_code
    AND pa.status = 'active'
    AND (
      pa.tenant_id = p_tenant_id
      OR (t.path OPERATOR(public.@>) me.path AND pa.is_inheritable = TRUE)
    )
  ORDER BY public.nlevel(t.path) DESC,
           (pa.label = 'default') DESC,
           pa.created_at ASC,
           pa.id ASC
  LIMIT 1;
$$;

COMMENT ON FUNCTION resolve_provider_account(UUID, TEXT) IS
  'Cuenta BYOC activa para (tenant, proveedor): la propia o la del ancestro heredable más cercano. En el mismo nivel gana label = ''default'', luego created_at y luego id (0110), para que la resolución sea determinista.';

GRANT EXECUTE ON FUNCTION resolve_provider_account(UUID, TEXT) TO app_user;

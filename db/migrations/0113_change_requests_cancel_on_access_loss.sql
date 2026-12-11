-- 0113 — Las solicitudes de un supervisado se cancelan solas cuando pierde el acceso
--
-- Una solicitud pendiente (platform_change_requests, 0092) se aplica al aprobarse con el actor de
-- quien la pidió. Si a esa persona le quitaron el acceso de superadmin (revoke en el panel, rol o
-- estado cambiado por SQL) o le suspendieron la cuenta, la solicitud seguía pendiente y un pleno
-- podía aprobarla después: se aplicaba a nombre de alguien que ya no tiene acceso.
--
-- Se hace con triggers y no en cada servicio porque la cuenta se pierde por varios caminos (quitar
-- acceso desde Plataforma → Superadmins, suspender la cuenta desde Plataforma → Usuarios, SQL
-- directo, tools/seed-superadmin) y todos tienen que cancelarlas en la MISMA transacción. La función
-- es SECURITY DEFINER porque quien pierde el acceso puede perderlo por una solicitud aprobada que se
-- aplica con el actor de quien la pidió, un supervisado: la RLS de 0092 sólo le deja cancelar las
-- propias, y sin esto el revoke entero fallaba.
--
-- Cada solicitud cancelada deja `platform.change_request.cancelled` con `reason =
-- 'requester_lost_access'`, como las que cancela la persona (sin `decided_by`).

CREATE FUNCTION cancel_change_requests_of(p_user UUID)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor    UUID;
  v_platform UUID;
  v_count    integer := 0;
  v_row      RECORD;
BEGIN
  IF current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_actor := current_setting('app.current_user_id', true)::uuid;
  END IF;
  SELECT t.id INTO v_platform FROM public.tenants t WHERE t.tenant_type = 'platform' LIMIT 1;

  FOR v_row IN
    UPDATE public.platform_change_requests r
       SET status = 'cancelled',
           decided_at = now(),
           decision_note = 'Se canceló sola: quien la pidió ya no tiene acceso a la plataforma.'
     WHERE r.requested_by = p_user
       AND r.status = 'pending'
    RETURNING r.id, r.kind, r.summary
  LOOP
    INSERT INTO public.domain_events (tenant_id, actor_user_id, event_type, aggregate_type, aggregate_id, payload)
    VALUES (
      v_platform,
      v_actor,
      'platform.change_request.cancelled',
      'change_request',
      v_row.id::text,
      jsonb_build_object(
        'kind', v_row.kind,
        'summary', v_row.summary,
        'requestedBy', p_user,
        'reason', 'requester_lost_access'
      )
    );
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION cancel_change_requests_of(UUID) FROM PUBLIC;

COMMENT ON FUNCTION cancel_change_requests_of(UUID) IS
  'Cancela las solicitudes pendientes de p_user (perdió el acceso de superadmin o se suspendió su cuenta) y deja platform.change_request.cancelled por cada una. Sólo la llaman los triggers de 0113.';

CREATE FUNCTION cancel_change_requests_on_access_loss()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- IF y no un PERFORM con WHERE: OLD.user_id no existe en users y fallaría al evaluarse.
  IF TG_TABLE_NAME = 'users' THEN
    PERFORM public.cancel_change_requests_of(OLD.id);
  ELSE
    PERFORM public.cancel_change_requests_of(OLD.user_id);
  END IF;
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION cancel_change_requests_on_access_loss() IS
  'Trigger de 0113: una membership superadmin activa deja de serlo (quitada, suspendida, otro rol o borrada) o una cuenta deja de estar activa: sus solicitudes pendientes se cancelan en la misma transacción.';

-- WHEN en el trigger: memberships cambia seguido y sólo importan las de superadmin activas.
CREATE TRIGGER memberships_cancel_change_requests
  AFTER UPDATE OF status, role ON memberships
  FOR EACH ROW
  WHEN (OLD.role = 'superadmin' AND OLD.status = 'active'
        AND (NEW.status <> 'active' OR NEW.role <> 'superadmin'))
  EXECUTE FUNCTION cancel_change_requests_on_access_loss();

CREATE TRIGGER memberships_cancel_change_requests_on_delete
  AFTER DELETE ON memberships
  FOR EACH ROW
  WHEN (OLD.role = 'superadmin' AND OLD.status = 'active')
  EXECUTE FUNCTION cancel_change_requests_on_access_loss();

CREATE TRIGGER users_cancel_change_requests
  AFTER UPDATE OF status ON users
  FOR EACH ROW
  WHEN (OLD.status = 'active' AND NEW.status <> 'active')
  EXECUTE FUNCTION cancel_change_requests_on_access_loss();

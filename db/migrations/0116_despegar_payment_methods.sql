-- 0116_despegar_payment_methods.sql
-- Tablero de formas de pago (docs/platform/23-tablero-formas-de-pago.md).
--
-- Despegar hoteles reserva con tres formas de pago (cuenta corriente, pago diferido y tarjeta
-- tokenizada), pero el catálogo de gobierno sólo tenía la tarjeta y el API no exigía ninguna: el
-- interruptor no hacía nada. El API pasa a exigirlas en el PreBook y en el Book.
--
-- En el gobierno, lo que nadie decide está APAGADO. Para no cortar las ventas que hoy salen a cuenta
-- corriente o con pago diferido, acá se encienden las dos donde el proveedor ya está encendido: en
-- cada perfil y en cada regla a mano. Lo que ya tenga una decisión no se toca.
--
-- Actividades (`despegar-activities`) también entra al catálogo y nace apagada: nunca se vendió.
--
-- Cada cambio deja su evento en domain_events (actor NULL = migración).

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    INSERT INTO governance_profile_items (profile_id, provider_code, payment_method, enabled)
    SELECT i.profile_id, i.provider_code, m.method, true
    FROM governance_profile_items i
    CROSS JOIN (VALUES ('current_account'), ('deferred')) AS m(method)
    WHERE i.provider_code = 'despegar-hotels' AND i.payment_method = '' AND i.enabled
    ON CONFLICT (profile_id, provider_code, payment_method) DO NOTHING
    RETURNING profile_id, payment_method
  LOOP
    INSERT INTO domain_events (tenant_id, actor_user_id, event_type, aggregate_type, aggregate_id, payload)
    VALUES (
      NULL,
      NULL,
      'platform.provider_governance.profile.updated',
      'governance',
      r.profile_id::text,
      jsonb_build_object(
        'source', 'migration 0116',
        'reason', 'Forma de pago que Despegar ya usaba y ahora se gobierna: encendida para no cortar ventas',
        'provider', 'despegar-hotels',
        'method', r.payment_method,
        'enabled', true
      )
    );
  END LOOP;

  FOR r IN
    INSERT INTO payment_method_rules (provider_code, payment_method, tenant_id, enabled, reason)
    SELECT e.provider_code, m.method, e.tenant_id, true,
           'Encendida por la migración 0116: Despegar ya reservaba con esta forma de pago'
    FROM provider_enablement e
    CROSS JOIN (VALUES ('current_account'), ('deferred')) AS m(method)
    WHERE e.provider_code = 'despegar-hotels' AND e.enabled
    ON CONFLICT DO NOTHING
    RETURNING tenant_id, payment_method
  LOOP
    INSERT INTO domain_events (tenant_id, actor_user_id, event_type, aggregate_type, aggregate_id, payload)
    VALUES (
      NULL,
      NULL,
      'platform.provider_governance.rule.updated',
      'governance',
      'despegar-hotels.' || r.payment_method || '@' || COALESCE(r.tenant_id::text, 'global'),
      jsonb_build_object(
        'source', 'migration 0116',
        'reason', 'Forma de pago que Despegar ya usaba y ahora se gobierna: encendida para no cortar ventas',
        'provider', 'despegar-hotels',
        'method', r.payment_method,
        'targetTenantId', r.tenant_id,
        'enabled', true
      )
    );
  END LOOP;
END;
$$;

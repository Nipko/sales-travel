-- 0102_latam_card_off.sql
-- (QA-H-46; plan de pruebas SUP-14; decisión del founder 2026-11-30)
--
-- La siembra del gobierno (0089, `governance_bootstrap`) dejó ENCENDIDA la tarjeta digitada de LATAM
-- (`latam-ndc` + `card`): el PAN y el CVV pasan por nuestro servidor, fuera de PCI SAQ-A, y CLAUDE.md
-- exige sólo checkout alojado en fase 1. La doc 17 ya decía «apagada salvo que el superadmin la
-- encienda». El código deja de sembrarla; acá se apaga donde quedó encendida.
--
-- Para que LATAM no se quede sin forma de cobro, donde un perfil tenía la tarjeta encendida se
-- enciende el enlace de pago de LATAM (`payment_link`, SAQ-A: la tarjeta la digita el pagador en el
-- sitio de LATAM). Las reglas a mano del superadmin que la encendían también se apagan. Quien la
-- necesite la vuelve a encender desde Plataforma → Gobierno y queda en la auditoría.
--
-- Cada cambio deja su evento en domain_events (actor NULL = migración).

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT i.profile_id, p.name
    FROM governance_profile_items i
    JOIN governance_profiles p ON p.id = i.profile_id
    WHERE i.provider_code = 'latam-ndc' AND i.payment_method = 'card' AND i.enabled
  LOOP
    UPDATE governance_profile_items
    SET enabled = false
    WHERE profile_id = r.profile_id AND provider_code = 'latam-ndc' AND payment_method = 'card';

    INSERT INTO governance_profile_items (profile_id, provider_code, payment_method, enabled)
    VALUES (r.profile_id, 'latam-ndc', 'payment_link', true)
    ON CONFLICT (profile_id, provider_code, payment_method) DO UPDATE SET enabled = true;

    INSERT INTO domain_events (tenant_id, actor_user_id, event_type, aggregate_type, aggregate_id, payload)
    VALUES (
      NULL,
      NULL,
      'governance.profile.update',
      'governance_profile',
      r.profile_id::text,
      jsonb_build_object(
        'source', 'migration 0102',
        'reason', 'QA-H-46: tarjeta digitada de LATAM apagada (fuera de PCI SAQ-A); enlace de pago encendido en su lugar',
        'profile', r.name,
        'changes', jsonb_build_array(
          jsonb_build_object('provider', 'latam-ndc', 'method', 'card', 'enabled', false),
          jsonb_build_object('provider', 'latam-ndc', 'method', 'payment_link', 'enabled', true)
        )
      )
    );
  END LOOP;

  FOR r IN
    SELECT id, tenant_id
    FROM payment_method_rules
    WHERE provider_code = 'latam-ndc' AND payment_method = 'card' AND enabled
  LOOP
    UPDATE payment_method_rules
    SET enabled = false,
        reason = 'Apagada por la migración 0102 (QA-H-46): fuera de PCI SAQ-A',
        updated_by = NULL
    WHERE id = r.id;

    INSERT INTO domain_events (tenant_id, actor_user_id, event_type, aggregate_type, aggregate_id, payload)
    VALUES (
      r.tenant_id,
      NULL,
      'governance.rule.set',
      'payment_method_rule',
      r.id::text,
      jsonb_build_object(
        'source', 'migration 0102',
        'reason', 'QA-H-46: tarjeta digitada de LATAM apagada (fuera de PCI SAQ-A)',
        'provider', 'latam-ndc',
        'method', 'card',
        'enabled', false
      )
    );
  END LOOP;
END;
$$;

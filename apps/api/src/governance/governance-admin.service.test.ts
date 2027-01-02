import { describe, expect, it } from 'vitest';
import { GovernanceAdminService } from './governance-admin.service.js';

/** Sólo la siembra: lo demás del servicio va contra la base. */
function service(flights: { code: string; callPolicy: string }[]): GovernanceAdminService {
  const legacy = { describe: () => ({ allTenants: false, tenantIds: [] }) };
  return new GovernanceAdminService(
    {} as never,
    {} as never,
    {} as never,
    { registeredProviders: () => flights } as never,
    { registeredProviders: () => [] } as never,
    legacy as never,
    legacy as never,
  );
}

describe('GovernanceAdminService.bootstrapItems (siembra del gobierno)', () => {
  const items = service([
    { code: 'latam-ndc', callPolicy: 'always' },
    { code: 'sabre', callPolicy: 'always' },
    { code: 'travelport', callPolicy: 'opt-in' },
  ]).bootstrapItems();
  const item = (provider: string, method: string) =>
    items.find((i) => i.provider === provider && i.method === method);

  it('siembra encendido sólo lo que se usaba: Sabre y sus formas de emisión', () => {
    expect(item('sabre', '')?.enabled).toBe(true);
    for (const method of ['cash', 'on_account', 'invoice']) {
      expect(item('sabre', method)?.enabled).toBe(true);
    }
  });

  it('CAMP-03: Travelport (opt-in, nuevo) nace apagado, proveedor y formas de pago, como el efectivo de LATAM', () => {
    expect(item('travelport', '')?.enabled).toBe(false);
    expect(item('travelport', 'cash')?.enabled).toBe(false);
    expect(item('travelport', 'invoice')?.enabled).toBe(false);
    expect(item('latam-ndc', 'cash')?.enabled).toBe(false);
  });

  it('la tarjeta digitada de LATAM sigue apagada (QA-H-46)', () => {
    expect(item('latam-ndc', 'card')?.enabled).toBe(false);
    expect(item('latam-ndc', 'payment_link')?.enabled).toBe(true);
  });

  it('Despegar se siembra con lo que ya usaba para reservar; actividades nace apagado', () => {
    expect(item('despegar-hotels', 'current_account')?.enabled).toBe(true);
    expect(item('despegar-hotels', 'deferred')?.enabled).toBe(true);
    expect(item('despegar-activities', '')?.enabled).toBe(false);
    expect(item('despegar-activities', 'current_account')?.enabled).toBe(false);
    expect(item('agent-cars', '')?.enabled).toBe(true);
  });
});

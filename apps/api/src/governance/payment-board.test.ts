import {
  GOVERNANCE_CATALOG,
  isGovernedItem,
  isSwitchable,
  PROVIDER_PAYMENT_STUDIES,
} from '@sales-travel/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GovernanceAdminService } from './governance-admin.service.js';

describe('PROVIDER_PAYMENT_STUDIES (lo que ofrece cada API)', () => {
  it('cubre todos los proveedores del catálogo, una vez cada uno', () => {
    expect(PROVIDER_PAYMENT_STUDIES.map((s) => s.provider).sort()).toEqual(
      GOVERNANCE_CATALOG.map((p) => p.code).sort(),
    );
  });

  it('tiene interruptor exactamente lo que el catálogo gobierna', () => {
    for (const study of PROVIDER_PAYMENT_STUDIES) {
      const codes = study.methods.map((m) => m.code);
      expect(new Set(codes).size, study.provider).toBe(codes.length);
      for (const m of study.methods) {
        expect(isSwitchable(m), `${study.provider}/${m.code}`).toBe(
          isGovernedItem({ provider: study.provider, method: m.code }),
        );
      }
      const governed = GOVERNANCE_CATALOG.find((p) => p.code === study.provider);
      for (const g of governed?.paymentMethods ?? []) expect(codes).toContain(g.code);
    }
  });

  it('lo que no está listo para usarse dice por qué', () => {
    for (const study of PROVIDER_PAYMENT_STUDIES) {
      for (const m of study.methods) {
        if (m.integration !== 'integrated')
          expect(m.note, `${study.provider}/${m.code}`).toBeTruthy();
      }
    }
  });
});

const ROOT = '00000000-0000-4000-8000-000000000001';
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

function profileRow(node: string, provider: string, method: string, enabled: boolean) {
  return {
    node_id: node,
    source: 'profile',
    provider_code: provider,
    payment_method: method,
    tenant_id: ROOT,
    lvl: 1,
    enabled,
    profile_id: 'p1',
    profile_name: 'Configuración vigente',
  };
}

/** Responde cada consulta del tablero por lo que la distingue, sin base. */
function service(chain: unknown[], panel?: 'all' | 'sales') {
  const executor = {
    transformQuery: (n: unknown) => n,
    compileQuery: (node: { sqlFragments: readonly string[] }) => ({
      sql: node.sqlFragments.join('?'),
      query: node,
      parameters: [],
    }),
    executeQuery: (q: { sql: string }) => {
      if (q.sql.includes('governance_chain')) return Promise.resolve({ rows: chain });
      if (q.sql.includes('governance_state')) return Promise.resolve({ rows: [{}] });
      if (q.sql.includes('payment_method_rules')) return Promise.resolve({ rows: [] });
      return Promise.resolve({
        rows: [
          { id: ROOT, name: 'Plataforma', tenant_type: 'platform' },
          { id: A, name: 'Agencia A', tenant_type: 'agency' },
          { id: B, name: 'Agencia B', tenant_type: 'agency' },
        ],
      });
    },
    withPlugins: () => executor,
  };
  return new GovernanceAdminService(
    { db: { getExecutor: () => executor } } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { panelLevel: vi.fn(() => panel) } as never,
  );
}

describe('GovernanceAdminService.paymentBoard', () => {
  afterEach(() => vi.unstubAllEnvs());

  const base = [ROOT, A, B].flatMap((n) => [
    profileRow(n, 'sabre', '', true),
    profileRow(n, 'sabre', 'cash', true),
    profileRow(n, 'travelport', 'cash', true),
  ]);

  it('cuenta los nodos con el mismo plegado que las ventas y nombra a los que difieren', async () => {
    const rule = { ...profileRow(B, 'sabre', 'cash', false), source: 'rule', tenant_id: B, lvl: 2 };
    const board = await service([...base, rule]).paymentBoard();
    expect(board).toMatchObject({ bootstrapped: true, nodeCount: 2 });
    const cash = board.providers
      .find((p) => p.provider === 'sabre')
      ?.methods.find((m) => m.code === 'cash');
    expect(cash?.state).toMatchObject({
      decision: { enabled: true, origin: { kind: 'profile' } },
      configured: true,
      enabledNodes: 1,
      exceptionCount: 1,
      exceptions: [{ tenantId: B, name: 'Agencia B', enabled: false }],
    });
  });

  it('encendida con el proveedor apagado: puesta, pero sin efecto en ningún nodo', async () => {
    const board = await service(base).paymentBoard();
    const cash = board.providers
      .find((p) => p.provider === 'travelport')
      ?.methods.find((m) => m.code === 'cash');
    expect(cash?.state).toMatchObject({
      configured: true,
      decision: { enabled: false, origin: { kind: 'provider-off' } },
      enabledNodes: 0,
    });
  });

  it('lo no integrado va sin estado: no hay nada que encender', async () => {
    const board = await service(base).paymentBoard();
    const tbo = board.providers.find((p) => p.provider === 'tbo-hotels');
    expect(tbo?.methods.map((m) => m.state)).toEqual([null, null, null]);
  });

  it('avisa lo que le gana al gobierno: el apagado de operaciones y la variable de actividades', async () => {
    vi.stubEnv('DESPEGAR_ACTIVITIES_ENABLED', '');
    vi.stubEnv('PROVIDERS_DISABLED', 'sabre:ventas');
    const board = await service(base).paymentBoard();
    const of = (code: string) => board.providers.find((p) => p.provider === code)?.blockedBy;
    expect(of('sabre')).toBe('sales-kill-switch');
    expect(of('despegar-activities')).toBe('flag-off');
    expect(of('latam-ndc')).toBeNull();
  });
});

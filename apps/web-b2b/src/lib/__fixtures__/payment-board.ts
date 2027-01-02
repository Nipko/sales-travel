/** Una respuesta de `GET /admin/governance/payment-board` con un caso de cada estado. */
export function boardFixture(): unknown {
  const state = (enabled: boolean, over: Record<string, unknown> = {}) => ({
    decision: { enabled, origin: { kind: 'default' } },
    configured: enabled,
    hasGlobalRule: false,
    enabledNodes: enabled ? 3 : 0,
    exceptions: [],
    exceptionCount: 0,
    ...over,
  });
  const profile = {
    kind: 'profile',
    tenantId: '10000000-0000-4000-8000-000000000001',
    profileId: '20000000-0000-4000-8000-000000000001',
    profileName: 'Configuración vigente',
  };
  const study = {
    apiVersion: 'v1',
    reviewedAt: '2027-01-02',
    review: 'changed',
    reviewNote: 'Hay versiones nuevas.',
    docsPath: 'docs/x.md',
    blockedBy: null,
  };
  const method = (code: string, label: string, over: Record<string, unknown> = {}) => ({
    code,
    label,
    description: `Descripción de ${label}.`,
    apiName: code.toUpperCase(),
    moment: 'issue',
    pci: 'none',
    integration: 'integrated',
    state: state(true),
    ...over,
  });
  return {
    bootstrapped: true,
    nodeCount: 3,
    providers: [
      {
        ...study,
        provider: 'latam-ndc',
        label: 'LATAM NDC',
        vertical: 'flights',
        state: state(true, { decision: { enabled: true, origin: profile } }),
        methods: [
          method('payment_link', 'Enlace de pago LATAM', {
            pci: 'saq-a',
            state: state(true, {
              decision: { enabled: true, origin: { kind: 'rule', tenantId: null } },
              hasGlobalRule: true,
              enabledNodes: 2,
              exceptionCount: 1,
              exceptions: [
                {
                  tenantId: '10000000-0000-4000-8000-000000000002',
                  name: 'Agencia Sur',
                  enabled: false,
                },
              ],
            }),
          }),
          method('card', 'Tarjeta digitada', { pci: 'out-of-scope', state: state(false) }),
        ],
      },
      {
        ...study,
        provider: 'travelport',
        label: 'Travelport',
        vertical: 'flights',
        state: state(false),
        methods: [
          method('cash', 'Emisión en efectivo', {
            state: state(false, {
              configured: true,
              decision: { enabled: false, origin: { kind: 'provider-off' } },
            }),
          }),
          method('check', 'Cheque', {
            integration: 'not-integrated',
            note: 'Sólo GDS.',
            state: null,
          }),
        ],
      },
      {
        ...study,
        provider: 'tbo-hotels',
        label: 'TBO hoteles',
        vertical: 'hotels',
        state: state(true),
        methods: [
          method('agency_limit', 'Cupo de la agencia', {
            integration: 'settlement',
            moment: 'book',
            state: null,
          }),
        ],
      },
    ],
  };
}

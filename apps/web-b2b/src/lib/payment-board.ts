import { ruleChangeDialog, type GovernanceOrigin, type GovernanceVertical } from './governance';
import type { EnablementChangeDialog } from './provider-enablement';

/**
 * El tablero de formas de pago, lado del navegador (docs/platform/23-tablero-formas-de-pago.md): lo
 * que ofrece cada API para pagar, si se puede encender y dónde está encendido. Espejo de
 * `GET /admin/governance/payment-board`. Los cambios van por las reglas globales de siempre.
 */

export type PaymentIntegration =
  | 'integrated'
  | 'partial'
  | 'settlement'
  | 'not-integrated'
  | 'unconfirmed';
export type PaymentMoment = 'book' | 'after-booking' | 'issue' | 'destination';
export type OfferPciScope = 'none' | 'saq-a' | 'out-of-scope' | 'unknown';
export type ApiReviewStatus = 'current' | 'changed' | 'unverifiable';
export type BlockedBy = 'kill-switch' | 'sales-kill-switch' | 'flag-off';

export interface BoardException {
  readonly tenantId: string;
  readonly name: string;
  readonly enabled: boolean;
}

export interface BoardState {
  readonly enabled: boolean;
  readonly origin: GovernanceOrigin;
  readonly configured: boolean;
  readonly hasGlobalRule: boolean;
  readonly enabledNodes: number;
  readonly exceptions: readonly BoardException[];
  readonly exceptionCount: number;
}

export interface BoardMethod {
  readonly code: string;
  readonly label: string;
  readonly description: string;
  readonly apiName: string;
  readonly moment: PaymentMoment;
  readonly pci: OfferPciScope;
  readonly integration: PaymentIntegration;
  readonly note: string | null;
  /** `null`: la API la ofrece, pero no hay nada que encender. */
  readonly state: BoardState | null;
}

export interface BoardProvider {
  readonly provider: string;
  readonly label: string;
  readonly vertical: GovernanceVertical;
  readonly apiVersion: string;
  readonly reviewedAt: string;
  readonly review: ApiReviewStatus;
  readonly reviewNote: string;
  readonly docsPath: string;
  readonly blockedBy: BlockedBy | null;
  readonly state: BoardState;
  readonly methods: readonly BoardMethod[];
}

export interface PaymentBoard {
  readonly bootstrapped: boolean;
  readonly nodeCount: number;
  readonly providers: readonly BoardProvider[];
}

// ---------------------------------------------------------------------------------------------
// Lectura: como en el resto del gobierno, una respuesta incompleta se rechaza ENTERA
// ---------------------------------------------------------------------------------------------

type Raw = Record<string, unknown>;

const VERTICALS = ['flights', 'hotels', 'cars', 'activities'] as const;
const INTEGRATIONS = [
  'integrated',
  'partial',
  'settlement',
  'not-integrated',
  'unconfirmed',
] as const;
const MOMENTS = ['book', 'after-booking', 'issue', 'destination'] as const;
const PCI = ['none', 'saq-a', 'out-of-scope', 'unknown'] as const;
const REVIEWS = ['current', 'changed', 'unverifiable'] as const;
const BLOCKS = ['kill-switch', 'sales-kill-switch', 'flag-off'] as const;

function isRecord(v: unknown): v is Raw {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function oneOf<T extends string>(v: unknown, allowed: readonly T[]): v is T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v);
}
function isCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}
function allOf<T>(v: unknown, parse: (x: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: T[] = [];
  for (const item of v) {
    const parsed = parse(item);
    if (parsed === undefined) return undefined;
    out.push(parsed);
  }
  return out;
}

function parseOrigin(v: unknown): GovernanceOrigin | undefined {
  if (!isRecord(v)) return undefined;
  const { kind, tenantId, profileId, profileName } = v;
  if (kind === 'default' || kind === 'provider-off') return { kind };
  if (kind === 'rule' && (tenantId === null || typeof tenantId === 'string')) {
    return { kind, tenantId };
  }
  if (
    kind === 'profile' &&
    typeof tenantId === 'string' &&
    typeof profileId === 'string' &&
    typeof profileName === 'string'
  ) {
    return { kind, tenantId, profileId, profileName };
  }
  return undefined;
}

function parseException(v: unknown): BoardException | undefined {
  if (!isRecord(v)) return undefined;
  const { tenantId, name, enabled } = v;
  if (typeof tenantId !== 'string' || typeof name !== 'string' || typeof enabled !== 'boolean') {
    return undefined;
  }
  return { tenantId, name, enabled };
}

function parseState(v: unknown): BoardState | undefined {
  if (!isRecord(v) || !isRecord(v['decision'])) return undefined;
  const { configured, hasGlobalRule, enabledNodes, exceptionCount } = v;
  const { enabled } = v['decision'];
  const origin = parseOrigin(v['decision']['origin']);
  const exceptions = allOf(v['exceptions'], parseException);
  if (typeof enabled !== 'boolean' || origin === undefined || exceptions === undefined) {
    return undefined;
  }
  if (typeof configured !== 'boolean' || typeof hasGlobalRule !== 'boolean') return undefined;
  if (!isCount(enabledNodes) || !isCount(exceptionCount)) return undefined;
  return {
    enabled,
    origin,
    configured,
    hasGlobalRule,
    enabledNodes,
    exceptions,
    exceptionCount,
  };
}

function parseMethod(v: unknown): BoardMethod | undefined {
  if (!isRecord(v)) return undefined;
  const { code, label, description, apiName, moment, pci, integration, note } = v;
  if (typeof code !== 'string' || typeof label !== 'string') return undefined;
  if (typeof description !== 'string' || typeof apiName !== 'string') return undefined;
  if (!oneOf(moment, MOMENTS) || !oneOf(pci, PCI) || !oneOf(integration, INTEGRATIONS)) {
    return undefined;
  }
  if (note !== undefined && typeof note !== 'string') return undefined;
  const state = v['state'] === null ? null : parseState(v['state']);
  if (state === undefined) return undefined;
  return { code, label, description, apiName, moment, pci, integration, note: note ?? null, state };
}

function parseProvider(v: unknown): BoardProvider | undefined {
  if (!isRecord(v)) return undefined;
  const { provider, label, vertical, apiVersion, reviewedAt, review, reviewNote, docsPath } = v;
  const blockedBy = v['blockedBy'];
  if (typeof provider !== 'string' || typeof label !== 'string') return undefined;
  if (typeof apiVersion !== 'string' || typeof reviewedAt !== 'string') return undefined;
  if (typeof reviewNote !== 'string' || typeof docsPath !== 'string') return undefined;
  if (!oneOf(vertical, VERTICALS) || !oneOf(review, REVIEWS)) return undefined;
  if (blockedBy !== null && !oneOf(blockedBy, BLOCKS)) return undefined;
  const state = parseState(v['state']);
  const methods = allOf(v['methods'], parseMethod);
  if (state === undefined || methods === undefined) return undefined;
  return {
    provider,
    label,
    vertical,
    apiVersion,
    reviewedAt,
    review,
    reviewNote,
    docsPath,
    blockedBy,
    state,
    methods,
  };
}

export function parsePaymentBoard(v: unknown): PaymentBoard | undefined {
  if (!isRecord(v)) return undefined;
  const { bootstrapped, nodeCount } = v;
  const providers = allOf(v['providers'], parseProvider);
  if (typeof bootstrapped !== 'boolean' || !isCount(nodeCount) || providers === undefined) {
    return undefined;
  }
  return { bootstrapped, nodeCount, providers };
}

// ---------------------------------------------------------------------------------------------
// Lo que se lee en pantalla
// ---------------------------------------------------------------------------------------------

export const VERTICAL_LABELS: Readonly<Record<GovernanceVertical, string>> = {
  flights: 'Vuelos',
  hotels: 'Hoteles',
  cars: 'Autos',
  activities: 'Actividades',
};

export const MOMENT_LABELS: Readonly<Record<PaymentMoment, string>> = {
  book: 'Al reservar',
  'after-booking': 'Después de reservar',
  issue: 'Al emitir',
  destination: 'En destino',
};

export const OFFER_PCI_LABELS: Readonly<Record<OfferPciScope, string>> = {
  none: 'Sin tarjeta',
  'saq-a': 'PCI SAQ-A',
  'out-of-scope': 'Fuera de SAQ-A',
  unknown: 'PCI por confirmar',
};

export const INTEGRATION_LABELS: Readonly<Record<PaymentIntegration, string>> = {
  integrated: 'Integrada',
  partial: 'Incompleta',
  settlement: 'Va con el proveedor',
  'not-integrated': 'Sin integrar',
  unconfirmed: 'Por confirmar',
};

export const REVIEW_LABELS: Readonly<Record<ApiReviewStatus, string>> = {
  current: 'Sin cambios',
  changed: 'Con cambios',
  unverifiable: 'No se pudo comprobar',
};

export const BLOCKED_LABELS: Readonly<Record<BlockedBy, string>> = {
  'kill-switch': 'Apagado de emergencia por operaciones. Le gana a este tablero.',
  'sales-kill-switch': 'Ventas frenadas por operaciones. Le gana a este tablero.',
  'flag-off':
    'El servidor lo tiene apagado (DESPEGAR_ACTIVITIES_ENABLED). Encenderlo aquí no alcanza.',
};

/** Qué hace hoy una forma de pago para la plataforma. */
export type MethodStatus = 'on' | 'off' | 'no-effect' | 'unavailable';

/** Encendida y además usable: con su proveedor encendido y sin un apagado por encima. */
export function methodStatus(provider: BoardProvider, method: BoardMethod): MethodStatus {
  const usable = provider.state.enabled && provider.blockedBy === null;
  if (method.integration === 'settlement') return usable ? 'on' : 'off';
  if (method.state === null) return 'unavailable';
  if (!method.state.configured) return 'off';
  return usable ? 'on' : 'no-effect';
}

export const STATUS_LABELS: Readonly<Record<MethodStatus, string>> = {
  on: 'Encendida',
  off: 'Apagada',
  'no-effect': 'Sin efecto',
  unavailable: 'No disponible',
};

export type StatusFilter = 'all' | MethodStatus;

export interface BoardFilters {
  readonly vertical: 'all' | GovernanceVertical;
  readonly status: StatusFilter;
}

/** Los proveedores con alguna forma de pago que pase los filtros, sólo con esas. */
export function filterBoard(
  providers: readonly BoardProvider[],
  filters: BoardFilters,
): BoardProvider[] {
  return providers
    .filter((p) => filters.vertical === 'all' || p.vertical === filters.vertical)
    .map((p) => ({
      ...p,
      methods: p.methods.filter(
        (m) => filters.status === 'all' || methodStatus(p, m) === filters.status,
      ),
    }))
    .filter((p) => p.methods.length > 0);
}

export function countByStatus(providers: readonly BoardProvider[]): Record<StatusFilter, number> {
  const counts = { all: 0, on: 0, off: 0, 'no-effect': 0, unavailable: 0 };
  for (const p of providers) {
    for (const m of p.methods) {
      counts.all += 1;
      counts[methodStatus(p, m)] += 1;
    }
  }
  return counts;
}

/** «12 de 40 nodos»: dónde se puede usar de hecho. */
export function coverageLabel(state: BoardState, nodeCount: number): string {
  if (nodeCount === 0) return 'Sin nodos activos';
  if (state.enabledNodes === nodeCount)
    return nodeCount === 1 ? 'El único nodo' : 'Todos los nodos';
  if (state.enabledNodes === 0) return 'Ningún nodo';
  return `${state.enabledNodes} de ${nodeCount} nodos`;
}

export function boardOriginLabel(state: BoardState): string {
  switch (state.origin.kind) {
    case 'rule':
      return 'Por regla global';
    case 'profile':
      return `Por el perfil «${state.origin.profileName}»`;
    case 'default':
      return 'Sin regla ni perfil';
    case 'provider-off':
      return 'Encendida, con el proveedor apagado';
  }
}

/** La confirmación de un cambio del tablero, con el aviso de la tarjeta que pasa por el servidor. */
export function boardChangeDialog(input: {
  readonly label: string;
  readonly configured: boolean;
  readonly to: 'on' | 'off' | 'unset';
  readonly method?: BoardMethod;
}): EnablementChangeDialog {
  const dialog = ruleChangeDialog({
    label: input.label,
    tenantName: null,
    from: input.configured ? 'on' : 'off',
    to: input.to,
  });
  if (input.to === 'unset') {
    return {
      ...dialog,
      description:
        'La plataforma vuelve a seguir su perfil asignado; si el perfil no lo decide, queda apagado. Los nodos que deciden otra cosa no cambian.',
    };
  }
  if (input.to !== 'on') return dialog;
  const warnings = [
    input.method?.pci === 'out-of-scope'
      ? 'Atención: la tarjeta pasa por nuestro servidor, fuera de PCI SAQ-A.'
      : null,
    input.method?.integration === 'partial' && input.method.note
      ? `Está incompleta: ${input.method.note}`
      : null,
  ].filter((w): w is string => w !== null);
  return warnings.length === 0
    ? dialog
    : { ...dialog, description: [dialog.description, ...warnings].join(' ') };
}

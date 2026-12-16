import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { DatabaseService } from '../database/database.service.js';

/**
 * Lo que sumó una regla de markup de un nivel de la red (consolidador, agencia, sub-agencia).
 *
 * `tenantId`, `tenantName` y `level` son los del DUEÑO de la regla (quien la configuró), no los del
 * nodo donde está guardada: el override que el consolidador le pone a una agencia es margen del
 * consolidador (0111).
 */
export interface MarkupStep {
  tenantId: string;
  tenantName: string;
  level: number;
  ruleType: string;
  addedMinor: number;
}

/** `ruleType` del paso que agrega el piso del proveedor. Ninguna regla de markup puede tenerlo. */
export const PROVIDER_FLOOR_RULE_TYPE = 'provider_floor';

/**
 * Lo que subió el precio el piso del proveedor (RF-12), por encima de la cascada.
 *
 * No es una regla de ningún nivel de la red, por eso no lleva nombre ni nivel: es una condición
 * del proveedor. Se atribuye al tenant que VENDE, que es quien la cobra.
 */
export interface ProviderFloorStep {
  tenantId: string;
  ruleType: typeof PROVIDER_FLOOR_RULE_TYPE;
  addedMinor: number;
}

export type WaterfallStep = MarkupStep | ProviderFloorStep;

/** Una regla guardada en un nodo, como la lista GET /pricing/rules. */
export interface MarkupRuleRow {
  id: string;
  ownerTenantId: string;
  vertical: string;
  ruleType: string;
  valueMinor: number;
  currency: string | null;
  priority: number;
  status: string;
  createdAt: unknown;
}

/** ISO-4217 en mayúsculas, o `undefined` si no lo es. */
export function normalizeCurrency(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const code = raw.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : undefined;
}

export interface WaterfallResult {
  netMinor: number;
  finalMinor: number;
  totalMarkupMinor: number;
  breakdown: WaterfallStep[];
}

/**
 * Pricing tal como puede verlo un tenant concreto.
 *
 * Lo que se manda al browser en los resultados de búsqueda. Deliberadamente NO lleva
 * `netMinor` ni el `breakdown` paso a paso: ambos revelan cuánto gana el consolidador
 * sobre la agencia que está mirando. La agencia ve su COSTO (el neto del proveedor más
 * lo que le carga su red por encima) y su PROPIO margen, que es lo que necesita para
 * vender; el desglose completo sólo se expone en /pricing/waterfall, que un consolidador
 * consulta sobre su propia red.
 */
export interface TenantPricingView {
  costMinor: number;
  finalMinor: number;
  ownMarkupMinor: number;
  currency: string;
}

/**
 * El piso del proveedor nunca entra al costo de nadie: si lo hiciera, la agencia que vende vería
 * como margen de su consolidador un importe que el consolidador no configuró, y pagaría por él.
 * Sólo lo cuenta como margen propio el tenant al que se atribuyó, que es el que vende.
 */
export function toTenantView(
  w: WaterfallResult,
  tenantId: string,
  currency: string,
): TenantPricingView {
  let own = 0;
  let fromAncestors = 0;
  for (const step of w.breakdown) {
    if (step.tenantId === tenantId) own += step.addedMinor;
    else if (step.ruleType !== PROVIDER_FLOOR_RULE_TYPE) fromAncestors += step.addedMinor;
  }
  return {
    costMinor: w.netMinor + fromAncestors,
    finalMinor: w.finalMinor,
    ownMarkupMinor: own,
    currency,
  };
}

export interface ApplicableRule {
  /** El dueño de la regla (ver {@link MarkupStep}). */
  tenantId: string;
  tenantName: string;
  level: number;
  ruleType: string;
  valueMinor: number;
  /**
   * Moneda del monto de un `fixed` (0111); `null` en porcentajes, o en un fijo viejo cuyo dueño no
   * tenía moneda válida. Ausente sólo en reglas armadas fuera de la base (tests, código previo).
   */
  currency?: string | null;
}

/**
 * Las reglas que valen para una oferta en esta moneda.
 *
 * Un porcentaje no tiene unidad y vale siempre. Un `fixed` está en minor units de SU moneda
 * (`currency`, 0111) y sólo se suma a una tarifa en esa moneda: antes se aplicaba si la tarifa
 * estaba en la moneda de la agencia que vende, y un fijo de COP 20.000 de un consolidador
 * colombiano se cobraba como PEN 20.000 a una agencia peruana. Un fijo sin moneda no se aplica.
 *
 * Sólo una regla sin el campo `currency` (armada fuera de la base) sigue el criterio anterior:
 * vale si la tarifa está en `homeCurrency` o si no se conoce la moneda de la agencia.
 */
export function rulesForCurrency<R extends { ruleType: string; currency?: string | null }>(
  rules: readonly R[],
  offerCurrency: string,
  homeCurrency: string | undefined,
): R[] {
  const offer = offerCurrency.trim().toUpperCase();
  const legacyFixedApplies = homeCurrency === undefined || offer === homeCurrency;
  return rules.filter((r) => {
    if (r.ruleType === 'percentage') return true;
    if (r.currency === undefined) return legacyFixedApplies;
    return r.currency !== null && r.currency.trim().toUpperCase() === offer;
  });
}

/**
 * Lo que un usuario puede ver del simulador de cascada (POST /pricing/waterfall).
 *
 * Quien no administra a un ancestro no ve su paso ni el neto: ve su costo (el neto más lo que le
 * cargan los niveles de arriba) y los pasos de los niveles que sí administra (docs/platform/12 §3.3).
 */
export interface WaterfallView {
  /** Sólo si el usuario administra todos los niveles que sumaron algo. */
  netMinor?: number;
  costMinor: number;
  finalMinor: number;
  totalMarkupMinor: number;
  breakdown: WaterfallStep[];
  /** La moneda en que se tomaron los markups fijos. */
  currency: string | null;
}

/**
 * Recorta el resultado a los pasos de los nodos de `managed`. Los pasos de los demás (ancestros que
 * el usuario no administra) se suman al costo y no se listan.
 */
export function toWaterfallView(
  w: WaterfallResult,
  managed: ReadonlySet<string>,
  currency: string | null,
): WaterfallView {
  const visible: WaterfallStep[] = [];
  let hidden = 0;
  for (const step of w.breakdown) {
    if (managed.has(step.tenantId)) visible.push(step);
    else hidden += step.addedMinor;
  }
  const costMinor = w.netMinor + hidden;
  const full = visible.length === w.breakdown.length;
  return {
    ...(full ? { netMinor: w.netMinor } : {}),
    costMinor,
    finalMinor: w.finalMinor,
    totalMarkupMinor: w.finalMinor - costMinor,
    breakdown: visible,
    currency,
  };
}

/**
 * Aplica la cascada en JS (misma semántica que compute_price_waterfall): cada regla se
 * compone sobre el running total; 'percentage' suma running*(value/10000), 'fixed' suma value.
 * Se usa para precios en batch (cada oferta de una búsqueda) tras traer las reglas una vez.
 */
/**
 * `round(running * value / 10000)` como lo hace Postgres sobre `numeric`: exacto y con la mitad
 * lejos de cero. En coma flotante, 100 × 14,50 % daba 14 (14,4999…) y la base 15; la búsqueda de
 * autos mostraba un precio y la orden y la retención guardaban otro.
 */
export function percentOf(running: number, basisPoints: number): number {
  const scaled = running * basisPoints;
  const magnitude = Math.floor((Math.abs(scaled) + 5000) / 10000);
  return scaled < 0 ? -magnitude : magnitude;
}

export function applyCascade(netMinor: number, rules: ApplicableRule[]): WaterfallResult {
  let running = netMinor;
  const breakdown: WaterfallStep[] = [];
  for (const r of rules) {
    const add = r.ruleType === 'percentage' ? percentOf(running, r.valueMinor) : r.valueMinor;
    running += add;
    breakdown.push({
      tenantId: r.tenantId,
      tenantName: r.tenantName,
      level: r.level,
      ruleType: r.ruleType,
      addedMinor: add,
    });
  }
  return {
    netMinor,
    finalMinor: running,
    totalMarkupMinor: running - netMinor,
    breakdown,
  };
}

/**
 * Piso de precio del proveedor, DESPUÉS de la cascada (RF-12, D-TBO-16 A):
 * `finalMinor = max(finalMinor de la cascada, floorMinor)`.
 *
 * TBO prohíbe vender por debajo de su `RecommendedSellingRate` en cualquier canal. Si la cascada
 * ya queda en el piso o por encima, el resultado es el mismo objeto: no hay paso que registrar.
 * Si queda por debajo, la diferencia entra al `breakdown` como paso `provider_floor` atribuido a
 * `sellerTenantId` —el tenant que vende—, así la vista de cualquier ancestro no la cuenta como
 * margen propio ni como costo de la agencia.
 *
 * Sin piso (`undefined`) no cambia nada: los proveedores que no lo informan, como Despegar,
 * siguen con la cascada tal cual.
 */
export function applyProviderFloor(
  w: WaterfallResult,
  floorMinor: number | undefined,
  sellerTenantId: string,
): WaterfallResult {
  if (floorMinor === undefined || floorMinor <= w.finalMinor) return w;
  return {
    netMinor: w.netMinor,
    finalMinor: floorMinor,
    totalMarkupMinor: floorMinor - w.netMinor,
    breakdown: [
      ...w.breakdown,
      {
        tenantId: sellerTenantId,
        ruleType: PROVIDER_FLOOR_RULE_TYPE,
        addedMinor: floorMinor - w.finalMinor,
      },
    ],
  };
}

/**
 * Motor de pricing waterfall: aplica las markup_rules de cada nivel del path
 * (consolidador → agencia → sub-agencia) en cascada sobre el neto. La autorización
 * (quién puede calcular para qué tenant) vive en el controlador.
 */
@Injectable()
export class PricingService {
  constructor(private readonly db: DatabaseService) {}

  /** Reglas aplicables (propias + heredadas de ancestros) a un tenant/vertical, en orden de cascada. */
  async getApplicableRules(tenantId: string, vertical: string): Promise<ApplicableRule[]> {
    const res = await sql<{
      tenant_id: string;
      tenant_name: string;
      lvl: number;
      rule_type: string;
      value_minor: string | number;
      currency: string | null;
    }>`SELECT * FROM applicable_markup_rules(${tenantId}::uuid, ${vertical})`.execute(this.db.db);
    return res.rows.map((r) => ({
      tenantId: r.tenant_id,
      tenantName: r.tenant_name,
      level: Number(r.lvl),
      ruleType: r.rule_type,
      valueMinor: Number(r.value_minor),
      currency: normalizeCurrency(r.currency) ?? null,
    }));
  }

  /** Lista las reglas de markup guardadas en el tenant (no las heredadas), con su dueño. */
  async listRules(tenantId: string): Promise<MarkupRuleRow[]> {
    const rows = await this.db.withTenant(tenantId, (trx) =>
      trx
        .selectFrom('markup_rules')
        .select([
          'id',
          'owner_tenant_id',
          'vertical',
          'rule_type',
          'value_minor',
          'currency',
          'priority',
          'status',
          'created_at',
        ])
        .where('tenant_id', '=', tenantId)
        .orderBy('priority')
        .orderBy('created_at')
        .execute(),
    );
    return rows.map((r) => ({
      id: r.id,
      ownerTenantId: r.owner_tenant_id,
      vertical: r.vertical,
      ruleType: r.rule_type,
      valueMinor: Number(r.value_minor),
      currency: normalizeCurrency(r.currency) ?? null,
      priority: Number(r.priority),
      status: r.status,
      createdAt: r.created_at,
    }));
  }

  /**
   * El dueño de una regla nueva en `targetTenantId`: el nodo desde el que actúa el admin
   * (`actingTenantId`, el tenant activo del request) si es ancestro del target; si no, el propio
   * target. Así el override que el consolidador le pone a una agencia desde /red queda suyo, y lo
   * que la agencia configura para sí, de la agencia.
   *
   * El nodo `platform` nunca es dueño: el superadmin que configura una regla lo hace por el nodo.
   * Que el usuario administre al dueño lo verifica el controlador.
   */
  async resolveRuleOwner(
    targetTenantId: string,
    actingTenantId: string | undefined,
  ): Promise<{ ownerTenantId: string; ownerCurrency: string | undefined }> {
    if (actingTenantId !== undefined && actingTenantId !== targetTenantId) {
      const res = await sql<{ is_ancestor: boolean; tenant_type: string }>`
        SELECT (a.path OPERATOR(public.@>) t.path) AS is_ancestor, a.tenant_type
          FROM tenants a, tenants t
         WHERE a.id = ${actingTenantId}::uuid AND t.id = ${targetTenantId}::uuid
      `.execute(this.db.db);
      const row = res.rows[0];
      if (row?.is_ancestor === true && row.tenant_type !== 'platform') {
        return {
          ownerTenantId: actingTenantId,
          ownerCurrency: await this.homeCurrencyOf(actingTenantId),
        };
      }
    }
    return {
      ownerTenantId: targetTenantId,
      ownerCurrency: await this.homeCurrencyOf(targetTenantId),
    };
  }

  async createRule(
    tenantId: string,
    input: {
      ownerTenantId: string;
      vertical: string;
      ruleType: 'percentage' | 'fixed';
      valueMinor: number;
      currency?: string;
      priority?: number;
    },
  ): Promise<{ id: string }> {
    return this.db.withTenant(tenantId, async (trx) => {
      const row = await trx
        .insertInto('markup_rules')
        .values({
          tenant_id: tenantId,
          owner_tenant_id: input.ownerTenantId,
          vertical: input.vertical,
          rule_type: input.ruleType,
          value_minor: Math.trunc(input.valueMinor),
          currency: input.ruleType === 'fixed' ? (input.currency ?? null) : null,
          priority: input.priority ?? 1,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return { id: row.id };
    });
  }

  /** El dueño de una regla guardada en `tenantId`, o `undefined` si no está en ese nodo. */
  async ruleOwner(tenantId: string, ruleId: string): Promise<string | undefined> {
    const row = await this.db.withTenant(tenantId, (trx) =>
      trx
        .selectFrom('markup_rules')
        .select('owner_tenant_id')
        .where('id', '=', ruleId)
        .where('tenant_id', '=', tenantId)
        .executeTakeFirst(),
    );
    return row?.owner_tenant_id;
  }

  async deleteRule(tenantId: string, ruleId: string): Promise<boolean> {
    return this.db.withTenant(tenantId, async (trx) => {
      const res = await trx
        .deleteFrom('markup_rules')
        .where('id', '=', ruleId)
        .where('tenant_id', '=', tenantId)
        .executeTakeFirst();
      return Number(res.numDeletedRows ?? 0) > 0;
    });
  }

  /**
   * Las reglas aplicables a una oferta en `currency`: un markup fijo sólo si está en esa moneda
   * ({@link rulesForCurrency}).
   */
  async rulesForOffer(
    tenantId: string,
    vertical: string,
    currency: string,
  ): Promise<ApplicableRule[]> {
    const rules = await this.getApplicableRules(tenantId, vertical);
    if (rules.every((r) => r.ruleType === 'percentage')) return rules;
    const home = rules.some((r) => r.currency === undefined)
      ? await this.homeCurrencyOf(tenantId)
      : undefined;
    return rulesForCurrency(rules, currency, home);
  }

  async homeCurrencyOf(tenantId: string): Promise<string | undefined> {
    const row = await this.db.db
      .selectFrom('tenants')
      .select('default_currency')
      .where('id', '=', tenantId)
      .executeTakeFirst();
    return normalizeCurrency(row?.default_currency);
  }

  /**
   * La cascada sobre `netMinor` para `tenantId`, con los fijos de `currency` (por defecto, la del
   * tenant). El resultado es completo, con el neto y el paso de cada ancestro: antes de mostrarlo
   * a un usuario se recorta con {@link toWaterfallView}.
   */
  async computeWaterfall(
    tenantId: string,
    vertical: string,
    netMinor: number,
    currency?: string,
  ): Promise<WaterfallResult> {
    const result = await sql<{
      net_minor: string | number;
      final_minor: string | number;
      total_markup_minor: string | number;
      breakdown: unknown;
    }>`SELECT * FROM compute_price_waterfall(${tenantId}::uuid, ${vertical}, ${netMinor}::bigint, ${currency ?? null}::text)`.execute(
      this.db.db,
    );

    const row = result.rows[0];
    return {
      netMinor: Number(row?.net_minor ?? netMinor),
      finalMinor: Number(row?.final_minor ?? netMinor),
      totalMarkupMinor: Number(row?.total_markup_minor ?? 0),
      breakdown: (row?.breakdown as WaterfallStep[] | null) ?? [],
    };
  }
}

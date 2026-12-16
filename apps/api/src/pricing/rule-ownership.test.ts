import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service.js';
import type { NetworkService } from '../network/network.service.js';
import { requestContextStorage } from '../request-context/request-context.js';
import { CreateRuleSchema, PricingController, WaterfallSchema } from './pricing.controller.js';
import {
  applyCascade,
  rulesForCurrency,
  toTenantView,
  toWaterfallView,
  type ApplicableRule,
  type MarkupRuleRow,
  type PricingService,
  type WaterfallResult,
} from './pricing.service.js';

/**
 * Dueño y moneda de las reglas de markup (0111).
 *
 * Red: consolidador CO (COP) → agencia PE (PEN). El consolidador le pone desde /red su override a
 * la agencia: la regla se guarda en la agencia pero es del consolidador.
 */
const CONS = '11111111-1111-4111-8111-111111111111';
const AGENCIA = '22222222-2222-4222-8222-222222222222';
const USUARIO_CONS = 'u-cons';
const USUARIO_AGENCIA = 'u-agencia';

const ADMINISTRA: Record<string, readonly string[]> = {
  [USUARIO_CONS]: [CONS, AGENCIA],
  [USUARIO_AGENCIA]: [AGENCIA],
};

function network(): NetworkService {
  const manages = (u: string, t: string) => ADMINISTRA[u]?.includes(t) ?? false;
  return {
    canAccessTenant: vi.fn((u: string, t: string) => Promise.resolve(manages(u, t))),
    canManageTenant: vi.fn((u: string, t: string) => Promise.resolve(manages(u, t))),
    rolesOver: vi.fn((u: string, ids: readonly string[]) =>
      Promise.resolve(new Map(ids.filter((t) => manages(u, t)).map((t) => [t, 'tenant_admin']))),
    ),
  } as unknown as NetworkService;
}

const OVERRIDE: MarkupRuleRow = {
  id: 'r-override',
  ownerTenantId: CONS,
  vertical: 'all',
  ruleType: 'percentage',
  valueMinor: 300,
  currency: null,
  priority: 1,
  status: 'active',
  createdAt: null,
};
const PROPIA: MarkupRuleRow = { ...OVERRIDE, id: 'r-propia', ownerTenantId: AGENCIA };

function pricing(over: Partial<Record<keyof PricingService, unknown>> = {}) {
  const p = {
    listRules: vi.fn(() => Promise.resolve([OVERRIDE, PROPIA])),
    ruleOwner: vi.fn((_t: string, id: string) =>
      Promise.resolve(id === OVERRIDE.id ? CONS : id === PROPIA.id ? AGENCIA : undefined),
    ),
    deleteRule: vi.fn(() => Promise.resolve(true)),
    createRule: vi.fn(() => Promise.resolve({ id: 'nueva' })),
    resolveRuleOwner: vi.fn((target: string, acting: string | undefined) =>
      Promise.resolve(
        acting === CONS
          ? { ownerTenantId: CONS, ownerCurrency: 'COP' }
          : { ownerTenantId: target, ownerCurrency: target === CONS ? 'COP' : 'PEN' },
      ),
    ),
    homeCurrencyOf: vi.fn((t: string) => Promise.resolve(t === CONS ? 'COP' : 'PEN')),
    computeWaterfall: vi.fn(() =>
      Promise.resolve(
        applyCascade(100_000, [
          {
            tenantId: CONS,
            tenantName: 'Cons',
            level: 2,
            ruleType: 'percentage',
            valueMinor: 1000,
          },
          {
            tenantId: AGENCIA,
            tenantName: 'Agencia',
            level: 3,
            ruleType: 'fixed',
            valueMinor: 500,
          },
        ]),
      ),
    ),
    ...over,
  };
  return p;
}

function controller(p = pricing()) {
  const audit = { emit: vi.fn(() => Promise.resolve()) } as unknown as AuditService;
  return {
    c: new PricingController(p as unknown as PricingService, network(), audit),
    p,
  };
}

function actingFrom<T>(tenantId: string, userId: string, fn: () => Promise<T>): Promise<T> {
  return requestContextStorage.run({ tenantId, userId }, fn);
}

describe('rulesForCurrency: un fijo sólo en su moneda', () => {
  const pct: ApplicableRule = {
    tenantId: CONS,
    tenantName: 'Cons',
    level: 2,
    ruleType: 'percentage',
    valueMinor: 300,
    currency: null,
  };
  const fijoCop: ApplicableRule = {
    ...pct,
    ruleType: 'fixed',
    valueMinor: 2_000_000,
    currency: 'COP',
  };
  const fijoPen: ApplicableRule = {
    ...fijoCop,
    tenantId: AGENCIA,
    valueMinor: 1_000,
    currency: 'PEN',
  };

  it('el fijo en COP del consolidador no entra a una tarifa en PEN, aunque la agencia sea PEN', () => {
    expect(rulesForCurrency([pct, fijoCop, fijoPen], 'PEN', 'PEN')).toEqual([pct, fijoPen]);
  });

  it('en COP entra el del consolidador y no el de la agencia', () => {
    expect(rulesForCurrency([pct, fijoCop, fijoPen], 'cop ', 'PEN')).toEqual([pct, fijoCop]);
  });

  it('un fijo sin moneda (fila vieja sin moneda válida) no entra nunca', () => {
    expect(rulesForCurrency([{ ...fijoCop, currency: null }], 'COP', 'COP')).toEqual([]);
  });

  it('una regla armada sin el campo currency sigue el criterio de la moneda de la agencia', () => {
    const legado = { ruleType: 'fixed', valueMinor: 5 };
    expect(rulesForCurrency([legado], 'COP', 'COP')).toEqual([legado]);
    expect(rulesForCurrency([legado], 'USD', 'COP')).toEqual([]);
    expect(rulesForCurrency([legado], 'USD', undefined)).toEqual([legado]);
  });
});

describe('toTenantView con el override atribuido a su dueño', () => {
  it('el override del consolidador es costo de la agencia, no margen propio', () => {
    // applicable_markup_rules devuelve el dueño: la regla guardada en la agencia viene como CONS.
    const w = applyCascade(100_000, [
      { tenantId: CONS, tenantName: 'Cons', level: 2, ruleType: 'percentage', valueMinor: 300 },
      {
        tenantId: AGENCIA,
        tenantName: 'Agencia',
        level: 3,
        ruleType: 'percentage',
        valueMinor: 500,
      },
    ]);
    const vista = toTenantView(w, AGENCIA, 'PEN');
    expect(vista.costMinor).toBe(103_000);
    expect(vista.ownMarkupMinor).toBe(5_150);
    expect(vista.costMinor + vista.ownMarkupMinor).toBe(vista.finalMinor);
  });
});

describe('toWaterfallView: el simulador recortado a lo que el usuario administra', () => {
  const w: WaterfallResult = applyCascade(100_000, [
    { tenantId: CONS, tenantName: 'Cons', level: 2, ruleType: 'percentage', valueMinor: 1000 },
    { tenantId: AGENCIA, tenantName: 'Agencia', level: 3, ruleType: 'fixed', valueMinor: 500 },
  ]);

  it('quien administra todo ve el neto y todos los pasos', () => {
    const v = toWaterfallView(w, new Set([CONS, AGENCIA]), 'PEN');
    expect(v.netMinor).toBe(100_000);
    expect(v.costMinor).toBe(100_000);
    expect(v.breakdown).toHaveLength(2);
    expect(v.totalMarkupMinor).toBe(10_500);
  });

  it('la agencia no ve el neto ni el paso del consolidador: lo ve como costo', () => {
    const v = toWaterfallView(w, new Set([AGENCIA]), 'PEN');
    expect(v).not.toHaveProperty('netMinor');
    expect(v.costMinor).toBe(110_000);
    expect(v.finalMinor).toBe(110_500);
    expect(v.totalMarkupMinor).toBe(500);
    expect(v.breakdown.map((s) => s.tenantId)).toEqual([AGENCIA]);
  });
});

describe('esquemas', () => {
  it('la moneda de un fijo se normaliza; un porcentaje no lleva moneda', () => {
    const ok = CreateRuleSchema.parse({
      tenantId: AGENCIA,
      ruleType: 'fixed',
      valueMinor: 100,
      currency: ' pen',
    });
    expect(ok.currency).toBe('PEN');
    expect(
      CreateRuleSchema.safeParse({
        tenantId: AGENCIA,
        ruleType: 'percentage',
        valueMinor: 100,
        currency: 'PEN',
      }).success,
    ).toBe(false);
    expect(
      CreateRuleSchema.safeParse({
        tenantId: AGENCIA,
        ruleType: 'fixed',
        valueMinor: 100,
        currency: 'PESOS',
      }).success,
    ).toBe(false);
    expect(
      WaterfallSchema.parse({ tenantId: AGENCIA, netMinor: 1, currency: 'usd' }).currency,
    ).toBe('USD');
  });
});

describe('PricingController: dueño de la regla', () => {
  it('el consolidador que crea desde su nodo es el dueño; el fijo toma su moneda', async () => {
    const { c, p } = controller();
    const res = await actingFrom(CONS, USUARIO_CONS, () =>
      c.createRule(USUARIO_CONS, {
        tenantId: AGENCIA,
        vertical: 'all',
        ruleType: 'fixed',
        valueMinor: 2_000_000,
      }),
    );
    expect(p.resolveRuleOwner).toHaveBeenCalledWith(AGENCIA, CONS);
    expect(p.createRule).toHaveBeenCalledWith(AGENCIA, {
      ownerTenantId: CONS,
      vertical: 'all',
      ruleType: 'fixed',
      valueMinor: 2_000_000,
      currency: 'COP',
    });
    expect(res).toMatchObject({ id: 'nueva', ownerTenantId: CONS, currency: 'COP' });
  });

  it('la agencia que crea para sí es la dueña; un porcentaje no guarda moneda', async () => {
    const { c, p } = controller();
    await actingFrom(AGENCIA, USUARIO_AGENCIA, () =>
      c.createRule(USUARIO_AGENCIA, {
        tenantId: AGENCIA,
        vertical: 'flights',
        ruleType: 'percentage',
        valueMinor: 500,
      }),
    );
    expect(p.createRule).toHaveBeenCalledWith(AGENCIA, {
      ownerTenantId: AGENCIA,
      vertical: 'flights',
      ruleType: 'percentage',
      valueMinor: 500,
    });
  });

  it('un nodo activo que el usuario no administra no queda como dueño', async () => {
    const { c, p } = controller();
    // La agencia con el tenant activo del consolidador (no lo administra): dueña la agencia.
    await actingFrom(CONS, USUARIO_AGENCIA, () =>
      c.createRule(USUARIO_AGENCIA, {
        tenantId: AGENCIA,
        vertical: 'all',
        ruleType: 'percentage',
        valueMinor: 100,
      }),
    );
    expect(p.createRule).toHaveBeenCalledWith(
      AGENCIA,
      expect.objectContaining({ ownerTenantId: AGENCIA }),
    );
  });

  it('un fijo sin moneda en un dueño sin moneda válida es 400', async () => {
    const { c } = controller(
      pricing({
        resolveRuleOwner: vi.fn(() =>
          Promise.resolve({ ownerTenantId: AGENCIA, ownerCurrency: undefined }),
        ),
      }),
    );
    await expect(
      actingFrom(AGENCIA, USUARIO_AGENCIA, () =>
        c.createRule(USUARIO_AGENCIA, {
          tenantId: AGENCIA,
          vertical: 'all',
          ruleType: 'fixed',
          valueMinor: 100,
        }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('el admin de la agencia no borra el override del consolidador (404, como si no existiera)', async () => {
    const { c, p } = controller();
    await expect(c.deleteRule(USUARIO_AGENCIA, OVERRIDE.id, AGENCIA)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(p.deleteRule).not.toHaveBeenCalled();
  });

  it('el admin de la agencia borra su propia regla; el consolidador, su override', async () => {
    const { c, p } = controller();
    await expect(c.deleteRule(USUARIO_AGENCIA, PROPIA.id, AGENCIA)).resolves.toEqual({
      deleted: true,
    });
    await expect(c.deleteRule(USUARIO_CONS, OVERRIDE.id, AGENCIA)).resolves.toEqual({
      deleted: true,
    });
    expect(p.deleteRule).toHaveBeenCalledTimes(2);
  });

  it('la lista de la agencia no muestra el override; la del consolidador sí', async () => {
    const { c } = controller();
    expect((await c.listRules(USUARIO_AGENCIA, AGENCIA)).rules.map((r) => r.id)).toEqual([
      PROPIA.id,
    ]);
    expect((await c.listRules(USUARIO_CONS, AGENCIA)).rules.map((r) => r.id)).toEqual([
      OVERRIDE.id,
      PROPIA.id,
    ]);
  });
});

describe('PricingController: simulador', () => {
  it('a la agencia le devuelve su costo y su paso, sin neto ni override', async () => {
    const { c, p } = controller();
    const v = await c.waterfall(USUARIO_AGENCIA, {
      tenantId: AGENCIA,
      vertical: 'flights',
      netMinor: 100_000,
    });
    expect(p.computeWaterfall).toHaveBeenCalledWith(AGENCIA, 'flights', 100_000, 'PEN');
    expect(v).not.toHaveProperty('netMinor');
    expect(v.costMinor).toBe(110_000);
    expect(v.breakdown.map((s) => s.tenantId)).toEqual([AGENCIA]);
    expect(v.currency).toBe('PEN');
  });

  it('al consolidador, todo el desglose en la moneda pedida', async () => {
    const { c, p } = controller();
    const v = await c.waterfall(USUARIO_CONS, {
      tenantId: AGENCIA,
      vertical: 'flights',
      netMinor: 100_000,
      currency: 'COP',
    });
    expect(p.computeWaterfall).toHaveBeenCalledWith(AGENCIA, 'flights', 100_000, 'COP');
    expect(v.netMinor).toBe(100_000);
    expect(v.breakdown).toHaveLength(2);
  });

  it('quien no administra el nodo no simula', async () => {
    const { c } = controller();
    await expect(
      c.waterfall(USUARIO_AGENCIA, { tenantId: CONS, vertical: 'all', netMinor: 1 }),
    ).rejects.toThrow('No administras este nodo.');
  });
});

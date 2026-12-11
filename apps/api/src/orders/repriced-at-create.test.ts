import { describe, expect, it } from 'vitest';
import { repricedAtCreate, type CreateOrderDto } from './orders.service.js';

const oferta = (pricing?: { costMinor: number; finalMinor: number; ownMarkupMinor: number }) =>
  ({
    total: { amountMinor: 100_000, currency: 'BRL' },
    ...(pricing ? { pricing } : {}),
  }) as unknown as CreateOrderDto['offer'];

describe('repricedAtCreate — LATAM confirma a otro precio (70K, CAMP-108)', () => {
  it('sin total nuevo, igual o en otra moneda, la orden guarda lo cotizado', () => {
    const o = oferta({ costMinor: 100_000, finalMinor: 110_000, ownMarkupMinor: 10_000 });
    for (const nuevo of [
      undefined,
      { amountMinor: 100_000, currency: 'BRL' },
      { amountMinor: 120_000, currency: 'USD' },
    ]) {
      const r = repricedAtCreate(o, nuevo);
      expect(r).toEqual({ offer: o, totalAmountMinor: 110_000 });
    }
  });

  it('con total nuevo, el del proveedor y el de venta se corren en la diferencia; el margen no', () => {
    const r = repricedAtCreate(
      oferta({ costMinor: 100_000, finalMinor: 110_000, ownMarkupMinor: 10_000 }),
      { amountMinor: 115_000, currency: 'BRL' },
    );
    expect(r.totalAmountMinor).toBe(125_000);
    expect(r.offer.total.amountMinor).toBe(115_000);
    expect(r.offer.pricing).toMatchObject({
      costMinor: 115_000,
      finalMinor: 125_000,
      ownMarkupMinor: 10_000,
    });
    expect(r.change).toEqual({ currency: 'BRL', fromMinor: 100_000, toMinor: 115_000 });
  });

  it('sin desglose de precios, el de venta es el del proveedor y no baja de cero', () => {
    const r = repricedAtCreate(oferta(), { amountMinor: 90_000, currency: 'BRL' });
    expect(r.totalAmountMinor).toBe(90_000);
    expect(r.offer.pricing).toBeUndefined();
  });
});

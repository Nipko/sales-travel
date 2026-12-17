import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FlightSearchCriteriaSchema } from '@sales-travel/domain';
import { describe, expect, it } from 'vitest';
import { checkedAllowanceOf, checkedInclusionsOf } from './catalog';
import { mapSearchResponse } from './search.response.mapper';

/*
 * La maleta facturada sale de los términos del producto (`TermsAndConditions.BaggageAllowance`):
 * la marca de Travelport trae el artículo personal y la de mano, y en la red de pruebas nunca la
 * facturada. Sin esto, «con equipaje de bodega» escondía TODAS las tarifas de Travelport como
 * «sin dato», también las FULL que la incluyen.
 */

const detail = (over: Record<string, unknown>) => ({
  '@type': 'BaggageAllowanceDetail',
  passengerTypeCodes: ['ADT'],
  baggageType: 'FirstCheckedBag',
  ProductRef: ['p1'],
  ...over,
});
const terms = (...details: Record<string, unknown>[]) => ({ id: 'T0', BaggageAllowance: details });

describe('checkedAllowanceOf', () => {
  it('«0P» con tarifa: no la incluye y se vende aparte', () => {
    const t = terms(
      detail({
        Text: ['0P'],
        BaggageItem: [{ quantity: 1, includedInOfferPrice: 'No', BaggageFee: { value: 62 } }],
      }),
    );
    expect(checkedAllowanceOf(t, 'p1')).toEqual({ qty: 0, sold: true });
    expect(checkedInclusionsOf({ qty: 0, sold: true })).toEqual([
      { kind: 'checked-bag', status: 'charge', label: 'Equipaje facturado' },
    ]);
  });

  it('«1P» incluida, con el peso del texto de la pieza', () => {
    const t = terms(
      detail({
        Text: ['1P'],
        BaggageItem: [
          { quantity: 1, includedInOfferPrice: 'Yes', Text: 'UPTO50LB/23KG AND UPTO62LI/158LCM' },
        ],
      }),
    );
    const allowance = checkedAllowanceOf(t, 'p1');
    expect(allowance).toEqual({ qty: 1, weightKg: 23, sold: false });
    expect(checkedInclusionsOf(allowance!)).toEqual([
      { kind: 'checked-bag', status: 'included', label: 'Equipaje facturado 23 kg' },
    ]);
  });

  it('«2P»: una fila incluida por pieza', () => {
    const allowance = checkedAllowanceOf(terms(detail({ Text: ['2P'] })), 'p1');
    expect(allowance?.qty).toBe(2);
    expect(checkedInclusionsOf(allowance!).map((i) => i.label)).toEqual([
      '1.ª maleta facturada',
      '2.ª maleta facturada',
    ]);
  });

  it('por peso («23K») es una pieza incluida', () => {
    expect(checkedAllowanceOf(terms(detail({ Text: ['23K'] })), 'p1')).toEqual({
      qty: 1,
      weightKg: 23,
      sold: false,
    });
  });

  it('sin texto, «includedInOfferPrice» decide', () => {
    const t = terms(detail({ BaggageItem: [{ quantity: 1, includedInOfferPrice: 'Yes' }] }));
    expect(checkedAllowanceOf(t, 'p1')?.qty).toBe(1);
  });

  it('los términos de OTRO producto, la de mano o sin dato: no se inventa nada', () => {
    expect(checkedAllowanceOf(terms(detail({ Text: ['1P'] })), 'p2')).toBeUndefined();
    expect(
      checkedAllowanceOf(terms(detail({ baggageType: 'CarryOn', Text: ['2P'] })), 'p1'),
    ).toBeUndefined();
    expect(checkedAllowanceOf(terms(detail({})), 'p1')).toBeUndefined();
    expect(checkedAllowanceOf(undefined, 'p1')).toBeUndefined();
  });
});

describe('DevKit: la facturada llega a la oferta', () => {
  const raw = JSON.parse(
    readFileSync(join(__dirname, '..', '__fixtures__', 'devkit-search-round-trip.json'), 'utf8'),
  ) as unknown;
  const { offers } = mapSearchResponse(
    raw,
    FlightSearchCriteriaSchema.parse({
      origin: 'ORD',
      destination: 'DEN',
      departureDate: '2026-01-02',
      returnDate: '2026-01-09',
      paxCount: { adults: 2 },
      currency: 'AUD',
    }),
    '00000000-0000-4000-8000-000000000001',
    new Date('2025-12-01T12:00:00Z'),
  );

  it('AA «0P» con tarifa: cada trayecto la tiene con cargo y la oferta dice 0 piezas', () => {
    expect(offers.length).toBeGreaterThan(0);
    for (const offer of offers) {
      expect(offer.baggage?.checked).toEqual({ qty: 0 });
      for (const leg of offer.itineraries ?? []) expect(leg.baggage?.checked).toEqual({ qty: 0 });
      for (const component of offer.fareComponents ?? []) {
        const checked = (component.includes ?? []).filter((i) => i.kind === 'checked-bag');
        expect(checked.map((i) => i.status)).toEqual(['charge']);
      }
    }
  });
});

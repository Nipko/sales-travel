import { describe, expect, it } from 'vitest';
import type { Offer } from '../actions';
import {
  baggageNoticeDetail,
  baggageNoticeTitle,
  filterOffersByBaggage,
  NO_BAGGAGE_WANTED,
  offerBaggageMatch,
} from './baggage-search-filter';

const money = (amountMinor: number) => ({ amountMinor, currency: 'USD' });

const segment = (from: string, to: string, day: string) => ({
  carrier: 'LA',
  flightNumber: '2401',
  origin: from,
  destination: to,
  departureAt: `2026-12-${day}T08:00:00-05:00`,
  arrivalAt: `2026-12-${day}T11:10:00-05:00`,
  durationMinutes: 190,
  cabin: 'economy' as const,
  bookingClass: 'Y',
});

function oferta(id: string, extra: Partial<Offer> = {}): Offer {
  return {
    id,
    tenantId: '11111111-1111-4111-8111-111111111111',
    products: ['flight'],
    provider: { name: 'alfa-air', offerRef: `REF-${id}` },
    total: money(100_000),
    baseFare: money(80_000),
    taxes: money(20_000),
    itineraries: [{ segments: [segment('BOG', 'LIM', '01')], totalDurationMinutes: 190, stops: 0 }],
    fetchedAt: '2026-10-13T12:00:00.000Z',
    expiresAt: '2026-10-13T12:30:00.000Z',
    ...extra,
  };
}

const LIGHT = oferta('light', { baggage: { carryOn: { qty: 1 }, checked: { qty: 0 } } });
const FULL = oferta('full', {
  baggage: { carryOn: { qty: 1, weightKg: 10 }, checked: { qty: 1, weightKg: 23 } },
});
const BASIC = oferta('basic', { baggage: { carryOn: { qty: 0 }, checked: { qty: 0 } } });
/** Sabre ATPCO sin la de mano: sabemos la facturada, la de mano no. */
const SOLO_FACTURADA = oferta('atpco', { baggage: { checked: { qty: 1 } } });
/** Travelport hoy: no informa equipaje. */
const SIN_DATO = oferta('travelport');

describe('offerBaggageMatch', () => {
  it('con mano: la LIGHT sí, la BASIC no, la que no informa la de mano queda sin dato', () => {
    const mano = { carryOn: true, checked: false };
    expect(offerBaggageMatch(LIGHT, mano)).toBe('match');
    expect(offerBaggageMatch(BASIC, mano)).toBe('missing');
    expect(offerBaggageMatch(SOLO_FACTURADA, mano)).toBe('unknown');
    expect(offerBaggageMatch(SIN_DATO, mano)).toBe('unknown');
  });

  it('con bodega: «0 piezas» es que no la incluye, no que falte el dato', () => {
    const bodega = { carryOn: false, checked: true };
    expect(offerBaggageMatch(LIGHT, bodega)).toBe('missing');
    expect(offerBaggageMatch(FULL, bodega)).toBe('match');
    expect(offerBaggageMatch(SOLO_FACTURADA, bodega)).toBe('match');
  });

  it('con las dos: una pieza que se sabe que falta pesa más que otra sin dato', () => {
    const ambas = { carryOn: true, checked: true };
    expect(offerBaggageMatch(FULL, ambas)).toBe('match');
    expect(offerBaggageMatch(SOLO_FACTURADA, ambas)).toBe('unknown');
    const sinBodegaNiDatoDeMano = oferta('x', { baggage: { checked: { qty: 0 } } });
    expect(offerBaggageMatch(sinBodegaNiDatoDeMano, ambas)).toBe('missing');
  });

  it('ida y vuelta: la maleta tiene que ir en los dos trayectos (marca por componente)', () => {
    const idaConVueltaSin = oferta('mixta', {
      itineraries: [
        { segments: [segment('BOG', 'LIM', '01')], totalDurationMinutes: 190, stops: 0 },
        { segments: [segment('LIM', 'BOG', '08')], totalDurationMinutes: 190, stops: 0 },
      ],
      fareComponents: [
        {
          segmentRefs: [0],
          includes: [{ kind: 'checked-bag', status: 'included', label: 'CHECKED BAG 23KG' }],
        },
        {
          segmentRefs: [1],
          includes: [{ kind: 'checked-bag', status: 'charge', label: 'CHECKED BAG 23KG' }],
        },
      ],
    });
    expect(offerBaggageMatch(idaConVueltaSin, { carryOn: false, checked: true })).toBe('missing');
  });
});

describe('filterOffersByBaggage', () => {
  const todas = [LIGHT, FULL, BASIC, SOLO_FACTURADA, SIN_DATO];

  it('sin opciones marcadas no toca nada', () => {
    const res = filterOffersByBaggage(todas, NO_BAGGAGE_WANTED);
    expect(res.offers).toEqual(todas);
    expect(res.hiddenMissing + res.hiddenUnknown).toBe(0);
  });

  it('deja SOLO las que traen lo pedido y cuenta aparte las ocultas sin dato', () => {
    const res = filterOffersByBaggage(todas, { carryOn: true, checked: true });
    expect(res.offers.map((o) => o.id)).toEqual(['full']);
    expect(res.hiddenMissing).toBe(2);
    expect(res.hiddenUnknown).toBe(2);
  });
});

describe('textos del aviso', () => {
  it('dice qué se muestra', () => {
    expect(baggageNoticeTitle({ carryOn: true, checked: true })).toBe(
      'Mostrando solo tarifas con equipaje de mano y bodega',
    );
    expect(baggageNoticeTitle({ carryOn: true, checked: false })).toBe(
      'Mostrando solo tarifas con equipaje de mano',
    );
    expect(baggageNoticeTitle({ carryOn: false, checked: true })).toBe(
      'Mostrando solo tarifas con equipaje de bodega',
    );
  });

  it('dice cuántas se ocultaron y por qué', () => {
    expect(baggageNoticeDetail({ offers: [], hiddenMissing: 3, hiddenUnknown: 1 })).toBe(
      'Ocultas: 3 tarifas que no lo incluyen y 1 tarifa sin dato de equipaje del proveedor.',
    );
    expect(baggageNoticeDetail({ offers: [], hiddenMissing: 1, hiddenUnknown: 0 })).toBe(
      'Ocultas: 1 tarifa que no lo incluye.',
    );
    expect(baggageNoticeDetail({ offers: [], hiddenMissing: 0, hiddenUnknown: 0 })).toBe('');
  });
});

/*
 * Lo que llega de verdad (Sabre CERT, LA 4050 LET → BOG, 2027-01-22), ya con el bolso
 * «LAPTOP OR HANDBAG» clasificado como artículo personal. Antes salía como «de mano incluida» y la
 * BASIC pasaba el filtro de equipaje de mano.
 */
describe('LATAM por Sabre: BASIC, LIGHT y FULL', () => {
  type Inc = { kind: string; status: string; label: string };
  const marca = (id: string, name: string, includes: Inc[]) =>
    oferta(id, {
      fareFamily: { name, cabin: 'economy' },
      fareComponents: [{ segmentRefs: [0], brand: { name }, includes }],
    } as Partial<Offer>);
  const bolso: Inc = { kind: 'personal-item', status: 'included', label: 'LAPTOP OR HANDBAG' };
  const excesos = (primera: string): Inc[] => [
    { kind: 'checked-bag', status: primera, label: 'FIRST EXCESS BAG' },
    { kind: 'checked-bag', status: 'charge', label: 'SECOND EXCESS BAG' },
  ];
  const basic = marca('basic', 'BASIC', [
    bolso,
    { kind: 'carry-on', status: 'charge', label: 'CARRY ON HAND BAGGAGE' },
    ...excesos('charge'),
  ]);
  const light = marca('light', 'LIGHT', [
    bolso,
    { kind: 'carry-on', status: 'included', label: 'CARRY ON HAND BAGGAGE' },
    ...excesos('charge'),
  ]);
  const full = marca('full', 'FULL', [
    bolso,
    { kind: 'carry-on', status: 'included', label: 'CARRY ON HAND BAGGAGE' },
    ...excesos('included'),
  ]);
  const ids = (wanted: { carryOn: boolean; checked: boolean }) =>
    filterOffersByBaggage([basic, light, full], wanted).offers.map((o) => o.id);

  it('con mano: se va la BASIC, que la cobra', () => {
    expect(ids({ carryOn: true, checked: false })).toEqual(['light', 'full']);
  });

  it('con bodega: sólo la FULL', () => {
    expect(ids({ carryOn: false, checked: true })).toEqual(['full']);
    expect(ids({ carryOn: true, checked: true })).toEqual(['full']);
  });
});

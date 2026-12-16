import { describe, expect, it } from 'vitest';
import type { Offer } from '../actions';
import { faresToMerge } from './more-fares';

function segment(flightNumber: string, origin: string, destination: string, day: string) {
  return {
    carrier: 'LA',
    flightNumber,
    origin,
    destination,
    departureAt: `${day}T07:00:00-05:00`,
    arrivalAt: `${day}T11:10:00-05:00`,
    durationMinutes: 250,
    cabin: 'economy',
    bookingClass: 'Q',
  };
}

function combo(ida: string, marcaIda: string, vuelta: string): Offer {
  return {
    id: `${ida}-${marcaIda}-${vuelta}`,
    tenantId: 't',
    products: ['flight'],
    provider: { name: 'sabre', offerRef: 'x' },
    total: { amountMinor: 42_553, currency: 'USD' },
    baseFare: { amountMinor: 42_453, currency: 'USD' },
    taxes: { amountMinor: 100, currency: 'USD' },
    itineraries: [
      { segments: [segment(ida, 'BOG', 'MIA', '2026-11-12')], totalDurationMinutes: 250, stops: 0 },
      {
        segments: [segment(vuelta, 'MIA', 'BOG', '2026-11-19')],
        totalDurationMinutes: 250,
        stops: 0,
      },
    ],
    fareComponents: [
      { brand: { code: marcaIda, name: marcaIda }, segmentRefs: [0] },
      { brand: { code: 'SL', name: 'LIGHT' }, segmentRefs: [1] },
    ],
    fetchedAt: '2026-10-19T00:00:00Z',
    expiresAt: '2026-10-19T00:30:00Z',
  };
}

describe('faresToMerge', () => {
  const ida = combo('4402', 'SL', '4403');
  const otraVuelta = combo('4402', 'SL', '4405');
  const otraIda = combo('4410', 'SL', '4403');
  const otraMarca = combo('4402', 'KM', '4403');

  it('del mismo turno suma todas las tarifas que llegaron', () => {
    expect(faresToMerge([ida, otraIda], 3, 3)).toEqual([ida, otraIda]);
  });

  it('si llegó otra búsqueda mientras se pedían, no suma ninguna', () => {
    expect(faresToMerge([ida, otraIda], 3, 4)).toEqual([]);
    expect(faresToMerge([ida], 3, 4, ida)).toEqual([]);
  });

  it('de una vuelta sólo suma las que llevan la ida y la tarifa de ida elegidas', () => {
    expect(faresToMerge([otraVuelta, otraIda, otraMarca], 1, 1, ida)).toEqual([otraVuelta]);
  });
});

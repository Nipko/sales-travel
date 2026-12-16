import { describe, expect, it } from 'vitest';
import {
  EXPIRED_ORDER_STATUS,
  firstDepartureOf,
  isExpiredFlightOrder,
} from './expired-flight-order';
import type { Order } from './order-model';
import { reservationHero } from './reservation-detail-view';

const NOW = new Date('2026-12-10T15:00:00Z');

function order(patch: Partial<Order> = {}): Order {
  return {
    id: '3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c',
    pnr: 'ABC123',
    status: 'confirmed',
    orderNumber: 8,
    provider: 'sabre',
    searchCriteria: { origin: 'BOG', destination: 'MIA', departureDate: '2026-11-27' },
    selectedOffer: {
      itineraries: [
        {
          segments: [
            {
              carrier: 'AV',
              flightNumber: '10',
              origin: 'BOG',
              destination: 'MIA',
              departureAt: '2026-11-27T07:00:00-05:00',
              arrivalAt: '2026-11-27T11:00:00-05:00',
              durationMinutes: 240,
            },
          ],
          totalDurationMinutes: 240,
          stops: 0,
        },
      ],
    },
    passengers: [],
    totalAmount: 500_00,
    currency: 'USD',
    createdAt: '2026-11-20T10:00:00Z',
    ...patch,
  };
}

describe('isExpiredFlightOrder — «Vencida» en vez de «Confirmada» (CAMP-08)', () => {
  it('confirmada con el vuelo ya salido', () => {
    expect(isExpiredFlightOrder(order(), NOW)).toBe(true);
  });

  it('con el vuelo por delante sigue confirmada', () => {
    expect(
      isExpiredFlightOrder(
        order({ selectedOffer: undefined, searchCriteria: { departureDate: '2026-12-24' } }),
        NOW,
      ),
    ).toBe(false);
  });

  it('sólo confirmadas de vuelos: emitida, auto u hotel no', () => {
    expect(isExpiredFlightOrder(order({ status: 'ticketed' }), NOW)).toBe(false);
    expect(isExpiredFlightOrder(order({ status: 'pending' }), NOW)).toBe(false);
    expect(isExpiredFlightOrder(order({ provider: 'agent-cars' }), NOW)).toBe(false);
    expect(
      isExpiredFlightOrder(
        order({ searchCriteria: { vertical: 'hotels', departureDate: '2026-11-27' } }),
        NOW,
      ),
    ).toBe(false);
  });

  it('sin segmentos usa la fecha de ida, sin darla por salida antes de tiempo', () => {
    const sinOferta = order({
      selectedOffer: undefined,
      searchCriteria: { departureDate: '2026-12-10' },
    });
    expect(firstDepartureOf(sinOferta)).toBe(Date.parse('2026-12-11T12:00:00Z'));
    expect(isExpiredFlightOrder(sinOferta, NOW)).toBe(false);
    expect(isExpiredFlightOrder(sinOferta, new Date('2026-12-11T12:00:00Z'))).toBe(true);
  });

  it('sin fecha legible no se marca', () => {
    expect(isExpiredFlightOrder(order({ selectedOffer: undefined, searchCriteria: {} }), NOW)).toBe(
      false,
    );
  });

  it('el detalle la titula «Vencida», sin «Pendiente de emisión»', () => {
    const hero = reservationHero(
      order({
        capabilities: {
          retrieve: true,
          cancel: true,
          pay: false,
          services: false,
          reshop: false,
          issue: true,
        },
      }),
      NOW,
    );
    expect(hero).toEqual({
      kind: 'expired',
      label: EXPIRED_ORDER_STATUS.label,
      tone: 'danger',
      description: EXPIRED_ORDER_STATUS.description,
    });
  });
});

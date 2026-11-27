import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OfferSchema } from '@sales-travel/canonical';
import { FlightSearchCriteriaSchema } from '@sales-travel/domain';
import { describe, expect, it } from 'vitest';
import {
  documentsOf,
  mapCommitResult,
  mapReservationView,
  reservationOf,
  statusOf,
} from './booking/reservation.mapper';
import { mapPriceResponse } from './price/price.response.mapper';
import { mapSearchResponse, readOfferRef } from './shop/search.response.mapper';

/**
 * Respuestas REALES del DevKit oficial de Travelport («V11 JSON API Dev Kit GDS Air Reference
 * Payload Path v26.11.1», descargado el 2026-11-27 de developer.travelport.com), recortadas a lo
 * que usan los tests. Son ejemplos de preproducción de Travelport, no capturas de nuestra cuenta.
 */
function devkit(name: string): unknown {
  return JSON.parse(readFileSync(join(__dirname, '__fixtures__', name), 'utf8')) as unknown;
}

const TENANT = '00000000-0000-4000-8000-000000000001';
const NOW = new Date('2025-12-01T12:00:00Z');
const roundTrip = FlightSearchCriteriaSchema.parse({
  origin: 'ORD',
  destination: 'DEN',
  departureDate: '2026-01-02',
  returnDate: '2026-01-09',
  paxCount: { adults: 2 },
  currency: 'AUD',
});

describe('DevKit: búsqueda ida y vuelta', () => {
  const { offers, warnings } = mapSearchResponse(
    devkit('devkit-search-round-trip.json'),
    roundTrip,
    TENANT,
    NOW,
  );

  it('produce ofertas canónicas válidas, sin descartar segmentos por offset', () => {
    expect(offers.length).toBeGreaterThan(0);
    for (const o of offers) expect(() => OfferSchema.parse(o)).not.toThrow();
    expect(warnings.filter((w) => w.code === 'missing-utc-offset')).toEqual([]);
  });

  it('BestCombinablePrice es el precio del viaje: ida y vuelta combinadas por CombinabilityCode', () => {
    const first = offers[0]!;
    expect(first.total).toEqual({ amountMinor: 92180, currency: 'AUD' });
    expect(first.itineraries).toHaveLength(2);
    expect(first.provider.offerRef).toBe('o1:p0|o2:p4');
    expect(readOfferRef(first)?.catalogId).toBe('e1ac2382-e5cf-488c-8095-eef9f79622a3');
  });

  it('horas locales sin offset → zona del aeropuerto (ORD en enero = -06:00)', () => {
    expect(offers[0]!.itineraries![0]!.segments[0]).toMatchObject({
      carrier: 'AA',
      flightNumber: '2833',
      departureAt: '2026-01-02T08:20:00-06:00',
      arrivalAt: '2026-01-02T10:08:00-07:00',
      durationMinutes: 168,
      bookingClass: 'G',
    });
  });

  it('desglose por pasajero con quantity, y «Not Offered» con espacio se reconoce', () => {
    const first = offers[0]!;
    expect(first.fareBreakdown).toEqual([expect.objectContaining({ paxType: 'ADT', paxCount: 2 })]);
    expect(first.fareComponents![0]!.brand).toMatchObject({ code: 'MAIN', name: 'Main Cabin' });
    expect(first.fareComponents![0]!.includes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'refund', status: 'not-offered' }),
        expect.objectContaining({ kind: 'change', status: 'included' }),
      ]),
    );
    expect(first.policies).toEqual({ changeable: true, refundable: false });
  });
});

describe('DevKit: AirPrice ida y vuelta', () => {
  it('lee OfferID[] y el identificador con _PC', () => {
    const offer = mapSearchResponse(devkit('devkit-search-round-trip.json'), roundTrip, TENANT, NOW)
      .offers[0]!;
    const result = mapPriceResponse(
      devkit('devkit-price-round-trip.json'),
      offer,
      readOfferRef(offer)!,
      NOW,
    );
    expect(result.offer.total.amountMinor).toBeGreaterThan(0);
    expect(result.offer.provider.raw?.['pricedCatalogId']).not.toMatch(/_PC$/);
    expect(() => OfferSchema.parse(result.offer)).not.toThrow();
  });
});

describe('DevKit: commits', () => {
  it('reserva retenida: localizador 1G, de aerolínea y plazo de emisión en UTC', () => {
    const body = devkit('devkit-commit-held.json');
    expect(mapCommitResult(body, [])).toMatchObject({
      outcome: 'CONFIRMED',
      pnr: 'DVYN6N',
      items: [{ kind: 'flight', status: 'CONFIRMED', statusCode: 'HK' }],
    });
    expect(mapReservationView(body)).toMatchObject({
      status: 'confirmed',
      airlineLocators: [{ carrierCode: 'UA', locator: 'PZJN75' }],
      ticketingDeadline: { date: '2025-12-02', time: '23:59', zone: 'UTC' },
    });
  });

  it('emisión: el tiquete sale de ReceiptPayment.Document', () => {
    const reservation = reservationOf(devkit('devkit-commit-ticketed.json'));
    expect(documentsOf(reservation)).toEqual([
      { number: '0169905444527', kind: 'TICKET', status: 'ISSUED' },
    ]);
    expect(statusOf(reservation)).toBe('ticketed');
  });

  it('emitida y cancelada: sin Offer y con ReceiptCancellation se lee cancelada', () => {
    const reservation = reservationOf(devkit('devkit-commit-cancelled.json'));
    expect(documentsOf(reservation)).toHaveLength(1);
    expect(statusOf(reservation)).toBe('cancelled');
  });
});

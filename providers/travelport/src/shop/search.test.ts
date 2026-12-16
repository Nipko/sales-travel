import { OfferSchema } from '@sales-travel/canonical';
import { FlightSearchCriteriaSchema } from '@sales-travel/domain';
import { describe, expect, it } from 'vitest';
import { SEARCH_ONE_WAY, SEARCH_ROUND_TRIP } from '../__fixtures__/synthetic';
import { isoDurationMinutes, resolveFlightTimes } from './airport-time';
import { buildSearchRequest } from './search.request.builder';
import { mapSearchResponse, readOfferRef } from './search.response.mapper';

const TENANT = '00000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-01T12:00:00Z');

const oneWay = FlightSearchCriteriaSchema.parse({
  origin: 'BOG',
  destination: 'MIA',
  departureDate: '2026-12-15',
  paxCount: { adults: 1 },
  currency: 'USD',
});

describe('buildSearchRequest', () => {
  it('pide Journey, offersPerPage y sólo GDS por defecto', () => {
    const body = buildSearchRequest(
      FlightSearchCriteriaSchema.parse({
        origin: 'BOG',
        destination: 'LIM',
        departureDate: '2026-12-15',
        returnDate: '2026-12-22',
        paxCount: { adults: 2, children: 1, childAges: [7], infants: 1 },
        cabin: 'business',
        currency: 'COP',
      }),
      { contentSources: ['GDS'], offersPerPage: 50 },
    );
    expect(body['@type']).toBe('CatalogProductOfferingsQueryRequest');
    const req = body['CatalogProductOfferingsRequest'] as Record<string, unknown>;
    expect(req['@type']).toBe('CatalogProductOfferingsRequestAir');
    expect(req['offersPerPage']).toBe(50);
    expect(req['contentSourceList']).toEqual(['GDS']);
    expect(req['PassengerCriteria']).toEqual([
      { '@type': 'PassengerCriteria', number: 2, passengerTypeCode: 'ADT' },
      { '@type': 'PassengerCriteria', number: 1, passengerTypeCode: 'CNN', age: 7 },
      { '@type': 'PassengerCriteria', number: 1, passengerTypeCode: 'INF' },
    ]);
    expect(req['SearchCriteriaFlight']).toEqual([
      expect.objectContaining({
        departureDate: '2026-12-15',
        From: { value: 'BOG' },
        To: { value: 'LIM' },
      }),
      expect.objectContaining({
        departureDate: '2026-12-22',
        From: { value: 'LIM' },
        To: { value: 'BOG' },
      }),
    ]);
    expect(req['PricingModifiersAir']).toMatchObject({ currencyCode: 'COP' });
    expect(req['SearchModifiersAir']).toMatchObject({
      CabinPreference: [{ cabins: ['Business'] }],
    });
    expect(req['CustomResponseModifiersAir']).toMatchObject({ SearchRepresentation: 'Journey' });
  });
});

describe('mapSearchResponse', () => {
  it('solo ida: una oferta canónica válida por marca, con referencia reutilizable', () => {
    const { offers, warnings } = mapSearchResponse(SEARCH_ONE_WAY, oneWay, TENANT, NOW);
    expect(warnings).toEqual([]);
    expect(offers).toHaveLength(2);
    for (const offer of offers) expect(() => OfferSchema.parse(offer)).not.toThrow();

    const [basic, flex] = offers;
    expect(basic!.total).toEqual({ amountMinor: 32050, currency: 'USD' });
    expect(basic!.provider).toMatchObject({ name: 'travelport', offerRef: 'o1:p0', source: 'GDS' });
    expect(basic!.itineraries![0]!.segments[0]).toMatchObject({
      carrier: 'AV',
      flightNumber: '20',
      departureAt: '2026-12-15T08:15:00-05:00',
      arrivalAt: '2026-12-15T13:05:00-05:00',
      durationMinutes: 230,
      bookingClass: 'Q',
      cabin: 'economy',
    });
    expect(basic!.fareFamily).toEqual({ name: 'BASIC', cabin: 'economy' });
    expect(basic!.policies).toEqual({ changeable: true, refundable: false });
    expect(basic!.fareBreakdown![0]!.taxLines).toHaveLength(2);
    expect(flex!.policies).toEqual({ changeable: true, refundable: true });
    expect(basic!.expiresAtSource).toBe('platform-policy');
    expect(Date.parse(basic!.expiresAt) - NOW.getTime()).toBe(11 * 60_000);

    expect(readOfferRef(basic!)).toEqual({
      catalogId: 'cat-synthetic-0001',
      legs: [{ offering: 'o1', product: 'p0' }],
      contentSource: 'GDS',
    });
  });

  it('ida y vuelta: cada ida con todas sus vueltas combinables, de la más barata a la más cara (CAMP-06)', () => {
    const rt = FlightSearchCriteriaSchema.parse({
      origin: 'BOG',
      destination: 'LIM',
      departureDate: '2026-12-15',
      returnDate: '2026-12-22',
      paxCount: { adults: 1 },
      currency: 'USD',
    });
    const { offers } = mapSearchResponse(SEARCH_ROUND_TRIP, rt, TENANT, NOW);
    // Las dos vueltas comparten código con la ida: salen las dos, la más barata primero.
    expect(offers.map((o) => o.provider.offerRef)).toEqual(['o1:p0|o2:p2', 'o1:p0|o2:p3']);
    expect(new Set(offers.map((o) => o.itineraries![0]!.segments[0]!.departureAt)).size).toBe(1);
    const offer = offers[0]!;
    expect(offer.itineraries).toHaveLength(2);
    expect(offer.itineraries![1]!.segments[0]!.departureAt).toBe('2026-12-22T10:30:00-05:00');
    expect(offer.fareComponents!.map((c) => c.segmentRefs)).toEqual([[0], [1]]);
  });

  it('sin identificador de catálogo no devuelve ofertas: no se podrían reservar', () => {
    const body = structuredClone(SEARCH_ONE_WAY) as {
      CatalogProductOfferingsResponse: { CatalogProductOfferings: Record<string, unknown> };
    };
    delete body.CatalogProductOfferingsResponse.CatalogProductOfferings['Identifier'];
    const { offers, warnings } = mapSearchResponse(body, oneWay, TENANT, NOW);
    expect(offers).toEqual([]);
    expect(warnings).toEqual([{ code: 'catalog-without-identifier' }]);
  });
});

describe('resolveFlightTimes', () => {
  it('usa el offset que traiga la hora', () => {
    expect(
      resolveFlightTimes({
        origin: 'XXX',
        destination: 'YYY',
        departureDate: '2026-06-01',
        departureTime: '10:00:00-03:00',
        arrivalDate: '2026-06-01',
        arrivalTime: '12:00:00-05:00',
      }),
    ).toEqual({
      departureAt: '2026-06-01T10:00:00-03:00',
      arrivalAt: '2026-06-01T12:00:00-05:00',
      durationMinutes: 240,
    });
  });

  it('respeta el horario de verano del destino (MIA en julio = -04:00)', () => {
    expect(
      resolveFlightTimes({
        origin: 'BOG',
        destination: 'MIA',
        departureDate: '2026-07-01',
        departureTime: '08:00',
        arrivalDate: '2026-07-01',
        arrivalTime: '12:50',
      }),
    ).toMatchObject({ arrivalAt: '2026-07-01T12:50:00-04:00', durationMinutes: 230 });
  });

  it('deduce el offset de un aeropuerto desconocido con la duración del vuelo', () => {
    expect(
      resolveFlightTimes({
        origin: 'BOG',
        destination: 'ZZZ',
        departureDate: '2026-06-01',
        departureTime: '10:00',
        arrivalDate: '2026-06-01',
        arrivalTime: '15:00',
        durationMinutes: 240,
      })?.arrivalAt,
    ).toBe('2026-06-01T15:00:00-04:00');
  });

  it('sin forma de saber el offset, no inventa', () => {
    expect(
      resolveFlightTimes({
        origin: 'ZZZ',
        destination: 'YYY',
        departureDate: '2026-06-01',
        departureTime: '10:00',
        arrivalDate: '2026-06-01',
        arrivalTime: '15:00',
      }),
    ).toBeUndefined();
  });

  it('isoDurationMinutes', () => {
    expect(isoDurationMinutes('PT3H50M')).toBe(230);
    expect(isoDurationMinutes('P1DT2H')).toBe(1560);
    expect(isoDurationMinutes('nope')).toBeUndefined();
  });
});

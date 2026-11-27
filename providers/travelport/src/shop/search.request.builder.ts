import type { CabinClass } from '@sales-travel/canonical';
import { searchLegs, type FlightSearchCriteria } from '@sales-travel/domain';
import type { TravelportConfig } from '../config';

export const SEARCH_PATH = 'air/catalog/search/catalogproductofferings';

/** Travelport admite 1–4 upsells por vuelo en la búsqueda (docs/travelport/01 §4.1). */
const MAX_UPSELLS = 4;

/**
 * Cabinas de Travelport. Los valores salen de la guía de búsqueda (`CabinPreference.cabins`);
 * no se vieron en un ejemplo completo: se confirman en el sandbox (docs/travelport/02 §Pendientes).
 */
const CABIN: Readonly<Record<CabinClass, string>> = {
  economy: 'Economy',
  premium_economy: 'PremiumEconomy',
  business: 'Business',
  first: 'First',
};

/** Pasajeros en PTC de Travelport: niño con edad es CNN; infante sin asiento INF, con asiento INS. */
export function passengerCriteria(criteria: FlightSearchCriteria): Record<string, unknown>[] {
  const pax = criteria.paxCount;
  const out: Record<string, unknown>[] = [
    { '@type': 'PassengerCriteria', number: pax.adults, passengerTypeCode: 'ADT' },
  ];
  const children = pax.children ?? 0;
  if (children > 0) {
    const ages = pax.childAges ?? [];
    if (ages.length === children) {
      const byAge = new Map<number, number>();
      for (const age of ages) byAge.set(age, (byAge.get(age) ?? 0) + 1);
      for (const [age, number] of [...byAge.entries()].sort((a, b) => a[0] - b[0])) {
        out.push({ '@type': 'PassengerCriteria', number, passengerTypeCode: 'CNN', age });
      }
    } else {
      out.push({
        '@type': 'PassengerCriteria',
        number: children,
        passengerTypeCode: 'CNN',
        age: 8,
      });
    }
  }
  const infants = pax.infants ?? 0;
  const withSeat = Math.min(pax.infantsWithSeat ?? 0, infants);
  if (infants - withSeat > 0) {
    out.push({
      '@type': 'PassengerCriteria',
      number: infants - withSeat,
      passengerTypeCode: 'INF',
    });
  }
  if (withSeat > 0) {
    out.push({ '@type': 'PassengerCriteria', number: withSeat, passengerTypeCode: 'INS' });
  }
  return out;
}

export function buildSearchRequest(
  criteria: FlightSearchCriteria,
  cfg: Pick<TravelportConfig, 'contentSources' | 'offersPerPage'>,
): Record<string, unknown> {
  const legs = searchLegs(criteria);
  const request: Record<string, unknown> = {
    '@type': 'CatalogProductOfferingsRequestAir',
    // Obligatorio en Journey: sin él, el precio y el alta en workbench por referencia fallan.
    offersPerPage: cfg.offersPerPage,
    maxNumberOfUpsellsToReturn: MAX_UPSELLS,
    contentSourceList: [...cfg.contentSources],
    PassengerCriteria: passengerCriteria(criteria),
    SearchCriteriaFlight: legs.map((leg) => ({
      '@type': 'SearchCriteriaFlight',
      departureDate: leg.departureDate,
      From: { value: leg.origin },
      To: { value: leg.destination },
    })),
    PricingModifiersAir: {
      '@type': 'PricingModifiersAir',
      currencyCode: criteria.currency,
    },
    CustomResponseModifiersAir: {
      '@type': 'CustomResponseModifiersAir',
      SearchRepresentation: 'Journey',
    },
  };
  if (criteria.cabin !== undefined) {
    request['SearchModifiersAir'] = {
      '@type': 'SearchModifiersAir',
      CabinPreference: [
        {
          '@type': 'CabinPreference',
          preferenceType: 'Permitted',
          cabins: [CABIN[criteria.cabin]],
        },
      ],
    };
  }
  // Forma del DevKit oficial (v26.11.1): `@type` en la raíz, sin clave envolvente.
  return {
    '@type': 'CatalogProductOfferingsQueryRequest',
    CatalogProductOfferingsRequest: request,
  };
}

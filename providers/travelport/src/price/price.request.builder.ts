import type { FlightSearchCriteria } from '@sales-travel/domain';
import { passengerCriteria } from '../shop/search.request.builder';
import type { TravelportOfferRef } from '../shop/search.response.mapper';

export const PRICE_PATH = 'air/price/offers/buildfromcatalogproductofferings';

/** `CatalogProductOfferingSelection[]`: una entrada por trayecto, con su producto. */
export function catalogSelection(ref: TravelportOfferRef): Record<string, unknown>[] {
  return ref.legs.map((leg) => ({
    CatalogProductOfferingIdentifier: { Identifier: { value: leg.offering } },
    ProductIdentifier: [{ Identifier: { value: leg.product } }],
  }));
}

/**
 * AirPrice por referencia (docs/travelport/01 §4.2). Sin modificadores de precio a propósito: los
 * que se manden REEMPLAZAN a los de la búsqueda, y la moneda y el tipo de tarifa ya van en ella.
 * Tampoco se manda BIN de tarjeta: no manejamos tarjetas (PCI SAQ-A).
 */
export function buildPriceRequest(
  ref: TravelportOfferRef,
  criteria: FlightSearchCriteria,
): Record<string, unknown> {
  return {
    OfferQueryBuildFromCatalogProductOfferings: {
      BuildFromCatalogProductOfferingsRequest: {
        '@type': 'BuildFromCatalogProductOfferingsRequestAir',
        validateInventoryInd: true,
        CatalogProductOfferingsIdentifier: { Identifier: { value: ref.catalogId } },
        CatalogProductOfferingSelection: catalogSelection(ref),
        PassengerCriteria: passengerCriteria(criteria),
      },
    },
  };
}

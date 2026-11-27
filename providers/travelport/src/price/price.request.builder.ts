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
 * Cuerpo por referencia contra el catálogo de la BÚSQUEDA, con la forma del DevKit oficial
 * (v26.11.1): `@type` en la raíz y la petición bajo `BuildFromCatalogProductOfferingsRequestAir`.
 * Lo comparten AirPrice y el alta de la oferta en el workbench: el DevKit usa el mismo
 * identificador de catálogo en los dos, aunque haya habido un AirPrice en medio.
 */
export function buildFromCatalogRequest(
  ref: TravelportOfferRef,
  extra: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    '@type': 'OfferQueryBuildFromCatalogProductOfferings',
    BuildFromCatalogProductOfferingsRequestAir: {
      '@type': 'BuildFromCatalogProductOfferingsRequestAir',
      ...extra,
      CatalogProductOfferingsIdentifier: { Identifier: { value: ref.catalogId } },
      CatalogProductOfferingSelection: catalogSelection(ref),
    },
  };
}

/**
 * AirPrice por referencia (docs/travelport/01 §4.2). Sin modificadores de precio a propósito: los
 * que se manden REEMPLAZAN a los de la búsqueda. Los pasajeros salen del catálogo cacheado, como
 * en el DevKit. Tampoco se manda BIN de tarjeta: no manejamos tarjetas (PCI SAQ-A).
 */
export function buildPriceRequest(ref: TravelportOfferRef): Record<string, unknown> {
  return buildFromCatalogRequest(ref, { validateInventoryInd: true });
}

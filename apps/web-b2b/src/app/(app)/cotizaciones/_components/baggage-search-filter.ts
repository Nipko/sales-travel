import { fareAttributes } from '../../../../lib/fare-attributes';
import type { Offer } from '../actions';

/**
 * «Con equipaje de mano» / «con equipaje de bodega», elegido en el formulario de búsqueda.
 *
 * Filtra TARIFAS, no vuelos: el filtro del panel lateral deja un vuelo si alguna de sus tarifas
 * lleva la pieza, y dentro de la tarjeta seguían las LIGHT sin maleta. Aquí se van las tarifas que
 * no la incluyen, y un vuelo sin ninguna que la incluya desaparece con ellas.
 *
 * Se filtra sobre lo ya traído, en el navegador, como el resto de filtros (docs/platform/18): ni
 * LATAM NDC ni Travelport aceptan la franquicia como criterio, y en Sabre pedirla cambiaría qué
 * tarifas cotiza el BFM sin que los otros proveedores hicieran lo mismo.
 *
 * Una tarifa SIN DATO de esa pieza se OCULTA y se cuenta aparte. El vendedor pidió «con equipaje»
 * para prometérselo al cliente; mostrarle una tarifa de la que no sabemos si lo lleva sería
 * prometer algo que no tenemos. El aviso dice cuántas se ocultaron por falta de dato, para que no
 * parezca que no existen. «Con cargo» tampoco es «incluye»: se oculta como las que no lo traen.
 */
export interface BaggageWanted {
  readonly carryOn: boolean;
  readonly checked: boolean;
}

export const NO_BAGGAGE_WANTED: BaggageWanted = { carryOn: false, checked: false };

export function wantsBaggage(wanted: BaggageWanted): boolean {
  return wanted.carryOn || wanted.checked;
}

/** `match` = trae lo pedido; `missing` = alguna pieza no va o va con cargo; `unknown` = sin dato. */
export type BaggageMatch = 'match' | 'missing' | 'unknown';

const NO_MONEY = () => '';

/**
 * Mira la oferta ENTERA (`leg` sin fijar): en ida y vuelta, lo que cumplen los dos trayectos. Una
 * ida con maleta y una vuelta sin ella no es «con equipaje de bodega».
 */
export function offerBaggageMatch(offer: Offer, wanted: BaggageWanted): BaggageMatch {
  const attrs = fareAttributes(offer, undefined, NO_MONEY);
  const pieces = [
    ...(wanted.carryOn ? [attrs.carryOn.value] : []),
    ...(wanted.checked ? [attrs.checked.value] : []),
  ];
  // Una pieza que se sabe que falta pesa más que otra sin dato: la tarifa no sirve igual.
  if (pieces.some((value) => value === 'no' || value === 'partial')) return 'missing';
  if (pieces.some((value) => value === 'unknown')) return 'unknown';
  return 'match';
}

export interface BaggageFilterResult {
  readonly offers: Offer[];
  /** Tarifas que no incluyen lo pedido (o lo cobran aparte). */
  readonly hiddenMissing: number;
  /** Tarifas cuyo proveedor no informa esa pieza. */
  readonly hiddenUnknown: number;
}

export function filterOffersByBaggage(
  offers: readonly Offer[],
  wanted: BaggageWanted,
): BaggageFilterResult {
  if (!wantsBaggage(wanted)) return { offers: [...offers], hiddenMissing: 0, hiddenUnknown: 0 };
  const kept: Offer[] = [];
  let hiddenMissing = 0;
  let hiddenUnknown = 0;
  for (const offer of offers) {
    const match = offerBaggageMatch(offer, wanted);
    if (match === 'match') kept.push(offer);
    else if (match === 'missing') hiddenMissing += 1;
    else hiddenUnknown += 1;
  }
  return { offers: kept, hiddenMissing, hiddenUnknown };
}

/** «equipaje de mano», «equipaje de bodega» o «equipaje de mano y bodega». */
export function baggageWantedLabel(wanted: BaggageWanted): string {
  if (wanted.carryOn && wanted.checked) return 'equipaje de mano y bodega';
  return wanted.carryOn ? 'equipaje de mano' : 'equipaje de bodega';
}

export function baggageNoticeTitle(wanted: BaggageWanted): string {
  return `Mostrando solo tarifas con ${baggageWantedLabel(wanted)}`;
}

function tarifas(n: number): string {
  return n === 1 ? '1 tarifa' : `${String(n)} tarifas`;
}

/** El detalle del aviso: cuántas se ocultaron y por qué. Vacío si no se ocultó ninguna. */
export function baggageNoticeDetail(result: BaggageFilterResult): string {
  const parts: string[] = [];
  if (result.hiddenMissing > 0) {
    parts.push(
      `${tarifas(result.hiddenMissing)} ${result.hiddenMissing === 1 ? 'que no lo incluye' : 'que no lo incluyen'}`,
    );
  }
  if (result.hiddenUnknown > 0) {
    parts.push(`${tarifas(result.hiddenUnknown)} sin dato de equipaje del proveedor`);
  }
  if (parts.length === 0) return '';
  return `Ocultas: ${parts.join(' y ')}.`;
}

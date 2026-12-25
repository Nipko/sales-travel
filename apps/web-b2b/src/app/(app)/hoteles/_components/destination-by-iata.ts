import { CITY_AREAS, areaOfAirport } from '../../../../lib/airport-cities';
import { getAirportByCode, loadFullDataset, normalizeSearchText } from '../../../../lib/airports';
import type { GeoSuggestion } from '../actions';
import type { DestinationSuggestionsResult } from './destination-suggestions';

/*
 * Buscar hoteles por código IATA: «CTG» → Cartagena, Colombia.
 *
 * Los proveedores de hoteles no traen el código en su lista de ciudades (TBO: docs/tbo/05 §8.5), así
 * que se traduce a la ciudad a la que sirve el aeropuerto y se pregunta por su nombre. El país decide
 * entre homónimas: CTG es la Cartagena de Colombia y nunca la de España.
 */

export interface IataCity {
  readonly code: string;
  /** Los nombres por los que la puede tener un proveedor, en español y en inglés. */
  readonly names: readonly string[];
  readonly countryCode: string;
  readonly country: string;
}

/**
 * Aeropuertos cuyo municipio, que es lo que trae el catálogo, no es la ciudad donde se duerme, o
 * que un proveedor puede tener con otro nombre. Los de `CITY_AREAS` ya lo resuelven allí.
 */
const HOTEL_CITY_NAMES: Readonly<Record<string, readonly string[]>> = {
  ATH: ['Atenas', 'Athens'],
  AUA: ['Aruba', 'Oranjestad'],
  AMS: ['Ámsterdam'],
  BRU: ['Bruselas', 'Brussels'],
  CCS: ['Caracas'],
  CUR: ['Curazao', 'Willemstad', 'Curacao'],
  CUZ: ['Cusco', 'Cuzco'],
  DPS: ['Bali', 'Kuta'],
  ESM: ['Esmeraldas'],
  FRA: ['Frankfurt', 'Frankfurt am Main'],
  GUA: ['Ciudad de Guatemala', 'Guatemala City'],
  HAV: ['La Habana', 'Havana'],
  LIS: ['Lisboa', 'Lisbon'],
  LPB: ['La Paz'],
  LYS: ['Lyon'],
  MRS: ['Marsella', 'Marseille'],
  MVD: ['Montevideo'],
  NVT: ['Navegantes', 'Balneário Camboriú'],
  PAC: ['Ciudad de Panamá', 'Panama City'],
  PMV: ['Isla Margarita', 'Porlamar', 'Margarita Island'],
  PSO: ['Pasto', 'San Juan de Pasto'],
  PTY: ['Ciudad de Panamá', 'Panama City'],
  RTB: ['Roatán'],
  SAW: ['Estambul', 'Istanbul'],
  IST: ['Estambul', 'Istanbul'],
  SJD: ['Los Cabos', 'San José del Cabo', 'Cabo San Lucas'],
  VCE: ['Venecia', 'Venice'],
  VRA: ['Varadero', 'Matanzas'],
  VVI: ['Santa Cruz de la Sierra', 'Santa Cruz'],
};

/** «Buenos Aires (Ezeiza)», «Nice, Alpes-Maritimes», «La Paz / El Alto» → la ciudad sola. */
function plainCity(city: string): string {
  return (city.split(/[(,/]/)[0] ?? '').trim();
}

function uniqueNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  return names.filter((name) => {
    const key = normalizeSearchText(name);
    if (key === '' || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** La ciudad de un código IATA, de aeropuerto o de ciudad. `undefined` si no es un código vendible. */
export async function cityOfIata(query: string): Promise<IataCity | undefined> {
  const code = query.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return undefined;
  await loadFullDataset();

  const area = CITY_AREAS.find((a) => a.code === code) ?? areaOfAirport(code);
  if (area !== undefined) {
    const inDataset = getAirportByCode(area.airports[0]?.code ?? code)?.city ?? '';
    return {
      code,
      names: uniqueNames([area.city, plainCity(inDataset)]),
      countryCode: area.countryCode,
      country: area.country,
    };
  }

  const airport = getAirportByCode(code);
  // Una pista sin vuelos regulares no es un destino: «nei» es el comienzo de Neiva, no Terney.
  if (airport === undefined || airport.scheduled === false) return undefined;
  const names = uniqueNames(HOTEL_CITY_NAMES[code] ?? [plainCity(airport.city)]);
  if (names.length === 0) return undefined;
  return { code, names, countryCode: airport.countryCode, country: airport.country };
}

function countryNames(city: IataCity): Set<string> {
  const names = [city.country];
  for (const language of ['es', 'en', 'pt']) {
    try {
      names.push(
        new Intl.DisplayNames([language], { type: 'region' }).of(city.countryCode) ?? city.country,
      );
    } catch {
      // Un país que el ICU no conoce: queda el nombre del catálogo de aeropuertos.
    }
  }
  return new Set(names.map(normalizeSearchText));
}

/**
 * ¿La sugerencia está en el país del código? El país llega como nombre («Colombia»), como código del
 * proveedor (`COU_CO`) o sólo en el texto («Bogotá, Colombia»).
 */
function inCountry(item: GeoSuggestion, city: IataCity, countries: ReadonlySet<string>): boolean {
  if (item.country?.toUpperCase().endsWith(`_${city.countryCode}`)) return true;
  const parts = [item.country ?? '', ...item.display.split(',').slice(1)];
  return parts.some((part) => countries.has(normalizeSearchText(part)));
}

/** Las sugerencias que SON la ciudad del código; con el nombre exacto, sólo ésas. */
export function suggestionsOfIataCity(
  items: readonly GeoSuggestion[],
  city: IataCity,
): GeoSuggestion[] {
  const countries = countryNames(city);
  const names = city.names.map(normalizeSearchText);
  const own = items.filter((item) => inCountry(item, city, countries));
  const nameOf = (item: GeoSuggestion) => normalizeSearchText(plainCity(item.display));
  const exact = own.filter((item) => names.includes(nameOf(item)));
  // «Cartagena de Indias» para «Cartagena».
  const found =
    exact.length > 0
      ? exact
      : own.filter((item) => names.some((name) => nameOf(item).startsWith(`${name} `)));
  return found.slice(0, 3).map((item) => ({ ...item, iata: city.code }));
}

/**
 * Las sugerencias de lo escrito y, si es un código IATA, su ciudad primero. Lo escrito se consulta
 * siempre: tres letras también son el comienzo de un nombre («car» → Cartagena).
 */
export async function suggestWithIata(
  query: string,
  suggest: (q: string) => Promise<DestinationSuggestionsResult>,
): Promise<DestinationSuggestionsResult> {
  const city = await cityOfIata(query);
  if (city === undefined) return suggest(query);

  const typed = normalizeSearchText(query);
  const names = city.names.filter((name) => normalizeSearchText(name) !== typed);
  const [asTyped, ...byName] = await Promise.all([suggest(query), ...names.map(suggest)]);
  const seen = new Set<string>();
  const unique = (items: readonly GeoSuggestion[]) =>
    items.filter((item) => !seen.has(item.gid) && Boolean(seen.add(item.gid)));

  const candidates = unique([...byName, asTyped].flatMap((res) => res.items));
  const ofCity = suggestionsOfIataCity(candidates, city);
  seen.clear();
  const items = unique([...ofCity, ...asTyped.items]);
  if (items.length > 0) return { items };
  // Vacío sólo quiere decir «no hay» si todas las consultas respondieron.
  const error = [asTyped, ...byName].find((res) => res.error !== undefined)?.error;
  return error === undefined ? { items } : { items, error };
}

/**
 * Una búsqueda que no llegó a los proveedores porque el destino no tiene hoteles a los que
 * preguntar (todavía). No es un error del vendedor ni "no hay disponibilidad": se le dice qué pasó
 * y qué puede hacer ahora, con el nombre del destino que eligió.
 */
export type DestinationUnavailableReason =
  | 'CATALOG_NOT_SYNCED'
  | 'CITY_WITHOUT_HOTELS'
  | 'CITY_LOAD_FAILED';

const REASONS: ReadonlySet<string> = new Set<DestinationUnavailableReason>([
  'CATALOG_NOT_SYNCED',
  'CITY_WITHOUT_HOTELS',
  'CITY_LOAD_FAILED',
]);

export function destinationUnavailableReason(
  reason: string | undefined,
): DestinationUnavailableReason | undefined {
  return reason !== undefined && REASONS.has(reason)
    ? (reason as DestinationUnavailableReason)
    : undefined;
}

export interface DestinationUnavailableView {
  readonly title: string;
  readonly body: string;
  readonly tips: readonly string[];
  /** La acción principal: reintentar sólo cuando el fallo es pasajero. */
  readonly primary: 'retry' | 'change-destination';
}

/** "Miches, El Seibo, República Dominicana" → "Miches". */
function placeName(label: string | undefined): string | undefined {
  const first = label?.split(',')[0]?.trim();
  return first ? first : undefined;
}

export function destinationUnavailableView(
  reason: DestinationUnavailableReason,
  destinationLabel?: string,
): DestinationUnavailableView {
  const place = placeName(destinationLabel);
  switch (reason) {
    case 'CATALOG_NOT_SYNCED':
      return {
        title: place
          ? `Todavía no tenemos los hoteles de ${place}`
          : 'Todavía no tenemos los hoteles de este destino',
        body: 'Los hoteles de este destino aún no llegaron a nuestro catálogo. Los catálogos se actualizan cada noche: puede aparecer mañana.',
        tips: [
          'Busca en la ciudad grande más cercana: los hoteles de la zona suelen estar ahí.',
          'Si ya conoces el hotel, búscalo por su ID.',
          'Si lo necesitas hoy, avísale al administrador de tu agencia.',
        ],
        primary: 'change-destination',
      };
    case 'CITY_WITHOUT_HOTELS':
      return {
        title: place
          ? `${place} no tiene hoteles disponibles por ahora`
          : 'Este destino no tiene hoteles disponibles por ahora',
        body: 'Tus proveedores no tienen hoteles cargados en esta ciudad.',
        tips: ['Busca en una ciudad cercana.', 'Si ya conoces el hotel, búscalo por su ID.'],
        primary: 'change-destination',
      };
    case 'CITY_LOAD_FAILED':
      return {
        title: place
          ? `No pudimos traer los hoteles de ${place}`
          : 'No pudimos traer los hoteles de este destino',
        body: 'El proveedor no respondió a tiempo. Suele resolverse en unos minutos.',
        tips: [],
        primary: 'retry',
      };
  }
}

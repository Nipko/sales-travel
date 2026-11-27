import type { BookingContactInfo, Passenger } from '@sales-travel/domain';
import { catalogSelection } from '../price/price.request.builder';
import type { TravelportOfferRef } from '../shop/search.response.mapper';

export const WORKBENCH_PATH = 'air/book/session/reservationworkbench';
export const workbenchPath = (id: string): string => `${WORKBENCH_PATH}/${encodeURIComponent(id)}`;
export const addOfferPath = (id: string): string =>
  `air/book/airoffer/reservationworkbench/${encodeURIComponent(id)}/offers/buildfromcatalogproductofferings`;
export const addTravelersPath = (id: string): string =>
  `air/book/traveler/reservationworkbench/${encodeURIComponent(id)}/travelers/list`;
export const commitPath = (id: string): string =>
  `air/book/reservation/reservations/${encodeURIComponent(id)}`;
export const reservationPath = (locator: string): string =>
  `air/book/reservation/reservations/${encodeURIComponent(locator)}`;
export const POST_COMMIT_WORKBENCH_PATH = `${WORKBENCH_PATH}/buildfromlocator`;
/** Sin `/air`: así lo publica Travelport (docs/travelport/01 §4.4). */
export const cancelItemsPath = (id: string): string =>
  `book/reservationworkbench/${encodeURIComponent(id)}/reservations/cancelitems`;

/** El cuerpo de creación del workbench es un contenedor vacío (`APIRef_WorkbenchNewCreate`). */
export function buildCreateWorkbenchRequest(): Record<string, unknown> {
  return { ReservationID: {} };
}

/**
 * Alta de la oferta por referencia. Si la oferta pasó por AirPrice se usa el identificador de la
 * lista tarifada (sin `_PC`), que es el que Travelport pide después de un AirPrice; si no, el del
 * catálogo de la búsqueda.
 */
export function buildAddOfferRequest(ref: TravelportOfferRef): Record<string, unknown> {
  return {
    OfferQueryBuildFromCatalogProductOfferings: {
      BuildFromCatalogProductOfferingsRequest: {
        '@type': 'BuildFromCatalogProductOfferingsRequestAir',
        CatalogProductOfferingsIdentifier: {
          Identifier: { value: ref.pricedCatalogId ?? ref.catalogId },
        },
        CatalogProductOfferingSelection: catalogSelection(ref),
      },
    },
  };
}

/** Un dato del pasajero que no pasa el builder. Sólo la ruta y el motivo, nunca el valor. */
export class TravelportPassengerInputError extends Error {
  constructor(
    readonly field: string,
    readonly reason: string,
  ) {
    super(`pasajero inválido para Travelport: ${field} (${reason})`);
    this.name = 'TravelportPassengerInputError';
  }
}

const NAME = /^[A-Za-zÀ-ÖØ-öø-ÿ' -]{1,60}$/;

/** El GDS sólo admite letras sin tildes en el nombre: se transliteran (José → JOSE). */
export function gdsName(raw: string, field: string): string {
  const trimmed = raw.trim();
  if (!NAME.test(trimmed))
    throw new TravelportPassengerInputError(field, 'caracteres no admitidos');
  const ascii = trimmed
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z -]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
  if (ascii.length === 0) throw new TravelportPassengerInputError(field, 'vacío tras normalizar');
  return ascii;
}

const PTC: Readonly<Record<Passenger['paxType'], string>> = { ADT: 'ADT', CHD: 'CNN', INF: 'INF' };
const GENDER: Readonly<Record<Passenger['gender'], string>> = { M: 'Male', F: 'Female' };

/**
 * `docType` de Travelport. `NationalIdentityDocument` sólo lo documentan para NDC (Iberia); en
 * GDS va igual y el sandbox dirá si lo rechaza (docs/travelport/02 §Pendientes).
 */
function docType(t: Passenger['identityDoc']['type']): string {
  return t === 'P' ? 'Passport' : 'NationalIdentityDocument';
}

function phoneOf(contact: BookingContactInfo): Record<string, unknown> | undefined {
  const digits = contact.phone.replace(/[^\d]/g, '');
  if (digits.length < 6) return undefined;
  return {
    '@type': 'Telephone',
    ...(contact.countryDialingCode === undefined
      ? {}
      : { countryAccessCode: contact.countryDialingCode.replace(/[^\d]/g, '') }),
    ...(contact.areaCode === undefined ? {} : { areaCityCode: contact.areaCode }),
    phoneNumber: digits,
    role: 'Mobile',
  };
}

/**
 * `TravelerListRequest`: todos los viajeros en una llamada (máx. 9). El contacto de la reserva va
 * en el primer adulto: la API de contacto primario no está documentada en las páginas leídas.
 */
export function buildTravelersRequest(
  passengers: readonly Passenger[],
  contact: BookingContactInfo,
): Record<string, unknown> {
  if (passengers.length === 0 || passengers.length > 9) {
    throw new TravelportPassengerInputError('passengers', 'entre 1 y 9');
  }
  const contactIndex = Math.max(
    0,
    passengers.findIndex((p) => p.paxType === 'ADT'),
  );
  const phone = phoneOf(contact);

  const travelers = passengers.map((p, i) => {
    const path = `passengers[${i}]`;
    const given = gdsName(p.givenName, `${path}.givenName`);
    const surname = gdsName(p.surname, `${path}.surname`);
    const doc = p.identityDoc;
    if (!/^[A-Za-z0-9]{3,20}$/.test(doc.number)) {
      throw new TravelportPassengerInputError(
        `${path}.identityDoc.number`,
        'alfanumérico de 3 a 20',
      );
    }
    const personName = { '@type': 'PersonNameDetail', Given: given, Surname: surname };
    return {
      '@type': 'Traveler',
      id: `trav_${i + 1}`,
      passengerTypeCode: PTC[p.paxType],
      birthDate: p.birthdate,
      gender: GENDER[p.gender],
      PersonName: personName,
      ...(i === contactIndex
        ? {
            Email: [{ value: contact.email }],
            ...(phone === undefined ? {} : { Telephone: [{ ...phone, id: `tel_${i + 1}` }] }),
          }
        : {}),
      TravelDocument: [
        {
          '@type': 'TravelDocumentDetail',
          docNumber: doc.number.toUpperCase(),
          docType: docType(doc.type),
          issueCountry: doc.issuingCountryCode,
          ...(doc.expiryDate === undefined ? {} : { expireDate: doc.expiryDate }),
          birthDate: p.birthdate,
          Gender: GENDER[p.gender],
          Nationality: p.citizenshipCountryCode,
          PersonName: personName,
        },
      ],
      ...(p.loyaltyProgramAccount === undefined ||
      p.loyaltyProgramAccount.airlineDesigCode === undefined
        ? {}
        : {
            CustomerLoyalty: [
              {
                value: p.loyaltyProgramAccount.accountNumber,
                supplier: p.loyaltyProgramAccount.airlineDesigCode,
              },
            ],
          }),
    };
  });
  return { TravelerListRequest: { '@type': 'TravelerListRequest', Traveler: travelers } };
}

/**
 * Commit. En GDS se pide el commit en dos pasos con error ante cambio de precio u horario: un
 * cambio vuelve como «Not Processed» y se descarta el workbench en vez de aceptarlo en silencio.
 * NDC no lo admite (docs/travelport/01 §4.3).
 */
export function buildCommitRequest(contentSource: string): Record<string, unknown> | undefined {
  if (contentSource !== 'GDS') return undefined;
  return {
    ReservationQueryCommitReservation: {
      '@type': 'ReservationQueryCommitReservation',
      enableTwoStepCommitInd: true,
      errorWhenOfferPriceChangesInd: true,
      errorWhenScheduleChangesInd: true,
    },
  };
}

/** Cancela todo lo reservado en un workbench post-commit. Exige un commit después. */
export function buildCancelAllRequest(): Record<string, unknown> {
  return { '@type': 'CancelRequest', cancelAllInd: true };
}

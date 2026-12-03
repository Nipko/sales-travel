import type { BookingContactInfo, Passenger } from '@sales-travel/domain';
import { buildFromCatalogRequest } from '../price/price.request.builder';
import type { TravelportOfferRef } from '../shop/search.response.mapper';

/*
 * Formas de los cuerpos según el DevKit oficial «GDS Air Reference Payload Path v26.11.1»
 * (docs/travelport/02 §2): `@type` en la raíz y sin clave envolvente.
 */

export const WORKBENCH_PATH = 'air/book/session/reservationworkbench';
export const workbenchPath = (id: string): string => `${WORKBENCH_PATH}/${encodeURIComponent(id)}`;
export const addOfferPath = (id: string): string =>
  `air/book/airoffer/reservationworkbench/${encodeURIComponent(id)}/offers/buildfromcatalogproductofferings`;
export const addTravelerPath = (id: string): string =>
  `air/book/traveler/reservationworkbench/${encodeURIComponent(id)}/travelers`;
export const primaryContactPath = (id: string): string =>
  `air/book/primarycontact/reservationworkbench/${encodeURIComponent(id)}/primarycontacts`;
export const commitPath = (id: string): string =>
  `air/book/reservation/reservations/${encodeURIComponent(id)}`;
export const reservationPath = (locator: string): string =>
  `air/book/reservation/reservations/${encodeURIComponent(locator)}`;
export const POST_COMMIT_WORKBENCH_PATH = `${WORKBENCH_PATH}/buildfromlocator`;
/** Sin `/air`: así lo publica Travelport (docs/travelport/01 §4.4). */
export const cancelItemsPath = (id: string): string =>
  `book/reservationworkbench/${encodeURIComponent(id)}/reservations/cancelitems`;

export function buildCreateWorkbenchRequest(): Record<string, unknown> {
  return { '@type': 'ReservationID' };
}

/**
 * Alta de la oferta por referencia, con el catálogo de la BÚSQUEDA aunque haya habido AirPrice:
 * así lo hace el flujo principal del DevKit.
 */
export function buildAddOfferRequest(ref: TravelportOfferRef): Record<string, unknown> {
  return buildFromCatalogRequest(ref);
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
 * `docType` de Travelport. El DevKit sólo muestra `Passport` (y licencia de conducir);
 * `NationalIdentityDocument` sale de la ayuda (NDC/Iberia). Para cédula en GDS, el sandbox dirá.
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

/** Índice del viajero que lleva el contacto de la reserva: el primer adulto. */
export function contactTravelerIndex(passengers: readonly Passenger[]): number {
  return Math.max(
    0,
    passengers.findIndex((p) => p.paxType === 'ADT'),
  );
}

/**
 * Un `Traveler` por pedido (`POST …/travelers`), como el DevKit. Se valida todo antes de llamar a
 * nadie: un nombre inválido no puede dejar un workbench a medias.
 */
export function buildTravelerRequests(
  passengers: readonly Passenger[],
  contact: BookingContactInfo,
): Record<string, unknown>[] {
  if (passengers.length === 0 || passengers.length > 9) {
    throw new TravelportPassengerInputError('passengers', 'entre 1 y 9');
  }
  const contactIndex = contactTravelerIndex(passengers);
  const phone = phoneOf(contact);

  return passengers.map((p, i) => {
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
    return {
      '@type': 'Traveler',
      id: `trav_${i + 1}`,
      passengerTypeCode: PTC[p.paxType],
      birthDate: p.birthdate,
      gender: GENDER[p.gender],
      PersonName: { '@type': 'PersonNameDetail', Given: given, Surname: surname },
      ...(i === contactIndex
        ? {
            Email: [{ value: contact.email }],
            ...(phone === undefined ? {} : { Telephone: [{ ...phone, id: `telephone_${i + 1}` }] }),
          }
        : {}),
      TravelDocument: [
        {
          '@type': 'TravelDocumentDetail',
          docNumber: doc.number.toUpperCase(),
          docType: docType(doc.type),
          issueCountry: doc.issuingCountryCode,
          ...(doc.issueDate === undefined ? {} : { issueDate: doc.issueDate }),
          ...(doc.expiryDate === undefined ? {} : { expireDate: doc.expiryDate }),
          birthDate: p.birthdate,
          Gender: GENDER[p.gender],
          PersonName: { '@type': 'PersonName', Given: given, Surname: surname },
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
}

/**
 * Contacto primario (CTCE/CTCM), atado al viajero que lo lleva por el identificador que devolvió
 * su alta (`TravelerResponse.Traveler.Identifier.value`).
 */
export function buildPrimaryContactRequest(
  contact: BookingContactInfo,
  travelerIdentifier: string,
): Record<string, unknown> {
  const phone = phoneOf(contact);
  return {
    '@type': 'PrimaryContact',
    Email: { value: contact.email },
    ...(phone === undefined ? {} : { Telephone: phone }),
    TravelerIdentifier: { Identifier: { value: travelerIdentifier } },
  };
}

/**
 * Commit. En GDS se pide el commit en dos pasos con error ante cambio de precio u horario: un
 * cambio vuelve como «Not Processed» y se descarta el workbench en vez de aceptarlo en silencio.
 * NDC no lo admite (docs/travelport/01 §4.3).
 */
export function buildCommitRequest(contentSource?: string): Record<string, unknown> {
  if (contentSource !== 'GDS') return { '@type': 'ReservationQueryCommitReservation' };
  return {
    '@type': 'ReservationQueryCommitReservation',
    enableTwoStepCommitInd: true,
    errorWhenOfferPriceChangesInd: true,
    errorWhenScheduleChangesInd: true,
  };
}

/** Cancela todo lo reservado en un workbench post-commit. Exige un commit después. */
export function buildCancelAllRequest(): Record<string, unknown> {
  return { '@type': 'CancelRequest', cancelAllInd: true };
}

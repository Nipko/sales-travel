/**
 * Las reglas del documento que exige el API al reservar (`apps/api/src/orders/dto.ts`), para que
 * el formulario las diga junto al campo. Antes sólo se miraba que no estuvieran vacíos: una cédula
 * «1.020.345.678» o un pasaporte vencido llegaban al API, y su 400 (con la ruta del campo) se
 * cambiaba por un genérico «No pudimos crear la reserva».
 */

/** Quita los separadores que el vendedor suele teclear: puntos y espacios. */
export function normalizeDocNumber(raw: string): string {
  return raw.replace(/[.\s]/g, '');
}

const DOC_NUMBER = /^[A-Za-z0-9-]{4,20}$/;
const COUNTRY = /^[A-Za-z]{2}$/;

export interface DocToCheck {
  readonly type: string;
  readonly number: string;
  readonly issuingCountryCode?: string;
  readonly expiryDate?: string;
}

/** Lo que falta o está mal del documento, en palabras del vendedor. `today` = AAAA-MM-DD. */
export function docIssues(
  doc: DocToCheck,
  citizenshipCountryCode: string | undefined,
  today: string,
): string[] {
  const out: string[] = [];
  const number = normalizeDocNumber(doc.number);
  if (!number) out.push('número de documento');
  else if (!DOC_NUMBER.test(number)) out.push('número de documento (4 a 20 letras o números)');
  if (!COUNTRY.test(citizenshipCountryCode ?? '')) out.push('nacionalidad');
  if (!COUNTRY.test(doc.issuingCountryCode ?? '')) out.push('país que emitió el documento');
  if (doc.type === 'P') {
    if (!doc.expiryDate) out.push('vencimiento del pasaporte');
    else if (doc.expiryDate <= today) out.push('un pasaporte vigente (está vencido)');
  }
  return out;
}

'use server';

import { api } from '../../lib/api';
import {
  PQR_CONSENT_VERSION,
  isEmail,
  pqrErrorMessage,
  validatePqr,
  type FiledPqr,
  type PqrErrors,
  type PqrInput,
  type PublicPqr,
} from '../../lib/pqr';

export type FilePqrResult =
  | { readonly ok: true; readonly filed: FiledPqr }
  | { readonly ok: false; readonly error?: string; readonly fields?: PqrErrors };

/** Radica la solicitud. Se arma campo por campo: lo que no es del formulario no viaja. */
export async function filePqrAction(input: PqrInput): Promise<FilePqrResult> {
  const fields = validatePqr(input);
  if (Object.keys(fields).length > 0) return { ok: false, fields };
  const res = await api<FiledPqr>('/pqr', {
    method: 'POST',
    body: JSON.stringify({
      kind: input.kind,
      description: input.description,
      agencyName: input.agencyName,
      bookingRef: input.bookingRef,
      name: input.name,
      email: input.email,
      phone: input.phone,
      consentVersion: PQR_CONSENT_VERSION,
    }),
  });
  return res.ok ? { ok: true, filed: res.data } : { ok: false, error: pqrErrorMessage(res.error) };
}

export type PqrStatusResult =
  | { readonly ok: true; readonly pqr: PublicPqr }
  | { readonly ok: false; readonly error: string };

export async function pqrStatusAction(radicado: string, email: string): Promise<PqrStatusResult> {
  if (radicado.trim() === '' || !isEmail(email)) {
    return { ok: false, error: 'Escribe el radicado y el correo con que hiciste la solicitud.' };
  }
  const res = await api<PublicPqr>('/pqr/status', {
    method: 'POST',
    body: JSON.stringify({ radicado, email }),
  });
  return res.ok ? { ok: true, pqr: res.data } : { ok: false, error: pqrErrorMessage(res.error) };
}

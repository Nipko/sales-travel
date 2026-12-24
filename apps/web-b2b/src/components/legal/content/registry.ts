import type { LegalSlug } from '../../../lib/legal/index-entries';
import { CANCELACIONES } from './cancelaciones-y-reembolsos';
import { COOKIES } from './cookies';
import { PQR } from './pqr';
import { PRIVACIDAD } from './privacidad';
import { RESPONSABILIDAD } from './responsabilidad';
import { TARIFAS } from './tarifas-y-pagos';
import { TERMINOS } from './terminos';
import { TURISMO } from './turismo-responsable';
import type { LegalContent } from './types';

export const LEGAL_CONTENT: Record<LegalSlug, LegalContent> = {
  terminos: TERMINOS,
  privacidad: PRIVACIDAD,
  cookies: COOKIES,
  'tarifas-y-pagos': TARIFAS,
  'cancelaciones-y-reembolsos': CANCELACIONES,
  responsabilidad: RESPONSABILIDAD,
  pqr: PQR,
  'turismo-responsable': TURISMO,
};

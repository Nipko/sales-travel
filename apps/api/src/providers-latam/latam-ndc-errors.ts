/**
 * Traduce un error LANZADO por el proveedor LATAM NDC (red/timeout, auth/token, config faltante,
 * respuesta no parseable) a un mensaje claro en español. NOTA: los errores de NEGOCIO de LATAM
 * (códigos 933/911, etc.) viajan como result.error en el JSON de respuesta y los humaniza el
 * frontend (humanizeOrderError); este helper cubre los que se lanzan como LatamApiError → 502.
 */
import { LATAM_BUSINESS_ERROR_STATUS } from '@sales-travel/latam-ndc';

/**
 * Texto de un error INTERNO del proveedor, no de negocio: excepciones del motor de LATAM (que corre
 * sobre Sabre), ajustes de precio del DPE, trazas. Al vendedor no le sirve ni le corresponde leerlo
 * («SABRE_UNEXPECTED_EXCEPTION: SABRE Error: Multiple issues detected: [DPE PRICE ADJ …», CAMP-05):
 * no puede hacer nada con él salvo reintentar. Los rechazos de negocio («Birthdate is required»,
 * códigos 911/933) no coinciden y se siguen mostrando.
 */
const INTERNAL_DETAIL =
  /exception|unexpected|internal (server )?error|system error|\bsabre\b|\bdpe\b|stack ?trace|null ?pointer/i;

export function isLatamInternalError(detail: string): boolean {
  return INTERNAL_DETAIL.test(detail);
}

/** Lo que ve el vendedor ante un error interno de LATAM, según la operación. */
function internalMessage(path: string | undefined): string {
  return path?.includes('airshopping')
    ? 'LATAM no pudo cotizar esta búsqueda (error interno del proveedor). Intenta de nuevo en unos minutos.'
    : 'LATAM tuvo un error interno y no pudo completar la operación. Intenta de nuevo en unos minutos.';
}

function extractMessage(body: string): string {
  const raw = body.trim();
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed['message'] === 'string') return parsed['message'];
    if (typeof parsed['error'] === 'string') return parsed['error'];
    if (typeof parsed['error_description'] === 'string') return parsed['error_description'];
  } catch {
    // body no es JSON (XML/texto): se usa tal cual.
  }
  return raw;
}

/**
 * `path` es el endpoint de LATAM que falló (`LatamApiError.path`): sólo elige el texto de un error
 * interno («cotizar esta búsqueda» en la búsqueda). El detalle técnico nunca sale de acá: queda en
 * los logs del ACL y del factory.
 */
export function humanizeLatamError(status: number, body: string, path?: string): string {
  const detail = extractMessage(body);
  const m = detail.toLowerCase();

  if (status === 0) {
    return 'No pudimos conectar con LATAM. Prueba de nuevo en unos segundos.';
  }
  if (status >= 500) {
    return 'LATAM tuvo un problema interno. Prueba de nuevo en unos minutos.';
  }

  // Falta Travel Agent ID (mismo caso que el front maneja para operaciones de orden).
  if (m.includes('missing agent') || m.includes('403111009') || m.includes('travel agent')) {
    return 'Falta el "Travel Agent ID" en tus credenciales de LATAM. Cárgalo en Mi Red → Credenciales → LATAM NDC y reintenta.';
  }

  // Error de negocio (`LatamBusinessError`): LATAM respondió y dijo que no. Va ANTES de la rama de
  // credenciales porque sus textos («Birthdate is required») contienen "required" y se leían
  // como «credenciales inválidas».
  if (status === LATAM_BUSINESS_ERROR_STATUS) {
    if (isLatamInternalError(detail)) return internalMessage(path);
    return detail && detail.length <= 220
      ? `LATAM rechazó la operación: ${detail}`
      : 'LATAM rechazó la operación. Revisa los datos e inténtalo nuevamente.';
  }

  // Credenciales / token (incluye config faltante apiKey/apiSecret/agencyName y oauth 401/403).
  if (
    status === 401 ||
    status === 403 ||
    m.includes('unauthorized') ||
    m.includes('apikey') ||
    m.includes('apisecret') ||
    m.includes('api key') ||
    m.includes('invalid_client') ||
    m.includes('required') ||
    m.includes('token')
  ) {
    return 'Las credenciales de LATAM (API key/secret/agencia) son inválidas o faltan. Verifícalas en Mi Red → Credenciales → LATAM NDC.';
  }

  if (isLatamInternalError(detail)) return internalMessage(path);
  if (detail && detail.length <= 160) {
    return `LATAM rechazó la operación: ${detail}`;
  }
  return 'No pudimos procesar la solicitud con LATAM. Revisa los datos e inténtalo nuevamente.';
}

import type { BookResult, BookStatus, BookedProduct } from './types';

interface RawBookProduct {
  type?: string;
  platform_id?: number | string;
  /** Así lo escribe el esquema del Book. */
  plataform_id?: number | string;
  pnr?: string | number;
}

interface RawBookResponse {
  reservationId?: string;
  reservation_id?: string;
  status?: string;
  sub_status?: string;
  message?: string | string[];
  products?: RawBookProduct[];
}

/** Sólo un `ERROR` explícito es "no reservé"; lo que falta o no conocemos queda por verificar. */
function mapStatus(s: string | undefined): BookStatus {
  return s === 'SUCCESS' || s === 'PROCESSING' || s === 'ERROR' ? s : 'UNKNOWN';
}

function mapMessage(m: string | string[] | undefined): string | undefined {
  if (Array.isArray(m)) return m.length > 0 ? String(m[0]) : undefined;
  return typeof m === 'string' ? m : undefined;
}

function mapProduct(p: RawBookProduct): BookedProduct {
  const product: BookedProduct = { type: p.type ?? '' };
  const platformId = p.platform_id ?? p.plataform_id;
  if (platformId != null && platformId !== '') product.platformId = String(platformId);
  if (p.pnr != null && p.pnr !== '') product.pnr = String(p.pnr);
  return product;
}

/**
 * Mapea la respuesta de /book y de /book/{id} (getreservation). Ambas comparten forma
 * (reservationId|reservation_id + status + products). El status ERROR/PROCESSING llega con HTTP 200,
 * por eso el consumidor debe inspeccionar `status`, no asumir éxito por el 2xx.
 */
export function mapBookResult(raw: RawBookResponse): BookResult {
  const result: BookResult = {
    reservationId: raw.reservationId ?? raw.reservation_id ?? '',
    status: mapStatus(raw.status),
    products: (raw.products ?? []).map(mapProduct),
  };
  if (raw.sub_status) result.subStatus = raw.sub_status;
  const message = mapMessage(raw.message);
  if (message) result.message = message;
  return result;
}

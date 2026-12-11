/*
 * Estados y fechas de una reserva de auto tal como los manda la arrendadora, dichos en español.
 * Lo comparten el panel de la reserva y el reporte diario.
 */

/** Detecta una reserva en estado ON HOLD a partir de su `status` textual del proveedor. */
export function isOnHold(status: string): boolean {
  const s = status.toLowerCase();
  return s === 'on_hold' || s.includes('hold');
}

export function isCancelled(status: string): boolean {
  return /cancel/i.test(status);
}

/** El estado del proveedor ("Active", "On Hold", "cancelled"…) dicho en español. */
export function statusLabel(status: string): string {
  if (isCancelled(status)) return 'Cancelada';
  if (isOnHold(status)) return 'En espera';
  if (/request/i.test(status)) return 'A confirmar';
  if (/activ|confirm/i.test(status)) return 'Confirmada';
  return status || 'Sin estado';
}

const PROVIDER_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/;

/**
 * «dd/mm/aaaa hh:mm» de una fecha de la arrendadora. Se lee tal cual, sin pasarla por la zona del
 * navegador: es la hora de la oficina de recogida, no la de quien mira. Lo que no se reconoce sale
 * como vino.
 */
export function carDateTimeLabel(raw: string): string {
  const m = PROVIDER_DATE_RE.exec(raw.trim());
  if (!m) return raw;
  const [, y, mo, d, hh, mm] = m;
  const date = `${d}/${mo}/${y}`;
  return hh && mm ? `${date} ${hh}:${mm}` : date;
}

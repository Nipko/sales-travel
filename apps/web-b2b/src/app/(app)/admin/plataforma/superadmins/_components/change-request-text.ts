import type {
  ChangeRequest,
  PlatformAdmin,
  PlatformViewer,
} from '../../../../../../lib/platform-admins';

/**
 * Lo que separa, en el resumen que arma el API (`REQUESTER_REASON_SEPARATOR` en
 * supervision.service.ts), el texto del sistema del motivo que escribió quien pide. Tiene que ser el
 * mismo texto que el del API.
 */
export const REQUESTER_REASON_SEPARATOR = ' · Motivo del solicitante: ';

export interface ChangeRequestText {
  /** Lo que arma el sistema: qué cambia y a quién. */
  readonly system: string;
  /** Lo que escribió quien pide, tal cual. `null` si no escribió nada. */
  readonly reason: string | null;
}

/**
 * Parte el resumen en lo del sistema y lo de quien pide. Se corta en la PRIMERA aparición: el texto
 * del sistema nunca la lleva, y lo que venga después es del solicitante aunque la repita.
 */
export function splitChangeRequestSummary(summary: string): ChangeRequestText {
  const at = summary.indexOf(REQUESTER_REASON_SEPARATOR);
  if (at === -1) return { system: summary, reason: null };
  const reason = summary.slice(at + REQUESTER_REASON_SEPARATOR.length).trim();
  return { system: summary.slice(0, at), reason: reason === '' ? null : reason };
}

const EMAIL = /[^\s()«»,]+@[^\s()«»,]+\.[^\s()«»,]+/g;

/**
 * El aviso para quien va a decidir, si la solicitud toca a un superadmin o a quien mira. Sólo se lee
 * el texto del sistema: el motivo lo escribe quien pide y podría nombrar a cualquiera.
 */
export function changeRequestWarning(
  request: Pick<ChangeRequest, 'summary'>,
  viewer: PlatformViewer,
  admins: readonly PlatformAdmin[],
): string | null {
  const { system } = splitChangeRequestSummary(request.summary);
  const emails = (system.match(EMAIL) ?? []).map((e) => e.toLowerCase());
  const own = admins.find((a) => a.userId === viewer.userId)?.email.toLowerCase();
  if (own !== undefined && emails.includes(own)) {
    return 'Esta solicitud te afecta a ti: aprobarla cambia tu propio acceso.';
  }
  const superadmin =
    emails.find((e) => admins.some((a) => a.email.toLowerCase() === e)) ??
    (system.includes('SUPERADMIN') ? (emails[0] ?? '') : undefined);
  if (superadmin !== undefined) {
    return superadmin === ''
      ? 'Esta solicitud afecta a un superadmin.'
      : `Esta solicitud afecta a un superadmin (${superadmin}).`;
  }
  return null;
}

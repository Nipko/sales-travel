/**
 * Las salidas de estado de una cotización de paquete. Es la misma tabla que aplica el API: la
 * pantalla sólo ofrece lo que el API va a aceptar, así el vendedor no ve un 409.
 */

export type PackageStatus = 'draft' | 'sent' | 'accepted' | 'expired';

export const PACKAGE_TRANSITIONS: Readonly<Record<PackageStatus, readonly PackageStatus[]>> = {
  draft: ['sent', 'accepted'],
  sent: ['accepted', 'draft', 'expired'],
  accepted: [],
  expired: ['draft'],
};

/** Días de vigencia que se le dan a una cotización vencida al volverla a borrador (como al crearla). */
export const REOPEN_TTL_DAYS = 7;

function isPackageStatus(s: string): s is PackageStatus {
  return s in PACKAGE_TRANSITIONS;
}

/**
 * Se decide sobre el estado MOSTRADO: una cotización vencida por fecha sigue guardada como borrador
 * o enviada, pero aceptarla o enviarla sería prometer precios que ya no valen.
 */
export function allowedTransitions(shownStatus: string): readonly PackageStatus[] {
  return isPackageStatus(shownStatus) ? PACKAGE_TRANSITIONS[shownStatus] : [];
}

export function canTransition(shownStatus: string, to: PackageStatus): boolean {
  return allowedTransitions(shownStatus).includes(to);
}

/** Los servicios sólo se cambian en borrador (el API responde 409 en cualquier otro estado). */
export function canEditItems(shownStatus: string): boolean {
  return shownStatus === 'draft';
}

/**
 * El cambio que vuelve a borrador. Si venció por fecha, también se renueva la vigencia: sin eso,
 * seguiría mostrándose vencida aunque la base diga borrador.
 */
export function reopenPatch(
  shownStatus: string,
  now: number,
): { status: 'draft'; expiresAt?: string } {
  return shownStatus === 'expired'
    ? { status: 'draft', expiresAt: new Date(now + REOPEN_TTL_DAYS * 86_400_000).toISOString() }
    : { status: 'draft' };
}

/**
 * Quién responde por la plataforma. Es el OPERADOR (Planetour), no la agencia: va en las pantallas
 * públicas, donde todavía no se sabe de qué agencia es quien mira, y en los textos legales, que son
 * entre Planetour y las agencias. Lo que ve el cliente final de una agencia (cotización, voucher)
 * lleva los datos de la agencia y sale de `resolve_tenant_branding`, nunca de acá.
 *
 * Sólo datos confirmados por el founder (borrador del 18 de diciembre de 2026). Lo que falta —dígito de
 * verificación del NIT, certificado del RNT, área responsable de datos— está en
 * `docs/platform/22-seccion-legal.md` y no se muestra.
 */
export interface LegalEntity {
  name: string;
  brand: string;
  taxIdLabel: string;
  taxId: string;
  tourismRegistryLabel: string;
  tourismRegistry: string;
  address: string;
  city: string;
  email: string;
  phone: string;
  /** Su formulario de PQR. Sin él, el pie no enlaza el de otra empresa. */
  pqrPath?: '/pqr';
}

export const PLATFORM_OPERATOR: LegalEntity = {
  name: 'Planetour S.A.S.',
  brand: 'Planetour',
  taxIdLabel: 'NIT',
  taxId: '900.616.343',
  tourismRegistryLabel: 'RNT',
  tourismRegistry: '30633',
  address: 'Calle 7 #10-36',
  city: 'Leticia, Amazonas, Colombia',
  email: 'info@planetour.com.co',
  phone: '+57 317 855 6909',
  pqrPath: '/pqr',
};

/** `tel:` sin espacios: algunos marcadores cortan el número en el primero. */
export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^+\d]/g, '')}`;
}

export const AUTHORITIES = {
  sic: { name: 'Superintendencia de Industria y Comercio', url: 'https://www.sic.gov.co' },
  transport: { name: 'Superintendencia de Transporte', url: 'https://www.supertransporte.gov.co' },
} as const;

/** Advertencia que las agencias de viajes incluyen en su publicidad (Ley 679 de 2001, art. 17). */
export const CHILD_PROTECTION_NOTICE =
  'En Colombia, la explotación y el abuso sexual de niños, niñas y adolescentes son sancionados penal y administrativamente conforme a la ley.';

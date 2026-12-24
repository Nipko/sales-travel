/** El índice de la sección legal, sin los textos: lo usan los pies y el menú del panel. */
export const LEGAL_SLUGS = [
  'terminos',
  'privacidad',
  'cookies',
  'tarifas-y-pagos',
  'cancelaciones-y-reembolsos',
  'responsabilidad',
  'pqr',
  'turismo-responsable',
] as const;

export type LegalSlug = (typeof LEGAL_SLUGS)[number];

export interface LegalEntry {
  slug: LegalSlug;
  title: string;
  /** El nombre corto de los enlaces del pie. */
  shortTitle: string;
  summary: string;
  version: string;
}

export const LEGAL_ENTRIES: Record<LegalSlug, LegalEntry> = {
  terminos: {
    slug: 'terminos',
    title: 'Términos y condiciones para agencias',
    shortTitle: 'Términos y condiciones',
    summary: 'Quién puede usar la plataforma, cómo se reserva y qué le corresponde a cada parte.',
    version: '1.0',
  },
  privacidad: {
    slug: 'privacidad',
    title: 'Política de tratamiento de datos personales',
    shortTitle: 'Tratamiento de datos',
    summary: 'Qué datos tratamos, para qué, con quién se comparten y cómo ejercer tus derechos.',
    version: '1.0',
  },
  cookies: {
    slug: 'cookies',
    title: 'Política de cookies',
    shortTitle: 'Cookies',
    summary: 'Las cookies que usa la plataforma, para qué sirve cada una y cuánto dura.',
    version: '1.0',
  },
  'tarifas-y-pagos': {
    slug: 'tarifas-y-pagos',
    title: 'Tarifas, cargos y pagos',
    shortTitle: 'Tarifas y pagos',
    summary: 'Cómo se forma el precio, qué puede cobrarse aparte y cómo funciona la cartera.',
    version: '1.0',
  },
  'cancelaciones-y-reembolsos': {
    slug: 'cancelaciones-y-reembolsos',
    title: 'Cambios, cancelaciones y reembolsos',
    shortTitle: 'Cancelaciones y reembolsos',
    summary:
      'Qué pasa al cambiar o cancelar, y cuándo aplican el retracto y la reversión del pago.',
    version: '1.0',
  },
  responsabilidad: {
    slug: 'responsabilidad',
    title: 'Responsabilidad en los servicios turísticos',
    shortTitle: 'Responsabilidad',
    summary: 'De qué responde Planetour, de qué responde la agencia y de qué el prestador.',
    version: '1.0',
  },
  pqr: {
    slug: 'pqr',
    title: 'Peticiones, quejas y reclamos',
    shortTitle: 'PQR',
    summary: 'Dónde escribir, qué incluir, en cuánto tiempo se responde y a qué autoridad acudir.',
    version: '1.0',
  },
  'turismo-responsable': {
    slug: 'turismo-responsable',
    title: 'Turismo responsable y protección de la niñez',
    shortTitle: 'Turismo responsable',
    summary: 'Nuestro rechazo a la explotación sexual de menores y dónde denunciarla.',
    version: '1.0',
  },
};

export function isLegalSlug(value: string): value is LegalSlug {
  return (LEGAL_SLUGS as readonly string[]).includes(value);
}

export const legalPath = (slug: LegalSlug) => `/legal/${slug}` as const;

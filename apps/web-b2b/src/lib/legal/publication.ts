/**
 * Desde cuándo rigen los textos legales (AAAA-MM-DD). `null` mientras no los apruebe un abogado: en
 * producción la sección no existe (404) y ningún pie la enlaza, así que un merge no pone a regir un
 * texto sin revisar. Para publicarla se escribe la fecha que decida el founder.
 */
export const LEGAL_EFFECTIVE_DATE: string | null = null;

export interface LegalPublication {
  /** ¿Se muestran las páginas y sus enlaces? */
  visible: boolean;
  /** La fecha que se imprime, o `null` si se está viendo una versión en revisión. */
  effectiveDate: string | null;
}

export function resolvePublication(
  effectiveDate: string | null,
  env: { nodeEnv: string | undefined; preview: string | undefined },
): LegalPublication {
  if (effectiveDate !== null) return { visible: true, effectiveDate };
  return { visible: env.nodeEnv !== 'production' || env.preview === '1', effectiveDate: null };
}

/**
 * `NEXT_PUBLIC_` a propósito: Next la fija al compilar, igual en el servidor, en el navegador (el menú
 * es un componente de cliente) y en las páginas estáticas.
 */
export const LEGAL_PUBLICATION: LegalPublication = resolvePublication(LEGAL_EFFECTIVE_DATE, {
  nodeEnv: process.env.NODE_ENV,
  preview: process.env.NEXT_PUBLIC_LEGAL_PREVIEW,
});

/** "24 de diciembre de 2026". En UTC: la fecha no lleva hora y en Bogotá daría el día anterior. */
export function formatLegalDate(isoDate: string): string {
  return new Intl.DateTimeFormat('es-CO', { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(`${isoDate}T00:00:00Z`),
  );
}

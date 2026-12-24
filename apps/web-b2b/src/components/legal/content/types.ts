import type { ReactNode } from 'react';

export interface LegalSection {
  /** Ancla de la sección: se enlaza desde fuera, no cambiarla sin motivo. */
  id: string;
  title: string;
  body: ReactNode;
}

export interface LegalSource {
  /** La norma y los artículos que se usaron. */
  label: string;
  /** El texto en una fuente oficial. */
  url: string;
}

export interface LegalContent {
  intro: ReactNode;
  sections: readonly LegalSection[];
  sources: readonly LegalSource[];
}

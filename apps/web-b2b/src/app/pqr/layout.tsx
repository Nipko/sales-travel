import { PublicPage } from '../../components/layout/public-page';

/**
 * Fuera de `/legal` a propósito: radicar una PQR no depende de que los textos legales estén
 * publicados (lib/legal/publication.ts).
 */
export default function PqrLayout({ children }: { children: React.ReactNode }) {
  return <PublicPage home="/pqr">{children}</PublicPage>;
}

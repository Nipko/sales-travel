import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PublicPage } from '../../components/layout/public-page';
import { LEGAL_PUBLICATION } from '../../lib/legal/publication';

export const metadata: Metadata = {
  // Una versión en revisión no debe quedar en un buscador.
  robots: LEGAL_PUBLICATION.effectiveDate === null ? { index: false, follow: false } : undefined,
};

export default function LegalLayout({ children }: { children: React.ReactNode }) {
  if (!LEGAL_PUBLICATION.visible) notFound();
  return <PublicPage home="/legal">{children}</PublicPage>;
}

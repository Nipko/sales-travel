import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { LEGAL_CONTENT } from '../../../components/legal/content/registry';
import { LegalDocument } from '../../../components/legal/legal-document';
import { PLATFORM_OPERATOR } from '../../../lib/legal/company';
import { isLegalSlug, LEGAL_ENTRIES, LEGAL_SLUGS } from '../../../lib/legal/index-entries';
import { LEGAL_PUBLICATION } from '../../../lib/legal/publication';

interface Props {
  params: Promise<{ slug: string }>;
}

export function generateStaticParams() {
  return LEGAL_SLUGS.map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  if (!LEGAL_PUBLICATION.visible || !isLegalSlug(slug)) return {};
  const entry = LEGAL_ENTRIES[slug];
  return { title: `${entry.title} · ${PLATFORM_OPERATOR.brand}`, description: entry.summary };
}

export default async function LegalPage({ params }: Props) {
  const { slug } = await params;
  // Acá y no sólo en el layout: Next los arma en paralelo y el texto viajaba dentro del 404.
  if (!LEGAL_PUBLICATION.visible || !isLegalSlug(slug)) notFound();
  return (
    <LegalDocument
      entry={LEGAL_ENTRIES[slug]}
      content={LEGAL_CONTENT[slug]}
      publication={LEGAL_PUBLICATION}
    />
  );
}

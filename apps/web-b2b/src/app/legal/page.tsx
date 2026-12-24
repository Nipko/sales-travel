import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ChevronRight } from 'lucide-react';
import { LEGAL_ENTRIES, LEGAL_SLUGS, legalPath } from '../../lib/legal/index-entries';
import { PLATFORM_OPERATOR } from '../../lib/legal/company';
import { LEGAL_PUBLICATION } from '../../lib/legal/publication';

export const metadata: Metadata = {
  title: `Información legal · ${PLATFORM_OPERATOR.brand}`,
  description: 'Términos, tratamiento de datos, cookies, pagos, cancelaciones y PQR.',
};

export default function LegalIndexPage() {
  if (!LEGAL_PUBLICATION.visible) notFound();
  return (
    <div className="mx-auto w-full max-w-3xl">
      <h1 className="text-2xl font-bold tracking-tight text-[var(--color-fg)] sm:text-3xl">
        Información legal
      </h1>
      <p className="mt-3 text-base leading-relaxed text-[var(--color-fg-muted)]">
        Las reglas de la plataforma de {PLATFORM_OPERATOR.name} para agencias de viajes. Si
        compraste un viaje, las condiciones de tu compra te las da la agencia que te vendió.
      </p>
      <ul className="mt-8 divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">
        {LEGAL_SLUGS.map((slug) => {
          const entry = LEGAL_ENTRIES[slug];
          return (
            <li key={slug}>
              <Link
                href={legalPath(slug)}
                className="group flex items-center gap-4 py-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
              >
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="block font-semibold text-[var(--color-fg)] underline-offset-4 group-hover:underline">
                    {entry.title}
                  </span>
                  <span className="block text-sm text-[var(--color-fg-muted)]">
                    {entry.summary}
                  </span>
                </span>
                <ChevronRight
                  className="size-4 shrink-0 text-[var(--color-fg-subtle)] print:hidden"
                  aria-hidden="true"
                />
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

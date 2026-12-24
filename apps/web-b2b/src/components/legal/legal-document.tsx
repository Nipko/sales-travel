import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import type { LegalEntry } from '../../lib/legal/index-entries';
import type { LegalPublication } from '../../lib/legal/publication';
import type { LegalContent } from './content/types';
import { LegalStatus } from './legal-status';
import { PrintButton } from './print-button';
import { External } from './prose';

/** Una política completa: encabezado, índice de secciones, texto y normas en que se apoya. */
export function LegalDocument({
  entry,
  content,
  publication,
}: {
  entry: LegalEntry;
  content: LegalContent;
  publication: LegalPublication;
}) {
  return (
    <article className="mx-auto w-full max-w-3xl">
      <Link
        href="/legal"
        className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-[var(--color-fg-muted)] hover:text-[var(--color-fg)] print:hidden"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        Información legal
      </Link>

      <header className="mt-2 space-y-3 border-b border-[var(--color-border)] pb-6">
        <h1 className="text-balance text-2xl font-bold tracking-tight text-[var(--color-fg)] sm:text-3xl">
          {entry.title}
        </h1>
        <LegalStatus version={entry.version} publication={publication} />
        <PrintButton />
      </header>

      <div className="mt-6 text-base leading-relaxed text-[var(--color-fg)]">{content.intro}</div>

      <nav aria-labelledby="contenido" className="mt-6 print:hidden">
        <h2 id="contenido" className="text-sm font-semibold text-[var(--color-fg)]">
          En esta página
        </h2>
        <ul className="mt-2 gap-x-8 sm:columns-2">
          {content.sections.map((section) => (
            <li key={section.id} className="break-inside-avoid">
              <a
                href={`#${section.id}`}
                className="inline-block py-2 text-sm text-[var(--color-fg-muted)] underline-offset-4 hover:text-[var(--color-fg)] hover:underline sm:py-1"
              >
                {section.title}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      {content.sections.map((section) => (
        <section key={section.id} aria-labelledby={section.id} className="mt-10">
          <h2
            id={section.id}
            className="scroll-mt-6 break-after-avoid text-lg font-semibold tracking-tight text-[var(--color-fg)]"
          >
            {section.title}
          </h2>
          <div className="mt-3 space-y-4 text-base leading-relaxed text-[var(--color-fg-muted)] [&_a]:font-medium [&_a]:text-[var(--color-primary)] [&_a]:underline [&_a]:underline-offset-4 [&_a]:[overflow-wrap:anywhere]">
            {section.body}
          </div>
        </section>
      ))}

      {content.sources.length > 0 ? (
        <section
          aria-labelledby="normas"
          className="mt-12 border-t border-[var(--color-border)] pt-6"
        >
          <h2 id="normas" className="text-sm font-semibold text-[var(--color-fg)]">
            Normas consultadas
          </h2>
          <ul className="mt-3 space-y-2 text-sm text-[var(--color-fg-muted)]">
            {content.sources.map((item) => (
              <li key={item.label}>
                <External href={item.url}>{item.label}</External>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </article>
  );
}

import Link from 'next/link';
import {
  AUTHORITIES,
  CHILD_PROTECTION_NOTICE,
  telHref,
  type LegalEntity,
} from '../../lib/legal/company';
import { LEGAL_ENTRIES, LEGAL_SLUGS, legalPath } from '../../lib/legal/index-entries';
import { LEGAL_PUBLICATION, type LegalPublication } from '../../lib/legal/publication';
import { cn } from '../../lib/cn';

const LINK =
  'inline-block py-2 text-[var(--color-fg-muted)] underline-offset-4 hover:text-[var(--color-fg)] hover:underline sm:py-1 print:py-0';

/**
 * El pie de las pantallas públicas: quién responde, contacto, documentos legales, autoridad y
 * advertencia. En el panel no va éste sino el del menú (`sidebar.tsx`).
 *
 * La empresa se pasa siempre desde afuera: la plataforma es white-label y el día que una pantalla
 * pública se sirva con la marca de una agencia, el pie es el de ella y no el de Planetour.
 */
export function SiteFooter({
  company,
  publication = LEGAL_PUBLICATION,
  className,
}: {
  company: LegalEntity;
  publication?: LegalPublication;
  className?: string;
}) {
  return (
    <footer
      className={cn(
        'border-t border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-8 text-sm text-[var(--color-fg-muted)] sm:px-8 print:px-0 print:py-4',
        className,
      )}
    >
      <div className="mx-auto w-full max-w-5xl space-y-6">
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-[1.2fr_2fr_1fr] print:block print:space-y-2">
          <address className="space-y-1 not-italic">
            <p className="font-semibold text-[var(--color-fg)]">{company.name}</p>
            <p>
              {company.taxIdLabel} {company.taxId} · {company.tourismRegistryLabel}{' '}
              {company.tourismRegistry}
            </p>
            <p>
              {company.address}, {company.city}
            </p>
            <p>
              <a href={`mailto:${company.email}`} className={LINK}>
                {company.email}
              </a>
            </p>
            <p>
              <a href={telHref(company.phone)} className={LINK}>
                {company.phone}
              </a>
            </p>
            {company.pqrPath ? (
              <p className="print:hidden">
                <Link href={company.pqrPath} className={LINK}>
                  Radicar una petición, queja o reclamo
                </Link>
              </p>
            ) : null}
          </address>

          {publication.visible ? (
            <nav aria-label="Información legal" className="print:hidden">
              <p className="font-semibold text-[var(--color-fg)]">Información legal</p>
              <ul className="mt-1 grid gap-x-6 min-[420px]:grid-cols-2">
                {LEGAL_SLUGS.map((slug) => (
                  <li key={slug}>
                    <Link href={legalPath(slug)} className={LINK}>
                      {LEGAL_ENTRIES[slug].shortTitle}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ) : null}

          <div className="print:hidden">
            <p className="font-semibold text-[var(--color-fg)]">Autoridades</p>
            <ul className="mt-1">
              {Object.values(AUTHORITIES).map((authority) => (
                <li key={authority.url}>
                  <a href={authority.url} rel="noopener noreferrer" className={LINK}>
                    {authority.name}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="space-y-2 border-t border-[var(--color-border)] pt-4 text-xs leading-relaxed">
          <p>{CHILD_PROTECTION_NOTICE} Leyes 679 de 2001 y 1336 de 2009.</p>
          <p>
            © {new Date().getFullYear()} {company.name} Todos los derechos reservados.
          </p>
        </div>
      </div>
    </footer>
  );
}

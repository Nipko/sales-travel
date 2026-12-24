import Link from 'next/link';
import type { ReactNode } from 'react';
import { LEGAL_ENTRIES, legalPath, type LegalSlug } from '../../lib/legal/index-entries';

/** Las piezas de texto de la sección legal. Un solo estilo para las ocho políticas. */

const LINK =
  'font-medium text-[var(--color-primary)] underline underline-offset-4 hover:text-[var(--color-primary-hover)] [overflow-wrap:anywhere]';

export function P({ children }: { children: ReactNode }) {
  return <p>{children}</p>;
}

export function List({ items }: { items: readonly ReactNode[] }) {
  return (
    <ul className="list-disc space-y-2 pl-5 marker:text-[var(--color-fg-subtle)]">
      {items.map((item, i) => (
        <li key={i} className="pl-1">
          {item}
        </li>
      ))}
    </ul>
  );
}

export function Steps({ items }: { items: readonly ReactNode[] }) {
  return (
    <ol className="list-decimal space-y-2 pl-5 marker:text-[var(--color-fg-muted)]">
      {items.map((item, i) => (
        <li key={i} className="pl-1">
          {item}
        </li>
      ))}
    </ol>
  );
}

/**
 * Tabla que en el teléfono se lee como fichas: cada celda repite su encabezado y no hay que
 * desplazarse de lado. Al imprimir vuelve a ser tabla.
 */
export function Table({
  caption,
  head,
  rows,
}: {
  caption: string;
  head: readonly string[];
  rows: readonly (readonly ReactNode[])[];
}) {
  return (
    <table role="table" className="block w-full text-left text-sm sm:table print:table">
      <caption className="sr-only">{caption}</caption>
      <thead
        role="rowgroup"
        className="sr-only sm:not-sr-only sm:table-header-group print:not-sr-only print:table-header-group"
      >
        <tr role="row" className="border-b border-[var(--color-border-strong)]">
          {head.map((label) => (
            <th
              key={label}
              role="columnheader"
              scope="col"
              className="py-2 pr-4 font-semibold text-[var(--color-fg)]"
            >
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="block sm:table-row-group print:table-row-group">
        {rows.map((row, r) => (
          <tr
            key={r}
            role="row"
            className="block border-b border-[var(--color-border)] py-3 sm:table-row sm:py-0 print:table-row"
          >
            {row.map((cell, c) => (
              <td
                key={c}
                role="cell"
                className="block py-1 align-top sm:table-cell sm:py-3 sm:pr-4 print:table-cell print:py-2 print:pr-4"
              >
                <span
                  aria-hidden="true"
                  className="block text-xs font-medium text-[var(--color-fg-muted)] sm:hidden print:hidden"
                >
                  {head[c]}
                </span>
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function LegalLink({ to, children }: { to: LegalSlug; children?: ReactNode }) {
  return (
    <Link href={legalPath(to)} className={LINK}>
      {children ?? LEGAL_ENTRIES[to].title}
    </Link>
  );
}

export function External({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className={LINK} rel="noopener noreferrer">
      {children}
    </a>
  );
}

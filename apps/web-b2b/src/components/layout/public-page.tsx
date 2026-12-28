import Link from 'next/link';
import type { Route } from 'next';
import type { ReactNode } from 'react';
import { Compass } from 'lucide-react';
import { cn } from '../../lib/cn';
import { PLATFORM_OPERATOR } from '../../lib/legal/company';
import { SiteFooter } from './site-footer';

/** Al imprimir desde el tema oscuro, los tokens vuelven a tinta negra sobre papel blanco. */
const PRINT_TOKENS = cn(
  'print:block print:[--color-bg:white] print:[--color-surface:white] print:[--color-fg:black]',
  'print:[--color-fg-muted:oklch(0.3_0_0)] print:[--color-primary:black]',
  'print:[--color-border:oklch(0.8_0_0)] print:[--color-border-strong:oklch(0.6_0_0)]',
);

/** Las páginas públicas del operador (textos legales, PQR): su marca arriba y su pie abajo. */
export function PublicPage({ home, children }: { home: Route; children: ReactNode }) {
  return (
    <div className={cn('flex min-h-dvh flex-col bg-[var(--color-bg)]', PRINT_TOKENS)}>
      <header className="border-b border-[var(--color-border)] bg-[var(--color-surface)] px-4 sm:px-8 print:px-0">
        <div className="mx-auto flex min-h-14 w-full max-w-5xl items-center justify-between gap-4">
          <Link
            href={home}
            className="flex min-h-11 items-center gap-2.5 font-bold tracking-tight text-[var(--color-fg)]"
          >
            <span className="flex size-8 items-center justify-center rounded-lg bg-[var(--color-primary)] print:hidden">
              <Compass className="size-4 text-[var(--color-primary-fg)]" aria-hidden="true" />
            </span>
            {PLATFORM_OPERATOR.brand}
          </Link>
          <Link
            href="/"
            className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--color-fg-muted)] hover:text-[var(--color-fg)] print:hidden"
          >
            Ir a la plataforma
          </Link>
        </div>
      </header>
      <main className="flex-1 px-4 py-8 sm:px-8 sm:py-12 print:p-0 print:pt-6">{children}</main>
      <SiteFooter company={PLATFORM_OPERATOR} className="print:mt-8" />
    </div>
  );
}

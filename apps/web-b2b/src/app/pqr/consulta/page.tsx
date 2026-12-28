import type { Metadata } from 'next';
import Link from 'next/link';
import { PLATFORM_OPERATOR as op } from '../../../lib/legal/company';
import { PqrLookup } from './_components/pqr-lookup';

export const metadata: Metadata = {
  title: `Consultar una PQR · ${op.brand}`,
  description: 'Consulta en qué va tu petición, queja o reclamo con el número de radicado.',
};

export default async function PqrLookupPage({
  searchParams,
}: {
  searchParams: Promise<{ radicado?: string | string[] }>;
}) {
  const { radicado } = await searchParams;
  return (
    <div className="mx-auto w-full max-w-2xl">
      <h1 className="text-balance text-2xl font-bold tracking-tight text-[var(--color-fg)] sm:text-3xl">
        Consulta tu solicitud
      </h1>
      <p className="mt-3 text-base leading-relaxed text-[var(--color-fg-muted)]">
        Escribe el radicado y el correo con que la hiciste.
      </p>
      <PqrLookup radicado={typeof radicado === 'string' ? radicado.slice(0, 40) : ''} />
      <p className="mt-6 text-sm print:hidden">
        <Link
          href="/pqr"
          className="inline-flex min-h-11 items-center font-medium text-[var(--color-primary)] underline underline-offset-4"
        >
          Hacer una solicitud nueva
        </Link>
      </p>
    </div>
  );
}

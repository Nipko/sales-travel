import type { Metadata } from 'next';
import Link from 'next/link';
import { PLATFORM_OPERATOR as op } from '../../lib/legal/company';
import { LEGAL_PUBLICATION } from '../../lib/legal/publication';
import { PqrForm } from './_components/pqr-form';

export const metadata: Metadata = {
  title: `Peticiones, quejas y reclamos · ${op.brand}`,
  description: `Registra una petición, queja o reclamo ante ${op.name} y recibe tu número de radicado.`,
};

export default function PqrPage() {
  return (
    <div className="mx-auto w-full max-w-2xl">
      <h1 className="text-balance text-2xl font-bold tracking-tight text-[var(--color-fg)] sm:text-3xl">
        Peticiones, quejas y reclamos
      </h1>
      <p className="mt-3 text-base leading-relaxed text-[var(--color-fg-muted)]">
        Al enviar tu solicitud recibes un número de radicado con la fecha y la hora. Si una agencia
        te vendió el viaje, escríbele primero a ella: tiene tu contrato y tu reserva.
      </p>
      <p className="mt-2 text-sm">
        <Link
          href="/pqr/consulta"
          className="inline-flex min-h-11 items-center font-medium text-[var(--color-primary)] underline underline-offset-4"
        >
          Ya tengo un radicado: consultar en qué va
        </Link>
      </p>
      <PqrForm
        company={op.name}
        contactEmail={op.email}
        privacyPolicyPublished={LEGAL_PUBLICATION.visible}
      />
    </div>
  );
}

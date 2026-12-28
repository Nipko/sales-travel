'use client';

import Link from 'next/link';
import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { PrintButton } from '../../../components/legal/print-button';
import { Button } from '../../../components/ui/button';
import { PQR_KIND, pqrDay, pqrInstant, type FiledPqr } from '../../../lib/pqr';

/** La constancia: el radicado con su fecha y hora (Ley 1480 de 2011, art. 50, lit. g). */
export function PqrReceipt({ filed, contactEmail }: { filed: FiledPqr; contactEmail: string }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [copied, setCopied] = useState(false);

  // Reemplaza al formulario: sin mover el foco, un lector de pantalla no se entera de que se envió.
  useEffect(() => headingRef.current?.focus(), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(filed.radicado);
      setCopied(true);
    } catch {
      // Sin permiso para el portapapeles: el radicado está a la vista y se puede seleccionar.
    }
  }

  return (
    <section
      aria-labelledby="pqr-recibida"
      className="mt-6 space-y-6 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-6"
    >
      <div>
        <h2
          id="pqr-recibida"
          ref={headingRef}
          tabIndex={-1}
          className="text-lg font-semibold text-[var(--color-fg)] focus:outline-none"
        >
          Recibimos tu solicitud
        </h2>
        <p className="mt-1 text-sm text-[var(--color-fg-muted)]">
          {filed.emailed
            ? 'También te enviamos esta constancia por correo.'
            : 'No pudimos enviarte la constancia por correo: guarda este radicado.'}
        </p>
      </div>

      <dl className="space-y-4 text-sm">
        <div>
          <dt className="text-[var(--color-fg-muted)]">Número de radicado</dt>
          <dd className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="font-mono text-xl font-semibold tracking-tight text-[var(--color-fg)] sm:text-2xl">
              {filed.radicado}
            </span>
            <Button
              type="button"
              variant="secondary"
              onClick={() => void copy()}
              className="h-11 sm:h-9 print:hidden"
            >
              {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              <span aria-live="polite">{copied ? 'Copiado' : 'Copiar'}</span>
            </Button>
          </dd>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <dt className="text-[var(--color-fg-muted)]">Recibida</dt>
            <dd className="mt-0.5 font-medium text-[var(--color-fg)]">
              {pqrInstant(filed.receivedAt)} (hora de Colombia)
            </dd>
          </div>
          <div>
            <dt className="text-[var(--color-fg-muted)]">Tipo</dt>
            <dd className="mt-0.5 font-medium text-[var(--color-fg)]">
              {PQR_KIND[filed.kind].label}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--color-fg-muted)]">Te respondemos a más tardar</dt>
            <dd className="mt-0.5 font-medium text-[var(--color-fg)]">{pqrDay(filed.dueOn)}</dd>
          </div>
        </div>
      </dl>

      <p className="text-sm leading-relaxed text-[var(--color-fg-muted)]">
        Si tienes documentos que la soporten, envíalos a{' '}
        <a
          href={`mailto:${contactEmail}?subject=${encodeURIComponent(`Soportes ${filed.radicado}`)}`}
          className="font-medium text-[var(--color-primary)] underline underline-offset-4"
        >
          {contactEmail}
        </a>{' '}
        con el radicado en el asunto.
      </p>

      <div className="flex flex-wrap gap-3 print:hidden">
        <PrintButton />
        <Button asChild variant="ghost" className="h-11 sm:h-9">
          <Link href={`/pqr/consulta?radicado=${encodeURIComponent(filed.radicado)}`}>
            Consultar en qué va
          </Link>
        </Button>
      </div>
    </section>
  );
}

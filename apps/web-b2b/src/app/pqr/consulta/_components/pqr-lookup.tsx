'use client';

import { useState, type FormEvent } from 'react';
import { FormError } from '../../../../components/layout/auth-shell';
import { Button } from '../../../../components/ui/button';
import { Field, TextInput } from '../../../../components/ui/field';
import {
  PQR_KIND,
  PQR_STATUS_LABEL,
  pqrDay,
  pqrInstant,
  type PublicPqr,
} from '../../../../lib/pqr';
import { pqrStatusAction } from '../../actions';

const CONTROL = 'h-11 text-base sm:h-10 sm:text-sm';

function field(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === 'string' ? value : '';
}

export function PqrLookup({ radicado }: { radicado: string }) {
  const [pqr, setPqr] = useState<PublicPqr>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    const data = new FormData(event.currentTarget);
    setLoading(true);
    setError(undefined);
    setPqr(undefined);
    try {
      const res = await pqrStatusAction(field(data, 'radicado'), field(data, 'email'));
      if (res.ok) setPqr(res.pqr);
      else setError(res.error);
    } catch {
      setError('No pudimos conectar con el servidor. Inténtalo de nuevo.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <form
        noValidate
        onSubmit={(e) => void submit(e)}
        className="mt-6 space-y-5 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-6"
      >
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Número de radicado" required>
            {(props) => (
              <TextInput
                {...props}
                name="radicado"
                defaultValue={radicado}
                placeholder="PQR-2026-…"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={40}
                className={`${CONTROL} font-mono`}
              />
            )}
          </Field>
          <Field label="Correo electrónico" required>
            {(props) => (
              <TextInput
                {...props}
                name="email"
                type="email"
                autoComplete="email"
                maxLength={254}
                className={CONTROL}
              />
            )}
          </Field>
        </div>
        {error ? <FormError message={error} /> : null}
        <Button
          type="submit"
          aria-disabled={loading || undefined}
          className="h-11 w-full px-6 aria-disabled:cursor-wait aria-disabled:opacity-60 sm:w-auto"
        >
          {loading ? 'Consultando…' : 'Consultar'}
        </Button>
      </form>
      <div aria-live="polite">{pqr ? <PqrStatusCard pqr={pqr} /> : null}</div>
    </>
  );
}

export function PqrStatusCard({ pqr }: { pqr: PublicPqr }) {
  return (
    <section
      aria-labelledby="pqr-estado"
      className="mt-6 space-y-5 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-6"
    >
      <h2 id="pqr-estado" className="text-lg font-semibold text-[var(--color-fg)]">
        {PQR_STATUS_LABEL[pqr.status]}
      </h2>
      <dl className="grid gap-4 text-sm sm:grid-cols-2">
        {[
          ['Radicado', pqr.radicado],
          ['Tipo', PQR_KIND[pqr.kind].label],
          ['Recibida', `${pqrInstant(pqr.receivedAt)} (hora de Colombia)`],
          ...(pqr.status === 'answered'
            ? []
            : [['Te respondemos a más tardar', pqrDay(pqr.dueOn)]]),
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-[var(--color-fg-muted)]">{label}</dt>
            <dd className="mt-0.5 font-medium text-[var(--color-fg)]">{value}</dd>
          </div>
        ))}
      </dl>
      {pqr.answers.map((answer) => (
        <article
          key={answer.at}
          className="border-t border-[var(--color-border)] pt-4 text-sm leading-relaxed"
        >
          <h3 className="font-semibold text-[var(--color-fg)]">
            Respuesta del {pqrInstant(answer.at)}
          </h3>
          <p className="mt-2 whitespace-pre-line text-[var(--color-fg)] [overflow-wrap:anywhere]">
            {answer.body}
          </p>
        </article>
      ))}
    </section>
  );
}

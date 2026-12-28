import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { ToneBadge, ToneNotice } from '../../../../../../components/wallets/wallet-ui';
import { api } from '../../../../../../lib/api';
import {
  PQR_KIND,
  PQR_STATUS_LABEL,
  isPqrId,
  pqrDay,
  pqrDeadline,
  pqrInstant,
  type AdminPqr,
} from '../../../../../../lib/pqr';
import { PqrReply } from './_components/pqr-reply';

export const dynamic = 'force-dynamic';

const EVENT_LABEL: Readonly<Record<string, string>> = {
  received: 'Radicada',
  in_progress: 'En trámite',
  answer: 'Respuesta',
  email_sent: 'Correo de respuesta enviado',
  email_failed: 'El correo de respuesta no salió',
};

export default async function PlatformPqrDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isPqrId(id)) notFound();
  const res = await api<AdminPqr>(`/admin/pqr/${id}`);
  if (!res.ok && res.error.status === 404) notFound();

  return (
    <div className="mx-auto max-w-3xl px-4 py-6 sm:px-5 sm:py-8">
      <Link
        href="/admin/plataforma/pqr"
        className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        PQR
      </Link>
      {res.ok ? (
        <PqrDetail pqr={res.data} now={new Date()} />
      ) : (
        <ToneNotice tone="danger" role="alert">
          No pudimos leer la solicitud: {res.error.message}
        </ToneNotice>
      )}
    </div>
  );
}

function PqrDetail({ pqr, now }: { pqr: AdminPqr; now: Date }) {
  const deadline = pqrDeadline(pqr.dueOn, now);
  const facts: readonly (readonly [string, React.ReactNode])[] = [
    [
      'Correo',
      <a key="email" href={`mailto:${pqr.personEmail}`} className="underline underline-offset-2">
        {pqr.personEmail}
      </a>,
    ],
    ...(pqr.personPhone ? [['Teléfono', pqr.personPhone] as const] : []),
    ...(pqr.agencyName ? [['Agencia', pqr.agencyName] as const] : []),
    ...(pqr.bookingRef ? [['Reserva', pqr.bookingRef] as const] : []),
    ['Recibida', pqrInstant(pqr.receivedAt)],
    ['Plazo legal', pqrDay(pqr.dueOn)],
  ];

  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-fg)] [overflow-wrap:anywhere]">
          {pqr.personName}
        </h1>
        <div className="flex flex-wrap items-center gap-2 text-sm text-[var(--color-fg-muted)]">
          <span>{PQR_KIND[pqr.kind].label}</span>
          <span className="font-mono">{pqr.radicado}</span>
          {pqr.status === 'answered' ? (
            <ToneBadge tone="success">{PQR_STATUS_LABEL.answered}</ToneBadge>
          ) : (
            <>
              <ToneBadge tone="neutral">{PQR_STATUS_LABEL[pqr.status]}</ToneBadge>
              <ToneBadge tone={deadline.tone}>{deadline.label}</ToneBadge>
            </>
          )}
        </div>
      </header>

      <section aria-label="Lo que solicita" className="space-y-5">
        <p className="whitespace-pre-line text-base leading-relaxed text-[var(--color-fg)] [overflow-wrap:anywhere]">
          {pqr.description}
        </p>
        <dl className="grid gap-4 border-y border-[var(--color-border)] py-4 text-sm sm:grid-cols-2">
          {facts.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-[var(--color-fg-muted)]">{label}</dt>
              <dd className="mt-0.5 font-medium text-[var(--color-fg)] [overflow-wrap:anywhere]">
                {value}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <PqrReply id={pqr.id} status={pqr.status} />

      <section aria-labelledby="historia">
        <h2 id="historia" className="text-base font-semibold text-[var(--color-fg)]">
          Historia
        </h2>
        <ol className="mt-3 space-y-4 text-sm">
          {pqr.events.map((event, i) => (
            <li key={i}>
              <p className="font-medium text-[var(--color-fg)]">
                {EVENT_LABEL[event.kind] ?? event.kind}
              </p>
              <p className="text-xs text-[var(--color-fg-muted)]">
                {pqrInstant(event.at)}
                {event.actorName ? ` · ${event.actorName}` : ''}
              </p>
              {event.body ? (
                <p className="mt-1.5 whitespace-pre-line leading-relaxed text-[var(--color-fg)] [overflow-wrap:anywhere]">
                  {event.body}
                </p>
              ) : null}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

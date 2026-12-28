import Link from 'next/link';
import { Inbox, Search } from 'lucide-react';
import { Button } from '../../../../../components/ui/button';
import { TextInput } from '../../../../../components/ui/field';
import { EmptyState, ToneBadge, ToneNotice } from '../../../../../components/wallets/wallet-ui';
import { api } from '../../../../../lib/api';
import { cn } from '../../../../../lib/cn';
import {
  PQR_KIND,
  PQR_STATUS_LABEL,
  pqrDay,
  pqrDeadline,
  type AdminPqrItem,
} from '../../../../../lib/pqr';

export const dynamic = 'force-dynamic';

type View = 'open' | 'answered';

const VIEWS: readonly { readonly id: View; readonly label: string }[] = [
  { id: 'open', label: 'Por responder' },
  { id: 'answered', label: 'Respondidas' },
];

const hrefOf = (view: View) => ({
  pathname: '/admin/plataforma/pqr' as const,
  query: view === 'open' ? {} : { vista: 'respondidas' },
});

/**
 * Plataforma → PQR (sólo superadmin; la guarda es el layout de `/admin/plataforma`): las que esperan
 * respuesta, la que vence antes primero, y las respondidas.
 */
export default async function PlatformPqrPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const view: View = params['vista'] === 'respondidas' ? 'answered' : 'open';
  const radicado = typeof params['radicado'] === 'string' ? params['radicado'].trim() : '';
  const query = new URLSearchParams({ view, ...(radicado ? { radicado } : {}) });
  const res = await api<{ items: AdminPqrItem[]; total: number }>(`/admin/pqr?${query.toString()}`);
  const now = new Date();

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-5 sm:py-8">
      <header className="mb-5">
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-fg)]">PQR</h1>
        <p className="mt-0.5 text-sm text-[var(--color-fg-muted)]">
          Peticiones, quejas y reclamos del formulario público, con su plazo legal de respuesta.
        </p>
      </header>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Vista" className="flex gap-1">
          {VIEWS.map((v) => (
            <Link
              key={v.id}
              href={hrefOf(v.id)}
              aria-current={v.id === view ? 'page' : undefined}
              className={cn(
                'inline-flex h-11 items-center rounded-lg px-3 text-sm font-medium sm:h-9',
                v.id === view
                  ? 'bg-[var(--color-surface-muted)] text-[var(--color-fg)]'
                  : 'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
              )}
            >
              {v.label}
            </Link>
          ))}
        </nav>
        <form className="flex w-full gap-2 sm:w-auto" role="search">
          {view === 'answered' ? <input type="hidden" name="vista" value="respondidas" /> : null}
          <TextInput
            name="radicado"
            defaultValue={radicado}
            aria-label="Buscar por radicado"
            placeholder="PQR-2026-…"
            autoComplete="off"
            maxLength={20}
            className="h-11 font-mono sm:h-9 sm:w-52"
          />
          <Button type="submit" variant="secondary" className="h-11 sm:h-9">
            <Search aria-hidden="true" />
            Buscar
          </Button>
        </form>
      </div>

      {!res.ok ? (
        <ToneNotice tone="danger" role="alert">
          No pudimos leer las solicitudes: {res.error.message}
        </ToneNotice>
      ) : res.data.items.length === 0 ? (
        <EmptyState
          icon={<Inbox className="size-6" />}
          title={
            radicado
              ? 'Ninguna con ese radicado en esta vista'
              : view === 'open'
                ? 'Ninguna espera respuesta'
                : 'Todavía no hay respondidas'
          }
        >
          {radicado
            ? 'Revisa el número o búscalo en la otra vista.'
            : 'Llegan desde el enlace del pie de las pantallas públicas y del menú.'}
        </EmptyState>
      ) : (
        <>
          <ul
            aria-label={VIEWS.find((v) => v.id === view)?.label}
            className="divide-y divide-[var(--color-border)] rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]"
          >
            {res.data.items.map((item) => (
              <PqrRow key={item.id} item={item} now={now} />
            ))}
          </ul>
          {res.data.total > res.data.items.length ? (
            <p className="mt-3 text-sm text-[var(--color-fg-muted)]">
              Se muestran {res.data.items.length} de {res.data.total}. Busca las demás por radicado.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

function PqrRow({ item, now }: { item: AdminPqrItem; now: Date }) {
  const deadline = pqrDeadline(item.dueOn, now);
  return (
    <li>
      <Link
        href={`/admin/plataforma/pqr/${item.id}`}
        className="flex flex-col gap-2 px-4 py-3.5 hover:bg-[var(--color-surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-primary)] sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5"
      >
        <span className="min-w-0 space-y-0.5">
          <span className="block text-sm font-medium text-[var(--color-fg)] [overflow-wrap:anywhere]">
            {item.personName}
          </span>
          <span className="block text-xs text-[var(--color-fg-muted)] [overflow-wrap:anywhere]">
            {PQR_KIND[item.kind].label} · <span className="font-mono">{item.radicado}</span>
            {item.agencyName ? ` · ${item.agencyName}` : ''}
          </span>
        </span>
        <span className="flex shrink-0 flex-wrap items-center gap-2 text-xs text-[var(--color-fg-muted)]">
          {item.status === 'answered' ? (
            <span>Plazo: {pqrDay(item.dueOn)}</span>
          ) : (
            <>
              {item.status === 'in_progress' ? <span>{PQR_STATUS_LABEL.in_progress}</span> : null}
              <ToneBadge tone={deadline.tone}>{deadline.label}</ToneBadge>
            </>
          )}
        </span>
      </Link>
    </li>
  );
}

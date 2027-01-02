'use client';

import { AlertOctagon, AlertTriangle, ChevronRight, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useId, useState } from 'react';
import { Badge } from '../../../../../../components/ui/badge';
import { SegmentedControl } from '../../../../../../components/ui/segmented-control';
import { cn } from '../../../../../../lib/cn';
import type { CellChoice, GovernanceVertical } from '../../../../../../lib/governance';
import {
  BLOCKED_LABELS,
  boardOriginLabel,
  countByStatus,
  coverageLabel,
  filterBoard,
  INTEGRATION_LABELS,
  methodStatus,
  MOMENT_LABELS,
  OFFER_PCI_LABELS,
  REVIEW_LABELS,
  STATUS_LABELS,
  VERTICAL_LABELS,
  type BoardMethod,
  type BoardProvider,
  type BoardState,
  type MethodStatus,
  type OfferPciScope,
  type PaymentBoard,
  type StatusFilter,
} from '../../../../../../lib/payment-board';
import { Switch } from '../../../_components/provider-enablement-ui';

type OnChange = (provider: BoardProvider, method: BoardMethod | undefined, to: CellChoice) => void;

const STATUS_FILTERS: readonly { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'Todas' },
  { value: 'on', label: 'Encendidas' },
  { value: 'off', label: 'Apagadas' },
  { value: 'no-effect', label: 'Sin efecto' },
  { value: 'unavailable', label: 'No disponibles' },
];

/** El tablero ya leído: filtros y una tarjeta por API. Sin I/O, para probar el pintado. */
export function PaymentBoardView({ board, onChange }: { board: PaymentBoard; onChange: OnChange }) {
  const [vertical, setVertical] = useState<'all' | GovernanceVertical>('all');
  const [status, setStatus] = useState<StatusFilter>('all');
  const inVertical = filterBoard(board.providers, { vertical, status: 'all' });
  const counts = countByStatus(inVertical);
  const shown = filterBoard(board.providers, { vertical, status });

  return (
    <div className="space-y-5">
      {board.bootstrapped ? null : (
        <p
          role="status"
          className="rounded-lg border border-[var(--color-warning)]/60 bg-[var(--color-warning)]/12 px-3 py-2 text-xs text-[var(--color-fg)]"
        >
          El gobierno todavía no está activo en esta base: nada de esto restringe ventas hasta que
          el servidor lo siembre al arrancar.
        </p>
      )}

      <div className="flex flex-col gap-2">
        <SegmentedControl<'all' | GovernanceVertical>
          legend="Producto"
          value={vertical}
          onChange={setVertical}
          options={[
            { value: 'all', label: 'Todos' },
            ...(Object.keys(VERTICAL_LABELS) as GovernanceVertical[]).map((v) => ({
              value: v,
              label: VERTICAL_LABELS[v],
            })),
          ]}
        />
        <SegmentedControl<StatusFilter>
          legend="Estado"
          value={status}
          onChange={setStatus}
          countLabel="formas de pago"
          options={STATUS_FILTERS.map((f) => ({ ...f, label: `${f.label} (${counts[f.value]})` }))}
        />
      </div>

      {shown.length === 0 ? (
        <p className="rounded-lg border border-dashed border-[var(--color-border-strong)] px-4 py-8 text-center text-sm text-[var(--color-fg-muted)]">
          Ninguna forma de pago con estos filtros.
        </p>
      ) : (
        <ul className="space-y-4">
          {shown.map((provider) => (
            <ProviderCard
              key={provider.provider}
              provider={provider}
              nodeCount={board.nodeCount}
              onChange={onChange}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function ProviderCard({
  provider,
  nodeCount,
  onChange,
}: {
  provider: BoardProvider;
  nodeCount: number;
  onChange: OnChange;
}) {
  const titleId = useId();
  return (
    <li
      aria-labelledby={titleId}
      className="overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]"
    >
      <div className="space-y-2 px-3 py-3 sm:px-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <div className="min-w-0">
            <h2 id={titleId} className="text-base font-semibold text-[var(--color-fg)]">
              {provider.label}
            </h2>
            <p className="text-xs text-[var(--color-fg-muted)]">
              {VERTICAL_LABELS[provider.vertical]} · {provider.apiVersion}
            </p>
          </div>
          <Control
            label={`${provider.label} para toda la plataforma`}
            state={provider.state}
            onText={provider.state.configured ? 'Encendido' : 'Apagado'}
            onChange={(to) => onChange(provider, undefined, to)}
          />
        </div>
        {provider.blockedBy !== null ? (
          <p className="flex items-start gap-2 rounded-md border border-[var(--color-danger)]/35 bg-[var(--color-danger)]/6 px-2.5 py-1.5 text-xs text-[var(--color-fg)]">
            <AlertOctagon
              aria-hidden="true"
              className="mt-px size-3.5 shrink-0 text-[var(--color-danger)]"
            />
            {BLOCKED_LABELS[provider.blockedBy]}
          </p>
        ) : null}
        <Coverage state={provider.state} nodeCount={nodeCount} />
        <p className="text-xs leading-relaxed text-[var(--color-fg-muted)]">
          <span className="font-medium text-[var(--color-fg)]">
            Documentación: {REVIEW_LABELS[provider.review].toLowerCase()}
          </span>{' '}
          (revisada el {formatDate(provider.reviewedAt)}). {provider.reviewNote}
        </p>
      </div>
      <ul className="divide-y divide-[var(--color-border)] border-t border-[var(--color-border)]">
        {provider.methods.map((method) => (
          <MethodRow
            key={method.code}
            provider={provider}
            method={method}
            nodeCount={nodeCount}
            onChange={onChange}
          />
        ))}
      </ul>
    </li>
  );
}

function MethodRow({
  provider,
  method,
  nodeCount,
  onChange,
}: {
  provider: BoardProvider;
  method: BoardMethod;
  nodeCount: number;
  onChange: OnChange;
}) {
  const status = methodStatus(provider, method);
  const unavailable = status === 'unavailable';
  return (
    <li
      className={cn(
        'flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4 sm:px-4',
        unavailable && 'bg-[var(--color-surface-muted)]/50',
      )}
    >
      <div className="min-w-0 space-y-1">
        <h3 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-[var(--color-fg)]">
          {method.label}
          <PciBadge pci={method.pci} />
          {method.integration === 'partial' ? (
            <Badge variant="warning">{INTEGRATION_LABELS.partial}</Badge>
          ) : null}
        </h3>
        <p className="text-xs leading-relaxed text-[var(--color-fg-muted)]">{method.description}</p>
        {method.note ? (
          <p className="text-xs leading-relaxed text-[var(--color-fg)]">{method.note}</p>
        ) : null}
        <p className="text-[11px] text-[var(--color-fg-muted)]">
          {MOMENT_LABELS[method.moment]} ·{' '}
          <code className="break-words font-mono">{method.apiName}</code>
        </p>
        {method.state !== null ? <Coverage state={method.state} nodeCount={nodeCount} /> : null}
      </div>
      {method.state !== null ? (
        <Control
          label={`${provider.label} · ${method.label} para toda la plataforma`}
          state={method.state}
          onText={STATUS_LABELS[status]}
          emphasis={status}
          onChange={(to) => onChange(provider, method, to)}
        />
      ) : (
        <span className="shrink-0 text-xs font-medium text-[var(--color-fg-muted)]">
          {INTEGRATION_LABELS[method.integration]}
        </span>
      )}
    </li>
  );
}

function PciBadge({ pci }: { pci: OfferPciScope }) {
  // «Sin tarjeta» es lo normal: una etiqueta en cada fila taparía las que importan.
  if (pci === 'none') return null;
  return (
    <Badge variant={pci === 'out-of-scope' ? 'warning' : 'neutral'}>
      {pci === 'out-of-scope' ? <AlertTriangle aria-hidden="true" /> : null}
      {pci === 'saq-a' ? <ShieldCheck aria-hidden="true" /> : null}
      {OFFER_PCI_LABELS[pci]}
    </Badge>
  );
}

/** El interruptor con su estado en palabras, y cómo volver a lo que diga el perfil. */
function Control({
  label,
  state,
  onText,
  emphasis,
  onChange,
}: {
  label: string;
  state: BoardState;
  onText: string;
  emphasis?: MethodStatus;
  onChange: (to: CellChoice) => void;
}) {
  const textId = useId();
  return (
    <div className="flex shrink-0 items-center gap-2.5 sm:flex-row-reverse sm:items-start">
      <Switch
        checked={state.configured}
        label={label}
        describedBy={textId}
        onToggle={() => onChange(state.configured ? 'off' : 'on')}
      />
      <div id={textId} className="text-xs sm:text-right">
        <p
          className={cn(
            'font-medium',
            emphasis === 'off' ? 'text-[var(--color-fg-muted)]' : 'text-[var(--color-fg)]',
          )}
        >
          {onText}
        </p>
        <p className="text-[11px] text-[var(--color-fg-muted)]">{boardOriginLabel(state)}</p>
        {state.hasGlobalRule ? (
          <button
            type="button"
            onClick={() => onChange('unset')}
            aria-label={`Quitar la regla global de ${label}`}
            className="rounded text-[11px] font-medium text-[var(--color-fg)] underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
          >
            Quitar regla
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Dónde se puede usar de hecho y qué nodos deciden distinto. */
function Coverage({ state, nodeCount }: { state: BoardState; nodeCount: number }) {
  const label = coverageLabel(state, nodeCount);
  if (state.exceptionCount === 0) {
    return <p className="text-[11px] text-[var(--color-fg-muted)]">Habilitación: {label}</p>;
  }
  const hidden = state.exceptionCount - state.exceptions.length;
  return (
    <details className="group text-[11px] text-[var(--color-fg-muted)]">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-3 transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        Habilitación: {label}.{' '}
        {state.exceptionCount === 1
          ? '1 nodo decide distinto'
          : `${state.exceptionCount} nodos deciden distinto`}
      </summary>
      <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 pl-4">
        {state.exceptions.map((e) => (
          <li key={e.tenantId}>
            <Link
              href={`/admin/tenants/${e.tenantId}`}
              className="font-medium text-[var(--color-fg)] underline-offset-2 hover:underline"
            >
              {e.name}
            </Link>{' '}
            {e.enabled ? 'habilitado' : 'no habilitado'}
          </li>
        ))}
        {hidden > 0 ? <li>y {hidden} más</li> : null}
      </ul>
    </details>
  );
}

/** `2027-01-02` → «2 ene 2027», sin pasar por la zona horaria. */
function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}

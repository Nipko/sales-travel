'use client';

import {
  AlertTriangle,
  ArrowRight,
  Clock,
  FileText,
  Plane,
  Plus,
  RotateCw,
  Search,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '../../../../components/ui/button';
import { TestContentBadge } from '../../../../components/test-content-badge';
import { cn } from '../../../../lib/cn';
import { formatMoney } from '../../../../lib/flight-format';
import { readJson } from '../../../../lib/read-json';
import { isTestFare } from '../../../../lib/test-content';
import { LIST_MAX, LIST_PAGE, nextListLimit } from '../../../../lib/list-limit';
import { QUOTATIONS_LIST_MESSAGES, quotationsListResultOf } from './quotations-list';

interface QuotationSummary {
  id: string;
  status: string;
  quoteNumber: number;
  searchCriteria: {
    origin: string;
    destination: string;
    departureDate: string;
    returnDate?: string;
    legs?: { origin: string; destination: string; departureDate: string }[];
    tripType: string;
    cabin: string;
    currency: string;
  };
  selectedOffer: {
    /** `environment: 'test'` = tarifa de una cuenta de pruebas (ver `lib/test-content.ts`). */
    provider?: { environment?: string };
    total: { amountMinor: number; currency: string };
    expiresAtSource?: 'provider' | 'platform-policy';
    pricing?: { finalMinor: number };
    fareFamily?: { name: string };
    itineraries?: { segments: { carrier: string; flightNumber: string }[] }[];
  };
  customerName: string | null;
  customerEmail: string | null;
  expiresAt: string;
  createdAt: string;
}

function formatRelativeDate(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'Hace un momento';
  if (minutes < 60) return `Hace ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Hace ${hours}h`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Ayer';
  if (days < 7) return `Hace ${days} días`;
  return new Date(iso).toLocaleDateString('es-CO', { day: 'numeric', month: 'short' });
}

const STATUS_CONFIG: Record<string, { label: string; className: string }> = {
  draft: {
    label: 'Borrador',
    className: 'bg-[var(--color-surface-muted)] text-[var(--color-fg-muted)]',
  },
  sent: { label: 'Enviada', className: 'bg-blue-50 text-blue-700' },
  accepted: { label: 'Aceptada', className: 'bg-green-50 text-green-700' },
  expired: { label: 'Expirada', className: 'bg-amber-50 text-amber-700' },
  cancelled: { label: 'Cancelada', className: 'bg-red-50 text-red-700' },
  rejected: { label: 'Rechazada', className: 'bg-red-50 text-red-700' },
  booked: { label: 'Reservada', className: 'bg-green-50 text-green-700' },
};

export default function QuotationsListPage() {
  const [quotations, setQuotations] = useState<QuotationSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<string>('all');
  // Cuántas se piden y si hay más detrás (QA-H-15): «Ver más» sube el tope y relee.
  const [listLimit, setListLimit] = useState(LIST_PAGE);
  const [hasMore, setHasMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // «Reintentar» relee con el mismo tope: el intento es parte de lo que dispara la lectura.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    fetch(`/api/quotations?limit=${listLimit}`, { cache: 'no-store' })
      .then(async (res) => {
        const result = quotationsListResultOf<QuotationSummary>(
          res.status,
          await readJson<{ quotations?: QuotationSummary[]; hasMore?: boolean }>(res),
        );
        if (!alive) return;
        // Una página que falla no borra lo que ya se veía: se avisa encima de la lista.
        if (!result.ok) {
          setLoadError(result.message);
          return;
        }
        setLoadError(null);
        setQuotations(result.quotations);
        setHasMore(result.hasMore);
      })
      .catch(() => {
        if (alive) setLoadError(QUOTATIONS_LIST_MESSAGES.connection);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [listLimit, attempt]);

  function retry() {
    setLoadError(null);
    if (quotations.length === 0) setLoading(true);
    setAttempt((n) => n + 1);
  }

  const filtered = filter === 'all' ? quotations : quotations.filter((q) => q.status === filter);

  const counts = quotations.reduce(
    (acc, q) => {
      acc[q.status] = (acc[q.status] ?? 0) + 1;
      return acc;
    },
    {} as Record<string, number>,
  );

  return (
    <div className="mx-auto max-w-5xl px-5 py-8">
      {/* Header */}
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--color-fg)]">
            Cotizaciones guardadas
          </h1>
          {/* Mientras carga no hay total que decir: «0 cotizaciones en total» se leía como vacío (CAMP-20). */}
          <p className="mt-1 text-sm text-[var(--color-fg-muted)]" aria-live="polite">
            {loading ? (
              'Cargando cotizaciones…'
            ) : loadError !== null && quotations.length === 0 ? (
              'No se pudieron cargar las cotizaciones'
            ) : (
              <>
                {quotations.length} {quotations.length === 1 ? 'cotización' : 'cotizaciones'}
                {hasMore ? ' (las más recientes)' : ' en total'}
              </>
            )}
          </p>
        </div>
        <Link href="/cotizaciones">
          <Button variant="primary" size="sm" className="gap-2">
            <Plus className="size-4" /> Nueva búsqueda
          </Button>
        </Link>
      </div>

      {/* Filters */}
      <div className="mb-4 flex gap-1 overflow-x-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-1">
        {[
          { key: 'all', label: 'Todas' },
          { key: 'draft', label: 'Borrador' },
          { key: 'sent', label: 'Enviadas' },
          { key: 'accepted', label: 'Aceptadas' },
          { key: 'booked', label: 'Reservadas' },
          { key: 'rejected', label: 'Rechazadas' },
          { key: 'expired', label: 'Expiradas' },
          { key: 'cancelled', label: 'Canceladas' },
        ].map(({ key, label }) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={cn(
              'rounded-md px-3 py-1.5 text-xs font-medium transition-all',
              filter === key
                ? 'bg-[var(--color-surface)] text-[var(--color-fg)] shadow-[var(--shadow-xs)]'
                : 'text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]',
            )}
          >
            {label}
            {key !== 'all' && counts[key] ? (
              <span className="ml-1 text-[10px] opacity-60">({counts[key]})</span>
            ) : null}
          </button>
        ))}
      </div>

      {loadError !== null && !loading ? (
        <div
          role="alert"
          className="mb-4 flex flex-col gap-3 rounded-xl border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/5 px-4 py-3 text-sm text-[var(--color-fg)] sm:flex-row sm:items-center sm:justify-between"
        >
          <p className="flex items-start gap-2">
            <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>{loadError}</span>
          </p>
          <Button variant="secondary" size="sm" className="shrink-0 gap-1.5" onClick={retry}>
            <RotateCw aria-hidden="true" className="size-3.5" /> Reintentar
          </Button>
        </div>
      ) : null}

      {/* List */}
      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="animate-pulse rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5"
            >
              <div className="flex items-center gap-4">
                <div className="h-10 w-10 rounded-lg bg-[var(--color-surface-muted)]" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-32 rounded bg-[var(--color-surface-muted)]" />
                  <div className="h-3 w-48 rounded bg-[var(--color-surface-muted)]" />
                </div>
                <div className="h-6 w-20 rounded-full bg-[var(--color-surface-muted)]" />
              </div>
            </div>
          ))}
        </div>
      ) : loadError !== null && quotations.length === 0 ? null : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--color-border-strong)] bg-[var(--color-surface)] px-6 py-16 text-center">
          <FileText className="mx-auto mb-3 size-8 text-[var(--color-fg-subtle)]" />
          <p className="text-sm font-medium text-[var(--color-fg)]">
            {filter === 'all' ? 'No hay cotizaciones aún' : 'No hay cotizaciones con este estado'}
          </p>
          <p className="mt-1 text-xs text-[var(--color-fg-muted)]">
            Busca vuelos y cotiza para empezar.
          </p>
          <Link href="/cotizaciones" className="mt-4 inline-block">
            <Button variant="primary" size="sm" className="gap-2">
              <Search className="size-4" /> Buscar vuelos
            </Button>
          </Link>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((q) => {
            const statusInfo = STATUS_CONFIG[q.status] ?? STATUS_CONFIG.draft!;
            // Sólo vence lo que el proveedor garantizó con fecha: ver cotizaciones/[id]/page.tsx.
            const isExpired =
              q.selectedOffer.expiresAtSource === 'provider' &&
              new Date(q.expiresAt) < new Date() &&
              q.status === 'draft';
            const carrier = q.selectedOffer.itineraries?.[0]?.segments[0]?.carrier;

            return (
              <Link
                key={q.id}
                href={`/cotizaciones/${q.id}`}
                className="group flex items-center gap-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 transition-all hover:border-[var(--color-border-strong)] hover:shadow-[var(--shadow-sm)]"
              >
                {/* Icon */}
                <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-[var(--color-primary)]/8 text-[var(--color-primary)]">
                  {carrier ? (
                    <span className="font-mono text-xs font-bold">{carrier}</span>
                  ) : (
                    <Plane className="size-4" />
                  )}
                </div>

                {/* Info */}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <p className="text-sm font-medium text-[var(--color-fg)]">
                      #{q.quoteNumber} ·{' '}
                      {q.searchCriteria.legs?.length
                        ? q.searchCriteria.legs
                            .map((leg) => `${leg.origin} → ${leg.destination}`)
                            .join(' · ')
                        : `${q.searchCriteria.origin} → ${q.searchCriteria.destination}`}
                    </p>
                    {q.searchCriteria.tripType === 'roundtrip' && (
                      <span className="rounded-full bg-[var(--color-primary)]/8 px-1.5 py-0.5 text-[9px] font-medium text-[var(--color-primary)]">
                        I/V
                      </span>
                    )}
                    {/* La lista también: una cotización de una tarifa de pruebas no se le manda
                        a un cliente como si fuera real. */}
                    {isTestFare(q.selectedOffer) ? <TestContentBadge /> : null}
                  </div>
                  <div className="mt-0.5 flex items-center gap-3 text-xs text-[var(--color-fg-muted)]">
                    <span>{q.searchCriteria.departureDate}</span>
                    {q.customerName && <span className="truncate">· {q.customerName}</span>}
                    {q.selectedOffer.fareFamily && <span>· {q.selectedOffer.fareFamily.name}</span>}
                  </div>
                </div>

                {/* Price */}
                <div className="hidden text-right sm:block">
                  <p className="font-mono text-sm font-semibold tabular-nums text-[var(--color-fg)]">
                    {formatMoney(
                      q.selectedOffer.pricing?.finalMinor ?? q.selectedOffer.total.amountMinor,
                      q.selectedOffer.total.currency,
                    )}
                  </p>
                  <div className="mt-0.5 flex items-center justify-end gap-1 text-[10px] text-[var(--color-fg-subtle)]">
                    <Clock className="size-3" />
                    <span>{formatRelativeDate(q.createdAt)}</span>
                  </div>
                </div>

                {/* Status */}
                <span
                  className={cn(
                    'shrink-0 rounded-full px-2.5 py-1 text-[10px] font-medium',
                    isExpired ? 'bg-amber-50 text-amber-700' : statusInfo.className,
                  )}
                >
                  {isExpired ? 'Expirada' : statusInfo.label}
                </span>

                {/* Arrow */}
                <ArrowRight className="size-4 shrink-0 text-[var(--color-fg-subtle)] opacity-0 transition-opacity group-hover:opacity-100" />
              </Link>
            );
          })}
        </div>
      )}

      {hasMore && !loading ? (
        <div className="mt-4 flex justify-center">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setListLimit((n) => nextListLimit(n))}
            disabled={listLimit >= LIST_MAX}
          >
            {listLimit >= LIST_MAX
              ? 'Mostrando las 1000 más recientes'
              : 'Ver más cotizaciones anteriores'}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

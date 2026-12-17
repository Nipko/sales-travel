'use client';

import { Hash, MapPinOff, MapPin, RefreshCw } from 'lucide-react';
import type { DestinationUnavailableView } from './destination-unavailable';

const SECONDARY =
  'inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-xs font-medium text-[var(--color-fg)] shadow-[var(--shadow-xs)] transition-colors hover:bg-[var(--color-surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/30 disabled:cursor-not-allowed disabled:opacity-60';
const PRIMARY =
  'inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-3 text-xs font-medium text-[var(--color-primary-fg)] shadow-[var(--shadow-xs)] transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/30 disabled:cursor-not-allowed disabled:opacity-60';

/**
 * El destino no tiene hoteles a los que preguntar: un estado vacío con salidas, no un error rojo.
 * El vendedor no hizo nada mal y tiene qué hacer ahora mismo.
 */
export function DestinationUnavailableNotice({
  view,
  searching,
  onChangeDestination,
  onSearchById,
  onRetry,
}: {
  view: DestinationUnavailableView;
  searching: boolean;
  onChangeDestination: () => void;
  onSearchById: () => void;
  onRetry: () => void;
}) {
  const retry = view.primary === 'retry';
  return (
    <div
      role="status"
      className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-5 py-8 sm:px-8"
    >
      <div className="mx-auto max-w-lg text-center">
        <span className="mx-auto mb-3 flex size-10 items-center justify-center rounded-full bg-[var(--color-surface-muted)]">
          <MapPinOff aria-hidden="true" className="size-5 text-[var(--color-fg-muted)]" />
        </span>
        <h2 className="text-sm font-semibold text-[var(--color-fg)]">{view.title}</h2>
        <p className="mt-1 text-xs text-[var(--color-fg-muted)]">{view.body}</p>
        {view.tips.length > 0 ? (
          <ul className="mx-auto mt-4 max-w-md space-y-1.5 text-left text-xs text-[var(--color-fg-muted)]">
            {view.tips.map((tip) => (
              <li key={tip} className="flex gap-2">
                <span
                  aria-hidden="true"
                  className="mt-1.5 size-1 shrink-0 rounded-full bg-[var(--color-fg-subtle)]"
                />
                {tip}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="mt-5 flex flex-col justify-center gap-2 sm:flex-row">
          {retry ? (
            <button type="button" onClick={onRetry} disabled={searching} className={PRIMARY}>
              <RefreshCw aria-hidden="true" className="size-3.5" />
              Reintentar
            </button>
          ) : null}
          <button
            type="button"
            onClick={onChangeDestination}
            className={retry ? SECONDARY : PRIMARY}
          >
            <MapPin aria-hidden="true" className="size-3.5" />
            Cambiar destino
          </button>
          {retry ? null : (
            <button type="button" onClick={onSearchById} className={SECONDARY}>
              <Hash aria-hidden="true" className="size-3.5" />
              Buscar por ID de hotel
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

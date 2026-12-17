'use client';

import { Briefcase, Check, Luggage, X } from 'lucide-react';

import { cn } from '../../../../lib/cn';
import {
  baggageNoticeDetail,
  baggageNoticeTitle,
  wantsBaggage,
  type BaggageFilterResult,
  type BaggageWanted,
} from './baggage-search-filter';

const PIECES: readonly {
  readonly key: keyof BaggageWanted;
  readonly label: string;
  readonly Icon: typeof Luggage;
}[] = [
  { key: 'carryOn', label: 'De mano', Icon: Briefcase },
  { key: 'checked', label: 'De bodega', Icon: Luggage },
];

export interface BaggageToggleProps {
  readonly value: BaggageWanted;
  readonly onChange: (next: BaggageWanted) => void;
}

/**
 * «Con equipaje: de mano · de bodega», en la línea de ajustes del formulario.
 *
 * Casillas de verdad (se marcan una, las dos o ninguna) con la misma forma de pastilla que el tipo
 * de viaje. Sin `name`: no viajan al server action, filtran lo que vuelve.
 */
export function BaggageToggle({ value, onChange }: BaggageToggleProps) {
  return (
    <fieldset className="flex items-center gap-1">
      <legend className="sr-only">Buscar solo tarifas con equipaje</legend>
      <span aria-hidden="true" className="px-1 text-xs font-medium text-[var(--color-fg-subtle)]">
        Con equipaje
      </span>
      {PIECES.map(({ key, label, Icon }) => {
        const active = value[key];
        return (
          <label
            key={key}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-xs transition-colors',
              'has-[:focus-visible]:outline has-[:focus-visible]:outline-2',
              'has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--color-primary)]',
              active
                ? 'bg-[var(--color-fg)] font-semibold text-[var(--color-bg)]'
                : 'font-medium text-[var(--color-fg-muted)] ring-1 ring-inset ring-[var(--color-border)] hover:bg-[var(--color-surface-muted)] hover:text-[var(--color-fg)]',
            )}
          >
            <input
              type="checkbox"
              checked={active}
              onChange={() => onChange({ ...value, [key]: !active })}
              className="sr-only"
              aria-label={`Con equipaje ${label.toLowerCase()}`}
            />
            {active ? (
              <Check aria-hidden="true" className="size-3.5" />
            ) : (
              <Icon aria-hidden="true" className="size-3.5" />
            )}
            {label}
          </label>
        );
      })}
    </fieldset>
  );
}

export interface BaggageFilterNoticeProps {
  readonly wanted: BaggageWanted;
  readonly result: BaggageFilterResult;
  readonly onClear: () => void;
}

/**
 * El aviso encima de los resultados: qué se está mostrando, cuánto se ocultó y cómo quitarlo. Sin
 * él, una lista corta se leería como «hay pocos vuelos».
 */
export function BaggageFilterNotice({ wanted, result, onClear }: BaggageFilterNoticeProps) {
  if (!wantsBaggage(wanted)) return null;
  const detail = baggageNoticeDetail(result);
  return (
    <div
      role="status"
      className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-[var(--color-primary)]/25 bg-[var(--color-primary)]/6 px-4 py-3 text-sm text-[var(--color-fg)]"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <Luggage
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-[var(--color-primary)]"
        />
        <p>
          <strong className="font-semibold">{baggageNoticeTitle(wanted)}.</strong>
          {detail ? <span className="text-[var(--color-fg-muted)]"> {detail}</span> : null}
        </p>
      </div>
      <button
        type="button"
        onClick={onClear}
        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-xs font-semibold text-[var(--color-fg)] transition-colors hover:border-[var(--color-border-strong)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)]"
      >
        <X aria-hidden="true" className="size-3.5" />
        Quitar filtro
      </button>
    </div>
  );
}

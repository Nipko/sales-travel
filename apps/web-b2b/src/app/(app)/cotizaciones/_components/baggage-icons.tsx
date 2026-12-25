import { Briefcase, Luggage, ShoppingBag } from 'lucide-react';
import type { AttrState, FareAttributes } from '../../../../lib/fare-attributes';
import { cn } from '../../../../lib/cn';

const PIEZAS = [
  { key: 'personalItem', label: 'Artículo personal', Icon: ShoppingBag },
  { key: 'carryOn', label: 'Equipaje de mano', Icon: Briefcase },
  { key: 'checked', label: 'Maleta facturada', Icon: Luggage },
] as const;

function estado(state: AttrState): string {
  if (state.value === 'yes') return 'incluido';
  if (state.value === 'partial') return 'con cargo';
  if (state.value === 'no') return 'no incluido';
  return 'no informado';
}

/**
 * Las tres piezas de equipaje de un vistazo. El color salta a la vista y nunca va solo: verde lleno =
 * incluida, ámbar lleno con «$» = con cargo, gris tachada = no incluida, borde punteado sin tachar =
 * no informado (no se puede parecer a «no incluye»).
 */
export function BaggageIcons({
  attributes,
  size = 'md',
  className,
}: {
  attributes: Pick<FareAttributes, 'personalItem' | 'carryOn' | 'checked' | 'checkedPieces'>;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const resumen = PIEZAS.map(({ key, label }) => `${label}: ${estado(attributes[key])}`).join(', ');
  return (
    <div
      role="img"
      aria-label={resumen}
      title={resumen}
      className={cn('flex items-end gap-1.5', className)}
    >
      {PIEZAS.map(({ key, Icon }, index) => {
        const state = attributes[key];
        return (
          <span
            key={key}
            data-baggage={key}
            data-state={state.value}
            className={cn(
              'relative flex items-center justify-center rounded-md',
              size === 'sm' ? 'size-6' : 'size-8',
              state.value === 'yes' && 'bg-[var(--color-success)] text-[var(--color-surface)]',
              state.value === 'partial' &&
                'bg-[var(--color-warning)] text-[var(--color-accent-fg)]',
              state.value === 'no' &&
                'bg-[var(--color-surface-muted)] text-[var(--color-fg-subtle)]',
              state.value === 'unknown' &&
                'border border-dashed border-[var(--color-border-strong)] text-[var(--color-fg-subtle)]',
            )}
          >
            <Icon
              aria-hidden="true"
              // Cada pieza un poco más grande que la anterior: se lee como bolso < mano < bodega.
              className={
                size === 'sm'
                  ? ['size-3', 'size-3.5', 'size-4'][index]
                  : ['size-3.5', 'size-4', 'size-5'][index]
              }
              strokeWidth={state.value === 'yes' ? 2.25 : 1.75}
            />
            {state.value === 'no' ? (
              <span
                aria-hidden="true"
                data-baggage-mark="no"
                className="absolute left-1/2 top-1/2 h-0.5 w-[85%] -translate-x-1/2 -translate-y-1/2 -rotate-45 rounded-full bg-current"
              />
            ) : null}
            {state.value === 'partial' ? (
              <span
                aria-hidden="true"
                data-baggage-mark="partial"
                className="absolute -right-1 -top-1 flex size-3.5 items-center justify-center rounded-full bg-[var(--color-fg)] text-[9px] font-bold leading-none text-[var(--color-bg)]"
              >
                $
              </span>
            ) : null}
            {/* Dos maletas no son una: el número va sobre la de bodega (Business: «2»). */}
            {key === 'checked' && state.value === 'yes' && (attributes.checkedPieces ?? 0) > 1 ? (
              <span
                aria-hidden="true"
                className="absolute -right-1 -top-1 flex size-3.5 items-center justify-center rounded-full bg-[var(--color-fg)] text-[9px] font-bold leading-none text-[var(--color-bg)]"
              >
                {attributes.checkedPieces}
              </span>
            ) : null}
          </span>
        );
      })}
    </div>
  );
}

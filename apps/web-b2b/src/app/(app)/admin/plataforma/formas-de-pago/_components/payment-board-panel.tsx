'use client';

import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '../../../../../../components/ui/button';
import { savedRuleMessage, type CellChoice } from '../../../../../../lib/governance';
import { loadPaymentBoard, saveRule } from '../../../../../../lib/governance-client';
import {
  boardChangeDialog,
  type BoardMethod,
  type BoardProvider,
  type PaymentBoard,
} from '../../../../../../lib/payment-board';
import { ChangeDialog } from '../../../_components/provider-enablement-ui';
import { PaymentBoardView } from './payment-board-view';

type PanelState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly board: PaymentBoard };

interface Pending {
  readonly provider: BoardProvider;
  /** Ausente = el proveedor mismo. */
  readonly method?: BoardMethod;
  readonly to: CellChoice;
}

/**
 * Plataforma → Formas de pago (docs/platform/23-tablero-formas-de-pago.md). Lee el tablero y guarda
 * cada cambio como una regla global de gobierno: la misma que edita la pantalla Gobierno, con su
 * motivo, su auditoría y su supervisión.
 */
export function PaymentBoardPanel() {
  const [state, setState] = useState<PanelState>({ status: 'loading' });
  const [pending, setPending] = useState<Pending | null>(null);

  const load = useCallback(async () => {
    setState({ status: 'loading' });
    const res = await loadPaymentBoard();
    setState(
      res.ok ? { status: 'ready', board: res.data } : { status: 'error', message: res.message },
    );
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const closePending = useCallback(() => setPending(null), []);

  async function confirm(reason: string): Promise<string | undefined> {
    if (pending === null) return undefined;
    const { provider, method, to } = pending;
    const res = await saveRule({
      tenantId: null,
      provider: provider.provider,
      method: method?.code ?? '',
      enabled: to === 'unset' ? null : to === 'on',
      reason,
    });
    if (!res.ok) return res.message;
    setPending(null);
    toast.success(savedRuleMessage(labelOf(pending), to, 'toda la plataforma'));
    // El alcance (cuántos nodos, quién difiere) lo calcula el API: se relee sin el esqueleto.
    const fresh = await loadPaymentBoard();
    setState(
      fresh.ok
        ? { status: 'ready', board: fresh.data }
        : { status: 'error', message: `El cambio se guardó. ${fresh.message}` },
    );
    return undefined;
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-5 sm:py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-fg)]">
          Formas de pago
        </h1>
        <p className="mt-1 max-w-prose text-sm leading-relaxed text-[var(--color-fg-muted)]">
          Todo lo que cada API ofrece para pagar. Lo que enciendes o apagas aquí vale para toda la
          plataforma, salvo en los nodos que deciden otra cosa.
        </p>
      </header>

      {state.status === 'loading' ? (
        <div className="space-y-3" aria-busy="true" aria-live="polite">
          <span className="sr-only">Cargando las formas de pago…</span>
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-40 animate-pulse rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]"
            />
          ))}
        </div>
      ) : state.status === 'error' ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-6 py-10 text-center"
        >
          <p className="text-sm font-medium text-[var(--color-fg)]">{state.message}</p>
          <Button variant="secondary" size="sm" className="mt-4" onClick={() => void load()}>
            <RefreshCw aria-hidden="true" />
            Reintentar
          </Button>
        </div>
      ) : (
        <PaymentBoardView
          board={state.board}
          onChange={(provider, method, to) =>
            setPending({ provider, to, ...(method === undefined ? {} : { method }) })
          }
        />
      )}

      {pending !== null ? (
        <ChangeDialog
          key={`${pending.provider.provider}:${pending.method?.code ?? ''}:${pending.to}`}
          dialog={boardChangeDialog({
            label: labelOf(pending),
            configured: (pending.method?.state ?? pending.provider.state).configured,
            to: pending.to,
            ...(pending.method === undefined ? {} : { method: pending.method }),
          })}
          initialReason=""
          onConfirm={confirm}
          onClose={closePending}
        />
      ) : null}
    </div>
  );
}

function labelOf({ provider, method }: Pending): string {
  return method === undefined ? provider.label : `${provider.label} · ${method.label}`;
}

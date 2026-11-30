'use client';

import { Laptop, LogOut, Monitor, Smartphone } from 'lucide-react';
import { useState, useTransition } from 'react';
import { Button } from '../../../../../components/ui/button';
import { useConfirm } from '../../../../../components/ui/dialog';
import { revokeAllSessionsAction } from '../actions';
import type { SessionRow } from '../security-model';
import { Notice } from './notice';
import { describeDevice, formatRelative, isMobileDevice } from './security-format';
import { settleAction } from './settle-action';

function DeviceIcon({ ua }: { ua: string | null }) {
  const Icon = isMobileDevice(ua) ? Smartphone : ua ? Laptop : Monitor;
  return (
    <span
      aria-hidden="true"
      className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-[var(--color-surface-muted)] text-[var(--color-fg-muted)]"
    >
      <Icon className="size-4" />
    </span>
  );
}

/**
 * La sesión actual (QA-M-10, decisión del founder del 2026-11-30). Hay una sola sesión por persona
 * —ingresar en otro equipo cierra la anterior (seat.service)—, así que la lista de dispositivos con
 * «Cerrar» por fila nunca mostraba más que ésta. Queda el equipo, desde cuándo y la última actividad,
 * el aviso de que ingresar en otro equipo la cierra, y «Cerrar sesión».
 *
 * «Cerrar sesión» usa `/auth/logout-all`: no depende de la lista, así que sigue disponible aunque la
 * sesión no se haya podido leer, y también cierra cualquier sesión que quedara de antes de la regla.
 */
export function CurrentSession({
  sessions,
  now,
  loadError,
}: {
  sessions: readonly SessionRow[];
  now: number;
  loadError?: string;
}) {
  const [confirm, confirmDialog] = useConfirm();
  const [error, setError] = useState('');
  const [closing, startClose] = useTransition();
  const current = sessions.find((s) => s.current);

  async function close(): Promise<void> {
    const ok = await confirm({
      title: '¿Cerrar sesión?',
      description: 'Vas a tener que volver a ingresar con tu contraseña.',
      confirmLabel: 'Cerrar sesión',
    });
    if (!ok) return;
    setError('');
    startClose(async () => {
      const res = await settleAction(revokeAllSessionsAction);
      if (res?.error) setError(res.error);
    });
  }

  return (
    <div className="space-y-4">
      {loadError ? (
        <Notice tone="error">{loadError}</Notice>
      ) : current ? (
        <div className="flex min-w-0 items-start gap-3">
          <DeviceIcon ua={current.userAgent} />
          <div className="min-w-0">
            <p className="text-sm font-medium text-[var(--color-fg)]">
              {describeDevice(current.userAgent)}
            </p>
            <p className="text-xs text-[var(--color-fg-muted)]">
              {current.ip ?? 'IP desconocida'} · iniciada {formatRelative(current.issuedAt, now)} ·
              última actividad {formatRelative(current.lastSeenAt, now)}
            </p>
          </div>
        </div>
      ) : (
        <p className="text-sm text-[var(--color-fg-muted)]">No pudimos leer esta sesión.</p>
      )}

      <p className="text-sm text-[var(--color-fg-muted)]">
        Tu cuenta tiene una sola sesión abierta: si ingresas en otro equipo, ésta se cierra.
      </p>

      {error ? <Notice tone="error">{error}</Notice> : null}

      <div className="border-t border-[var(--color-border)] pt-4">
        <Button
          type="button"
          variant="secondary"
          disabled={closing}
          onClick={() => void close()}
          className="h-11 sm:h-9"
        >
          <LogOut aria-hidden="true" />
          {closing ? 'Cerrando…' : 'Cerrar sesión'}
        </Button>
      </div>
      {confirmDialog}
    </div>
  );
}

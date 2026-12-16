import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CAR_WALLET_RELEASE_NOTE,
  WALLET_RELEASE_NOTE,
  cancelConfirmMessage,
  walletHoldOf,
  walletReleaseNote,
} from './wallet-hold-view';

/*
 * El aviso de la cartera al cancelar o anular una reserva con saldo retenido (SAB-10): sale sólo
 * cuando `/orders` dice que la orden tiene una retención abierta, y dice que se libera el 100 %.
 */

describe('walletHoldOf', () => {
  it('reconoce sólo una retención abierta', () => {
    expect(walletHoldOf('held')).toBe('held');
    expect(walletHoldOf('captured')).toBe('captured');
    for (const otro of [null, undefined, 'released', 'exempt', 'conflict', 1, {}]) {
      expect(walletHoldOf(otro)).toBeUndefined();
    }
  });
});

describe('walletReleaseNote', () => {
  it('con saldo retenido dice que se libera el 100 % y quién registra la penalidad', () => {
    expect(walletReleaseNote({ walletHold: 'captured' })).toBe(WALLET_RELEASE_NOTE);
    expect(walletReleaseNote({ walletHold: 'held' })).toBe(WALLET_RELEASE_NOTE);
    expect(WALLET_RELEASE_NOTE).toContain('se libera el 100 %');
    expect(WALLET_RELEASE_NOTE).toContain('quien te financia la registra aparte');
  });

  it('sin retención abierta no dice nada', () => {
    expect(walletReleaseNote({})).toBeUndefined();
    expect(walletReleaseNote({ walletHold: null })).toBeUndefined();
  });
});

describe('la cancelación de un auto no habla de PNR ni de aerolínea', () => {
  const auto = { provider: 'agent-cars', searchCriteria: { vertical: 'cars' }, pnr: 'ABC123' };

  it('el aviso de la cartera dice «la arrendadora»', () => {
    expect(walletReleaseNote({ ...auto, walletHold: 'held' })).toBe(CAR_WALLET_RELEASE_NOTE);
    expect(CAR_WALLET_RELEASE_NOTE).toContain('Si la arrendadora cobra una penalidad');
    expect(CAR_WALLET_RELEASE_NOTE).not.toContain('aerolínea');
  });

  it('la pregunta lleva el código de confirmación y la penalidad del prepago', () => {
    const message = cancelConfirmMessage(auto);
    expect(message).toContain('(código de confirmación ABC123)');
    expect(message).toContain('faltan menos de 2 días para el retiro');
    expect(message).toContain('la arrendadora puede cobrar una penalidad');
    expect(message).not.toContain('PNR');
  });

  it('un auto anterior al intent se reconoce por el proveedor', () => {
    expect(cancelConfirmMessage({ provider: 'agent-cars', pnr: 'XYZ789' })).toContain(
      'código de confirmación XYZ789',
    );
  });

  it('un vuelo sigue con su PNR', () => {
    expect(cancelConfirmMessage({ provider: 'sabre', pnr: 'QWERTY' })).toBe(
      '¿Seguro que quieres cancelar esta reserva (PNR QWERTY)? Esta acción no se puede deshacer.',
    );
    expect(cancelConfirmMessage({ pnr: null })).toBe(
      '¿Seguro que quieres cancelar esta reserva? Esta acción no se puede deshacer.',
    );
  });
});

/*
 * La página pide datos al montar y no se pinta sin DOM: se verifica en el código que la
 * confirmación de la cancelación lleva el aviso de la orden que se cancela.
 */
describe('Reservas avisa del saldo retenido al cancelar', () => {
  const page = readFileSync(fileURLToPath(new URL('./page.tsx', import.meta.url)), 'utf8');
  const detail = readFileSync(fileURLToPath(new URL('./[id]/page.tsx', import.meta.url)), 'utf8');
  // La forma de la orden la comparten la lista y el detalle.
  const model = readFileSync(fileURLToPath(new URL('./order-model.ts', import.meta.url)), 'utf8');

  it('la confirmación de la cancelación lleva el aviso de esa orden', () => {
    expect(page).toContain('note={walletReleaseNote(confirmCancel)}');
    expect(page).toContain('message={cancelConfirmMessage(confirmCancel)}');
    expect(model).toMatch(/walletHold\?: 'held' \| 'captured' \| null;/);
  });

  it('el detalle de la reserva también lo lleva, al cancelar y al reintentar', () => {
    expect(detail.match(/note=\{walletReleaseNote\(current\)\}/g)).toHaveLength(2);
    expect(detail).toContain('message={cancelConfirmMessage(current)}');
  });
});

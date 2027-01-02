import { describe, expect, it } from 'vitest';
import { boardFixture } from './__fixtures__/payment-board';
import {
  boardChangeDialog,
  countByStatus,
  coverageLabel,
  filterBoard,
  methodStatus,
  parsePaymentBoard,
  type PaymentBoard,
} from './payment-board';

function board(): PaymentBoard {
  const parsed = parsePaymentBoard(boardFixture());
  if (parsed === undefined) throw new Error('la respuesta de ejemplo no se pudo leer');
  return parsed;
}

describe('parsePaymentBoard', () => {
  it('lee la respuesta del API', () => {
    const b = board();
    expect(b.nodeCount).toBe(3);
    expect(b.providers.map((p) => p.provider)).toEqual(['latam-ndc', 'travelport', 'tbo-hotels']);
  });

  it('rechaza entera una respuesta con un estado roto: no pinta «apagado» por un campo que faltó', () => {
    const raw = structuredClone(boardFixture()) as {
      providers: { methods: { state: { configured?: boolean } | null }[] }[];
    };
    delete raw.providers[0]?.methods[0]?.state?.configured;
    expect(parsePaymentBoard(raw)).toBeUndefined();
    expect(parsePaymentBoard(null)).toBeUndefined();
  });
});

describe('estado de una forma de pago', () => {
  const status = (provider: string, code: string) => {
    const p = board().providers.find((x) => x.provider === provider);
    const m = p?.methods.find((x) => x.code === code);
    if (!p || !m) throw new Error('no está');
    return methodStatus(p, m);
  };

  it('distingue encendida, apagada, sin efecto, no disponible y la que va con el proveedor', () => {
    expect(status('latam-ndc', 'payment_link')).toBe('on');
    expect(status('latam-ndc', 'card')).toBe('off');
    expect(status('travelport', 'cash')).toBe('no-effect');
    expect(status('travelport', 'check')).toBe('unavailable');
    expect(status('tbo-hotels', 'agency_limit')).toBe('on');
  });

  it('un apagado de operaciones deja sin efecto lo encendido', () => {
    const p = board().providers[0]!;
    expect(methodStatus({ ...p, blockedBy: 'kill-switch' }, p.methods[0]!)).toBe('no-effect');
  });

  it('filtra y cuenta con el mismo criterio', () => {
    const { providers } = board();
    expect(countByStatus(providers)).toEqual({
      all: 5,
      on: 2,
      off: 1,
      'no-effect': 1,
      unavailable: 1,
    });
    expect(
      filterBoard(providers, { vertical: 'flights', status: 'off' }).map((p) => p.methods.length),
    ).toEqual([1]);
  });
});

describe('textos', () => {
  it('dice el alcance real', () => {
    const state = board().providers[0]!.methods[0]!.state!;
    expect(coverageLabel(state, 3)).toBe('2 de 3 nodos');
    expect(coverageLabel({ ...state, enabledNodes: 3 }, 3)).toBe('Todos los nodos');
    expect(coverageLabel({ ...state, enabledNodes: 0 }, 3)).toBe('Ningún nodo');
  });

  it('encender la tarjeta digitada avisa que sale de SAQ-A; apagarla no', () => {
    const method = board().providers[0]!.methods[1]!;
    const dialog = (to: 'on' | 'off') =>
      boardChangeDialog({ label: 'LATAM · Tarjeta', configured: to === 'off', to, method });
    expect(dialog('on').description).toContain('fuera de PCI SAQ-A');
    expect(dialog('off').description).not.toContain('SAQ-A');
  });
});

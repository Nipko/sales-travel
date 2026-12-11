import { describe, expect, it } from 'vitest';
import {
  OPERATIONS_LIST_LIMIT,
  OVERDUE_LIST_SLOTS,
  foldOperations,
  type OperationsRows,
} from './operations.fold.js';

const NOW = new Date('2026-11-19T15:00:00Z');
const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);

const EMPTY: OperationsRows = {
  deadlines: [],
  deadlineCounts: { overdue: '0', within24h: '0', later: '0' },
  pending: { pending: '0', stuck: '0', oldest_at: null },
  failed: '0',
  quotations: [],
};

describe('foldOperations: Inicio → Hoy', () => {
  it('sin nada que atender, todo en cero y en verde', () => {
    const ops = foldOperations(EMPTY, NOW);
    expect(ops.level).toBe('ok');
    expect(ops.deadlines).toMatchObject({ overdue: 0, within24h: 0, later: 0, items: [] });
    expect(ops.pendingOrders).toEqual({ count: 0, stuck: 0, oldestAt: null });
    expect(ops.generatedAt).toBe(NOW.toISOString());
  });

  it('separa los plazos vencidos, los de 24 h y los demás, y lista el más próximo primero', () => {
    const ops = foldOperations(
      {
        ...EMPTY,
        deadlines: [
          { order_id: 'c', order_number: '30', deadline_at: at(50) },
          { order_id: 'a', order_number: 10, deadline_at: at(-2).toISOString() },
          { order_id: 'b', order_number: '20', deadline_at: at(3) },
        ],
        deadlineCounts: { overdue: '1', within24h: 1, later: '1' },
      },
      NOW,
    );
    expect(ops.deadlines).toMatchObject({ overdue: 1, within24h: 1, later: 1 });
    expect(ops.deadlines.items.map((d) => [d.orderNumber, d.overdue])).toEqual([
      [10, true],
      [20, false],
      [30, false],
    ]);
    expect(ops.level).toBe('critical');
  });

  it('una reserva trabada en creación es crítica; una en curso o una fallida, aviso', () => {
    expect(
      foldOperations({ ...EMPTY, pending: { pending: 2, stuck: 1, oldest_at: at(-2) } }, NOW).level,
    ).toBe('critical');
    expect(
      foldOperations({ ...EMPTY, pending: { pending: 1, stuck: 0, oldest_at: at(0) } }, NOW).level,
    ).toBe('warn');
    expect(foldOperations({ ...EMPTY, failed: 3 }, NOW)).toMatchObject({
      level: 'warn',
      failedOrders: { days: 7, count: 3 },
    });
  });

  it('las cotizaciones que vencen son aviso y se listan hasta el límite', () => {
    const quotations = Array.from({ length: OPERATIONS_LIST_LIMIT + 2 }, (_, i) => ({
      quotation_id: `q${String(i)}`,
      quote_number: i + 1,
      expires_at: at(40 - i),
    }));
    const ops = foldOperations({ ...EMPTY, quotations }, NOW);
    expect(ops.level).toBe('warn');
    expect(ops.quotationsExpiring.count).toBe(OPERATIONS_LIST_LIMIT + 2);
    expect(ops.quotationsExpiring.items).toHaveLength(OPERATIONS_LIST_LIMIT);
    expect(ops.quotationsExpiring.items[0]!.quoteNumber).toBe(OPERATIONS_LIST_LIMIT + 2);
  });

  it('descarta fechas ilegibles y conteos raros en vez de inventar', () => {
    const ops = foldOperations(
      {
        deadlines: [{ order_id: 'x', order_number: 1, deadline_at: 'no-es-fecha' }],
        deadlineCounts: undefined,
        pending: undefined,
        failed: '-4',
        quotations: [],
      },
      NOW,
    );
    expect(ops.deadlines.items).toEqual([]);
    expect(ops.pendingOrders.count).toBe(0);
    expect(ops.failedOrders.count).toBe(0);
    expect(ops.level).toBe('ok');
  });

  it('los contadores salen del conteo de la base, no de las filas listadas', () => {
    const ops = foldOperations(
      {
        ...EMPTY,
        deadlines: [{ order_id: 'a', order_number: 1, deadline_at: at(-1) }],
        deadlineCounts: { overdue: '120', within24h: '7', later: '3' },
      },
      NOW,
    );
    expect(ops.deadlines).toMatchObject({ overdue: 120, within24h: 7, later: 3 });
    expect(ops.level).toBe('critical');
  });

  it('con muchos vencidos, los próximos igual aparecen en la lista', () => {
    const overdue = Array.from({ length: OPERATIONS_LIST_LIMIT }, (_, i) => ({
      order_id: `v${String(i)}`,
      order_number: 100 + i,
      deadline_at: at(-1 - i * 24),
    }));
    const upcoming = Array.from({ length: OPERATIONS_LIST_LIMIT }, (_, i) => ({
      order_id: `p${String(i)}`,
      order_number: 200 + i,
      deadline_at: at(2 + i),
    }));
    const ops = foldOperations(
      {
        ...EMPTY,
        deadlines: [...overdue, ...upcoming],
        deadlineCounts: { overdue: 60, within24h: 5, later: 0 },
      },
      NOW,
    );
    const items = ops.deadlines.items;
    expect(items).toHaveLength(OPERATIONS_LIST_LIMIT);
    expect(items.filter((d) => d.overdue).map((d) => d.orderNumber)).toEqual([101, 100]);
    expect(items.filter((d) => !d.overdue)).toHaveLength(
      OPERATIONS_LIST_LIMIT - OVERDUE_LIST_SLOTS,
    );
    expect(items[0]!.overdue).toBe(true);
  });

  it('sin próximos, los vencidos llenan la lista; sin vencidos, los próximos', () => {
    const rows = (hours: number[]) =>
      hours.map((h, i) => ({ order_id: `o${String(i)}`, order_number: i + 1, deadline_at: at(h) }));
    const onlyOverdue = foldOperations(
      { ...EMPTY, deadlines: rows([-1, -2, -3, -4, -5, -6]) },
      NOW,
    );
    expect(onlyOverdue.deadlines.items).toHaveLength(OPERATIONS_LIST_LIMIT);
    const onlyUpcoming = foldOperations({ ...EMPTY, deadlines: rows([1, 2, 3, 4, 5, 6]) }, NOW);
    expect(onlyUpcoming.deadlines.items.map((d) => d.orderNumber)).toEqual([1, 2, 3, 4, 5]);
  });
});

import { describe, expect, it } from 'vitest';
import { QUOTATIONS_LIST_MESSAGES, quotationsListResultOf } from './quotations-list';

describe('quotationsListResultOf', () => {
  it('2xx con la lista: las cotizaciones y si hay más', () => {
    expect(
      quotationsListResultOf(200, { ok: true, data: { quotations: [{ id: 'q' }], hasMore: true } }),
    ).toEqual({ ok: true, quotations: [{ id: 'q' }], hasMore: true });
  });

  it('una lista vacía es vacía, no un error', () => {
    expect(quotationsListResultOf(200, { ok: true, data: { quotations: [] } })).toEqual({
      ok: true,
      quotations: [],
      hasMore: false,
    });
  });

  it('un error del API no se lee como «no hay cotizaciones»', () => {
    expect(quotationsListResultOf(500, { ok: true, data: { error: 'Base caída' } })).toEqual({
      ok: false,
      message: 'Base caída',
    });
    expect(quotationsListResultOf(500, { ok: true, data: {} })).toEqual({
      ok: false,
      message: QUOTATIONS_LIST_MESSAGES.loadFailed,
    });
    expect(quotationsListResultOf(200, { ok: true, data: {} }).ok).toBe(false);
  });

  it('una respuesta que no es JSON lleva el mensaje de readJson', () => {
    expect(quotationsListResultOf(502, { ok: false, status: 502, message: 'Caído.' })).toEqual({
      ok: false,
      message: 'Caído.',
    });
  });
});

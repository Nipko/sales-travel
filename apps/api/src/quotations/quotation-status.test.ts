import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { QuotationStatus } from '../database/database.types.js';
import {
  canTransition,
  QUOTATION_TRANSITIONS,
  QuotationStatusTransitionError,
} from './quotation-status.js';

const TODOS = Object.keys(QUOTATION_TRANSITIONS) as QuotationStatus[];

describe('QA-M-04 transiciones de una cotización', () => {
  it('el flujo con reapertura del founder', () => {
    expect(canTransition('draft', 'sent')).toBe(true);
    expect(canTransition('sent', 'accepted')).toBe(true);
    expect(canTransition('sent', 'rejected')).toBe(true);
    expect(canTransition('sent', 'expired')).toBe(true);
    for (const final of ['expired', 'rejected', 'cancelled'] as const) {
      expect(canTransition(final, 'draft'), `${final} → draft`).toBe(true);
    }
  });

  it('lo que antes valía y ya no', () => {
    expect(canTransition('cancelled', 'sent')).toBe(false);
    expect(canTransition('expired', 'accepted')).toBe(false);
    expect(canTransition('accepted', 'draft')).toBe(false);
    expect(canTransition('draft', 'accepted')).toBe(false);
  });

  it('nadie pasa a reservada a mano, y reservada no sale', () => {
    for (const from of TODOS) {
      if (from !== 'booked') expect(canTransition(from, 'booked'), from).toBe(false);
      if (from !== 'booked') expect(canTransition('booked', from), from).toBe(false);
    }
  });

  it('el 409 dice a qué puede pasar', () => {
    const e = new QuotationStatusTransitionError('cancelled', 'sent');
    expect(e.getStatus()).toBe(409);
    expect(e.publicDetails).toEqual({ from: 'cancelled', allowed: ['draft'] });
  });

  it('la tabla del API es la misma que la de la base (0104), más lo que hace el sistema', () => {
    const sqlText = readFileSync(
      path.resolve(__dirname, '../../../../db/migrations/0104_quotation_status_flow.sql'),
      'utf8',
    );
    const tabla = sqlText.slice(
      sqlText.indexOf('(p_from, p_to) IN ('),
      sqlText.indexOf('$;', sqlText.indexOf('(p_from, p_to) IN (')),
    );
    const pares = [...tabla.matchAll(/\('([a-z]+)', '([a-z]+)'\)/g)].map((m) => `${m[1]}>${m[2]}`);
    const api = TODOS.flatMap((from) => QUOTATION_TRANSITIONS[from].map((to) => `${from}>${to}`));
    const sistema = ['draft>booked', 'sent>booked', 'accepted>booked'];
    expect(new Set(pares)).toEqual(new Set([...api, ...sistema]));
  });
});

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PQR_KIND,
  PQR_KINDS,
  pqrDay,
  pqrDeadline,
  pqrErrorMessage,
  pqrInstant,
  validatePqr,
  type PqrInput,
} from './pqr';

const VALID: PqrInput = {
  kind: 'claim',
  description: 'El hotel no tenía mi reserva al llegar.',
  agencyName: '',
  bookingRef: '',
  name: 'Ana Pérez',
  email: 'ana@example.com',
  phone: '',
  consent: true,
};

describe('validatePqr', () => {
  it('lo mínimo pasa, sin agencia, reserva ni teléfono', () => {
    expect(validatePqr(VALID)).toEqual({});
  });

  it('vacío, marca cada obligatorio y ninguno de los opcionales', () => {
    const empty = {
      ...VALID,
      kind: '',
      description: '',
      name: '',
      email: '',
      consent: false,
    };
    expect(Object.keys(validatePqr(empty)).sort()).toEqual([
      'consent',
      'description',
      'email',
      'kind',
      'name',
    ]);
  });
});

it('los tipos y sus plazos son los de la API', () => {
  const api = readFileSync(path.resolve(__dirname, '../../../api/src/pqr/pqr.schemas.ts'), 'utf8');
  const block = /PQR_BUSINESS_DAYS[^=]*= \{([^}]*)\}/.exec(api)?.[1] ?? '';
  const days = Object.fromEntries(
    [...block.matchAll(/(\w+): (\d+)/g)].map((m) => [m[1], Number(m[2])]),
  );
  expect(days).toEqual(Object.fromEntries(PQR_KINDS.map((k) => [k, PQR_KIND[k].businessDays])));
});

describe('fechas y plazos en hora de Colombia', () => {
  it('la constancia dice el día y la hora de Colombia', () => {
    expect(pqrInstant('2026-12-25T03:05:00Z')).toMatch(/^24 de diciembre de 2026, 10:05/);
    expect(pqrDay('2027-01-19')).toBe('19 de enero de 2027');
  });

  it.each([
    ['2026-12-23', 'danger', 'Venció hace 1 día'],
    ['2026-12-24', 'danger', 'Vence hoy'],
    ['2026-12-26', 'warning', 'Vence en 2 días'],
    ['2026-12-28', 'neutral', 'Vence en 4 días'],
  ])('%s', (dueOn, tone, label) => {
    // Ya es 25 en UTC; en Colombia todavía es 24.
    expect(pqrDeadline(dueOn, new Date('2026-12-25T03:00:00Z'))).toEqual({ tone, label });
  });
});

it('el tope por IP se explica en español; el de la API llega tal cual', () => {
  expect(pqrErrorMessage({ status: 429, message: 'ThrottlerException' })).toContain('minutos');
  expect(pqrErrorMessage({ status: 429, message: 'Mañana', reason: 'PQR_TOO_MANY' })).toBe(
    'Mañana',
  );
});

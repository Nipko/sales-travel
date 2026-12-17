import {
  HotelCancellationSchema,
  type HotelCancellation,
  type HotelRoompack,
} from '@sales-travel/canonical';
import { describe, expect, it } from 'vitest';
import { estimateHotelCancellationPenalty } from '../hotels/hotel-cancellation.js';
import { effectiveNonRefundable } from '../hotels/hotel-non-refundable.js';
import {
  DESPEGAR_UNDETAILED_PENALTY_TYPE,
  withDespegarCancellationDates,
} from './despegar-cancellation-dates.js';

const FREE_72_THEN_FULL: HotelCancellation = {
  refundable: true,
  status: 'fully_refundable',
  hoursBeforePenalty: 72,
  rules: [
    { type: 'FREE', fromHours: 72 },
    { type: 'PENALTY', penaltyPercentage: 100, fromHours: 0, toHours: 72 },
  ],
};

function pack(cancellation: HotelCancellation): HotelRoompack {
  return {
    id: 'rp-1',
    rooms: [{ name: 'Doble' }],
    price: { total: { amountMinor: 50_000, currency: 'USD' } },
    cancellation,
    provider: { name: 'despegar', offerRef: 'rp-1' },
  } as unknown as HotelRoompack;
}

describe('withDespegarCancellationDates', () => {
  it('ubica cada tramo y el fin de la cancelación gratis en hora local del hotel', () => {
    const out = withDespegarCancellationDates(FREE_72_THEN_FULL, '2026-12-10');
    expect(out.freeCancellationUntilLocal).toBe('2026-12-07T00:00:00');
    expect(out.rules).toEqual([
      { type: 'FREE', fromHours: 72 },
      {
        type: 'PENALTY',
        penaltyPercentage: 100,
        fromHours: 0,
        toHours: 72,
        fromLocalDateTime: '2026-12-07T00:00:00',
      },
    ]);
    expect(HotelCancellationSchema.safeParse(out).success).toBe(true);
  });

  it('con check-in mañana y "gratis hasta 72 h antes", la tarifa ya es no reembolsable', () => {
    const now = Date.parse('2026-11-19T15:00:00Z');
    const terms = effectiveNonRefundable(
      pack(withDespegarCancellationDates(FREE_72_THEN_FULL, '2026-11-20')),
      now,
    );
    expect(terms?.reason).toBe('full-penalty-in-force');
    expect(terms?.fullPenaltySinceLocal).toBe('2026-11-17T00:00:00');
  });

  it('con el plazo todavía lejos, sigue siendo cancelable', () => {
    const now = Date.parse('2026-11-19T15:00:00Z');
    const terms = effectiveNonRefundable(
      pack(withDespegarCancellationDates(FREE_72_THEN_FULL, '2026-12-20')),
      now,
    );
    expect(terms).toBeUndefined();
  });

  it('un cargo parcial pasado el plazo no se vuelve no reembolsable', () => {
    const partial: HotelCancellation = {
      refundable: true,
      status: 'partially_refundable',
      hoursBeforePenalty: 72,
      rules: [
        { type: 'PERCENTAGE', penaltyPercentage: 50, fromHours: 0, toHours: 72 },
        { type: 'FREE', fromHours: 72 },
      ],
    };
    const out = withDespegarCancellationDates(partial, '2026-11-20');
    expect(out.freeCancellationUntilLocal).toBeUndefined();
    expect(effectiveNonRefundable(pack(out), Date.parse('2026-11-19T15:00:00Z'))).toBeUndefined();
  });

  it('con el plazo y sin ningún cargo detallado, pasado el plazo se lee como el 100 %', () => {
    const undetailed: HotelCancellation = {
      refundable: true,
      status: 'fully_refundable',
      hoursBeforePenalty: 48,
      rules: [{ type: 'FREE', fromHours: 48 }],
    };
    const out = withDespegarCancellationDates(undetailed, '2026-11-20');
    expect(out.rules.at(-1)).toEqual({
      type: DESPEGAR_UNDETAILED_PENALTY_TYPE,
      penaltyPercentage: 100,
      fromHours: 0,
      toHours: 48,
      fromLocalDateTime: '2026-11-18T00:00:00',
    });
    expect(HotelCancellationSchema.safeParse(out).success).toBe(true);
    expect(effectiveNonRefundable(pack(out), Date.parse('2026-11-19T15:00:00Z'))?.reason).toBe(
      'full-penalty-in-force',
    );
  });

  it('la ventana gratis sin cargo detallado y «desde siempre» es sin cargo, desde ayer', () => {
    // Forma real (ibis Cancún, 2026-12-17): se pintaba «Desde el 24 ago 2015 · Con cargo».
    const out = withDespegarCancellationDates(
      {
        refundable: true,
        status: 'fully_refundable',
        hoursBeforePenalty: 24,
        rules: [
          { type: 'cancellation', fromHours: 24, toHours: 99999 },
          { type: 'cancellation', penaltyNights: 1, fromHours: 0, toHours: 24 },
        ],
      },
      '2027-01-20',
      Date.parse('2026-12-17T15:00:00Z'),
    );
    expect(out.rules).toEqual([
      {
        type: 'cancellation',
        penaltyPercentage: 0,
        fromHours: 24,
        toHours: 99999,
        fromLocalDateTime: '2026-12-16T00:00:00',
      },
      {
        type: 'cancellation',
        penaltyNights: 1,
        fromHours: 0,
        toHours: 24,
        fromLocalDateTime: '2027-01-19T00:00:00',
      },
    ]);
  });

  it('cancelar dentro de la ventana gratis se estima sin cargo (no el tramo más caro)', () => {
    // Reserva N.º 18 (2026-12-17): la cancelación estimaba ≈ 50 % con la ventana gratis sin fecha.
    const now = Date.parse('2026-12-17T15:00:00Z');
    const cancellation = withDespegarCancellationDates(
      {
        refundable: true,
        status: 'fully_refundable',
        hoursBeforePenalty: 24,
        policySource: 'prebook-final',
        rules: [
          { type: 'cancellation', fromHours: 24, toHours: 99999 },
          { type: 'cancellation', penaltyNights: 1, fromHours: 0, toHours: 24 },
        ],
      },
      '2027-01-13',
      now,
    );
    const estimate = estimateHotelCancellationPenalty({
      snapshot: {
        total: { amountMinor: 50_658_000, currency: 'COP' },
        roomCount: 1,
        cancellation,
        checkinDate: '2027-01-13',
        nights: 2,
      },
      now,
    });
    expect(estimate).toMatchObject({ kind: 'estimated', basis: 'free' });
  });

  it('un tramo sin cargo detallado que entra en el plazo de penalidad no se lee como gratis', () => {
    const out = withDespegarCancellationDates(
      {
        refundable: true,
        status: 'partially_refundable',
        hoursBeforePenalty: 48,
        rules: [{ type: 'cancellation', fromHours: 24, toHours: 72 }],
      },
      '2027-01-20',
    );
    expect(out.rules[0]?.penaltyPercentage).toBeUndefined();
  });

  it('el no-show no es un plazo de cancelación: no se ubica', () => {
    const withNoShow: HotelCancellation = {
      ...FREE_72_THEN_FULL,
      rules: [...FREE_72_THEN_FULL.rules, { type: 'no_show', penaltyPercentage: 100, toHours: 0 }],
    };
    const out = withDespegarCancellationDates(withNoShow, '2026-12-10');
    expect(out.rules[2]).toEqual({ type: 'no_show', penaltyPercentage: 100, toHours: 0 });
  });

  it('una no reembolsable o una fecha de entrada inválida quedan como llegaron', () => {
    const nonRefundable: HotelCancellation = {
      refundable: false,
      status: 'non_refundable',
      rules: [],
    };
    expect(withDespegarCancellationDates(nonRefundable, '2026-12-10')).toBe(nonRefundable);
    expect(withDespegarCancellationDates(FREE_72_THEN_FULL, 'mañana')).toBe(FREE_72_THEN_FULL);
  });
});

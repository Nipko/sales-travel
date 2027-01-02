import { ConflictException, Logger } from '@nestjs/common';
import { AgentCarsApiError } from '@sales-travel/agent-cars';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BookingHoldRejectedError } from '../portfolios/booking-hold.js';
import { carAgencyCharge, isPayAtDestinationCar } from './car-agency-charge.js';
import { CarSelectionStore } from './car-selection.store.js';
import type { ConfirmInput } from './cars.schemas.js';
import { CarsService } from './cars.service.js';

/*
 * CAMP-30: una reserva de autos respeta la cartera B2B igual que un vuelo que liquida la red. La
 * orden se abre antes de llamar a AgentCars, la cartera del nodo (y su red) tiene que cubrir el
 * precio de venta en la moneda de la tarifa —si no, 409 tipado y AgentCars no se entera—, se retiene
 * sobre la orden abierta, y si AgentCars dice que no, la retención se libera.
 */

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const KEY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const SELECTION = {
  uniqid: 'sess-1',
  companyCode: 'ZE',
  sippCode: 'ECMR',
  base: { amountMinor: 11800, currency: 'USD' },
  tax: { amountMinor: 2550, currency: 'USD' },
  rateAmount: { amountMinor: 14350, currency: 'USD' },
  paymentOption: 'ppd',
};

const INPUT = {
  uniqid: 'sess-1',
  paymentType: 'ppd',
  rateType: 'best',
  companyCode: 'ZE',
  sippCode: 'ECMR',
  pickUpLocation: 'MIA',
  dropOffLocation: 'MIA',
  pickUpDate: '2026-12-01',
  dropOffDate: '2026-12-05',
  pickUpHour: '1000',
  dropOffHour: '1000',
  pickUpAddress: '',
  dropOffAddress: '',
  firstName: 'Ana',
  lastName: 'García',
  age: 30,
  email: 'ana@example.com',
  realBase: 118,
  realTax: 25.5,
  total: 143.5,
  currency: 'USD',
} as unknown as ConfirmInput;

const BOOKED = { confirmationCode: 'ABC123', sippCode: 'ECMR', rateCode: 'B', status: 'confirmed' };

async function setup(wired = true, quoted: Record<string, unknown> = SELECTION) {
  const calls: string[] = [];
  const adapter = {
    getSelection: vi.fn(() => Promise.resolve(quoted)),
    confirm: vi.fn(() => {
      calls.push('confirm');
      return Promise.resolve<Record<string, string>>(BOOKED);
    }),
  };
  const factory = { forTenant: vi.fn(() => Promise.resolve(adapter)) };
  const pricing = {
    rulesForOffer: vi.fn(() =>
      Promise.resolve([
        { tenantId: 'cons', tenantName: 'Cons', level: 0, ruleType: 'fixed', valueMinor: 650 },
      ]),
    ),
  };
  const intents = {
    openExternalCreateIntent: vi.fn(() => {
      calls.push('open');
      return Promise.resolve({ id: 'order-1', create_request_key: `c:${KEY}` });
    }),
    failExternalCreateIntent: vi.fn(() => {
      calls.push('fail-before-provider');
      return Promise.resolve(true);
    }),
    settleExternalCreateIntent: vi.fn((_t: string, _i: unknown, o: { status: string }) => {
      calls.push(`settle:${o.status}`);
      return Promise.resolve({ id: 'order-1' });
    }),
  };
  const policy = {
    assertBookingHoldAffordable: vi.fn(() => {
      calls.push('assert');
      return Promise.resolve();
    }),
    holdBookingIntent: vi.fn(() => {
      calls.push('hold');
      return Promise.resolve({ status: 'held' });
    }),
    previewBookingHold: vi.fn(() =>
      Promise.resolve({
        status: 'blocked',
        currency: 'USD',
        reason: 'PORTFOLIO_CURRENCY_NOT_ENABLED',
        message: 'La agencia no tiene cartera en USD.',
      }),
    ),
  };
  const holds = {
    settle: vi.fn(() => {
      calls.push('release');
      return Promise.resolve('released');
    }),
  };
  const audit = { emit: vi.fn(() => Promise.resolve()) };
  const selections = new CarSelectionStore();
  await selections.remember(TENANT, quoted as never, INPUT);
  const service = new CarsService(
    factory as never,
    {} as never,
    pricing as never,
    {} as never,
    audit as never,
    {} as never,
    undefined,
    selections,
    ...((wired ? [policy, holds, intents] : []) as never[]),
  );
  vi.spyOn(
    service as unknown as { sleep: (ms: number) => Promise<void> },
    'sleep',
  ).mockResolvedValue(undefined);
  return { service, adapter, intents, policy, holds, audit, calls };
}

beforeEach(() => {
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('CarsService.book: la cartera antes de AgentCars (CAMP-30)', () => {
  it('sin cartera en la moneda: 409 PORTFOLIO_CURRENCY_NOT_ENABLED y AgentCars no se llama', async () => {
    const s = await setup();
    s.policy.assertBookingHoldAffordable.mockRejectedValueOnce(
      new BookingHoldRejectedError('PORTFOLIO_CURRENCY_NOT_ENABLED', { amountCurrency: 'USD' }),
    );

    const error = await s.service.book(TENANT, USER, INPUT, KEY).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as BookingHoldRejectedError).reason).toBe('PORTFOLIO_CURRENCY_NOT_ENABLED');
    expect((error as Error).message).toMatch(/no tiene cartera en USD/);
    expect(s.adapter.confirm).not.toHaveBeenCalled();
    expect(s.policy.holdBookingIntent).not.toHaveBeenCalled();
    // La orden abierta se cierra como no enviada: la clave queda libre para reintentar.
    expect(s.calls).toEqual(['open', 'fail-before-provider']);
  });

  it('la verificación usa la venta en la moneda de la tarifa, con el neto, la vertical y el proveedor', async () => {
    const s = await setup();
    await s.service.book(TENANT, USER, INPUT, KEY);

    expect(s.policy.assertBookingHoldAffordable).toHaveBeenCalledWith(
      TENANT,
      {
        amount: { amountMinor: 15000, currency: 'USD' },
        netMinor: 14350,
        // Lo que el cliente paga en el mostrador no se retiene (CAMP-166).
        atCounterMinor: 2550,
        vertical: 'cars',
        providerCode: 'agent-cars',
        providerAccountId: null,
      },
      { reportOrderId: 'order-1' },
    );
    const [tenant, user, opened] = s.intents.openExternalCreateIntent.mock.calls[0] as unknown as [
      string,
      string,
      Record<string, unknown>,
    ];
    expect([tenant, user]).toEqual([TENANT, USER]);
    expect(opened).toMatchObject({
      provider: 'agent-cars',
      vertical: 'cars',
      idempotencyKey: KEY,
      totalAmountMinor: 15000,
      currency: 'USD',
      providerAccountId: null,
      // La base lee de acá el neto para el costo de cada nivel de la red.
      selectedOffer: {
        pricing: { netMinor: 14350, finalMinor: 15000, currency: 'USD', atCounterMinor: 2550 },
      },
    });
  });

  it('con saldo: retiene sobre la orden abierta ANTES de confirmar, y la cierra confirmada', async () => {
    const s = await setup();
    const res = await s.service.book(TENANT, USER, INPUT, KEY);

    expect(res).toEqual({ ...BOOKED, recorded: true });
    expect(s.policy.holdBookingIntent).toHaveBeenCalledWith(TENANT, 'order-1', USER, {
      amountMinor: 15000,
      currency: 'USD',
    });
    expect(s.calls).toEqual(['open', 'assert', 'hold', 'confirm', 'settle:confirmed']);
    // Confirmada, la cobra el trigger de la base: nada que liberar.
    expect(s.holds.settle).not.toHaveBeenCalled();
    expect(s.intents.settleExternalCreateIntent).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ id: 'order-1' }),
      expect.objectContaining({ status: 'confirmed', providerOrderId: 'ABC123' }),
    );
  });

  it('si la retención con las carteras bloqueadas no alcanza, no se llama a AgentCars', async () => {
    const s = await setup();
    s.policy.holdBookingIntent.mockRejectedValueOnce(
      new BookingHoldRejectedError('PORTFOLIO_FUNDS_INSUFFICIENT', { amountCurrency: 'USD' }),
    );

    await expect(s.service.book(TENANT, USER, INPUT, KEY)).rejects.toMatchObject({
      reason: 'PORTFOLIO_FUNDS_INSUFFICIENT',
    });
    expect(s.adapter.confirm).not.toHaveBeenCalled();
    expect(s.calls).toEqual(['open', 'assert', 'fail-before-provider', 'release']);
  });

  it('AgentCars rechaza (4xx): la orden queda failed y la retención se libera', async () => {
    const s = await setup();
    s.adapter.confirm.mockRejectedValueOnce(
      new AgentCarsApiError(422, '{"error":"INCOMPLETE_REQUEST"}', '/confirmation'),
    );

    await expect(s.service.book(TENANT, USER, INPUT, KEY)).rejects.toBeInstanceOf(
      AgentCarsApiError,
    );
    expect(s.calls).toEqual(['open', 'assert', 'hold', 'settle:failed', 'release']);
    expect(s.holds.settle).toHaveBeenCalledWith(TENANT, 'order-1', USER);
  });

  it('AgentCars no contesta (5xx/timeout): la retención se conserva y se escala', async () => {
    const s = await setup();
    s.adapter.confirm.mockRejectedValueOnce(new AgentCarsApiError(0, 'timeout', '/confirmation'));

    await expect(s.service.book(TENANT, USER, INPUT, KEY)).rejects.toBeInstanceOf(
      AgentCarsApiError,
    );
    expect(s.calls).toEqual(['open', 'assert', 'hold']);
    expect(s.holds.settle).not.toHaveBeenCalled();
    const [event] = s.audit.emit.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(event).toMatchObject({
      eventType: 'OrderEscalated',
      aggregateId: 'order-1',
      payload: { reason: 'car-confirmation-uncertain' },
    });
  });

  it('una reserva en espera (ON HOLD) retiene igual y la orden queda pending', async () => {
    const s = await setup();
    s.adapter.confirm.mockResolvedValueOnce({ ...BOOKED, status: 'on_hold' });

    await s.service.book(TENANT, USER, { ...INPUT, onHold: true }, KEY);

    expect(s.calls).toEqual(['open', 'assert', 'hold', 'settle:pending']);
    expect(s.holds.settle).not.toHaveBeenCalled();
  });

  it('sin la retención cableada no reserva: falla cerrado antes de AgentCars', async () => {
    const s = await setup(false);
    await expect(s.service.book(TENANT, USER, INPUT, KEY)).rejects.toThrow(/no está cableada/);
    expect(s.adapter.confirm).not.toHaveBeenCalled();
  });
});

describe('CarsService.getSelection: el aviso de cartera antes del checkout (CAMP-30)', () => {
  it('trae funding con el motivo, sobre el precio de venta que el Book retiene', async () => {
    const s = await setup();
    vi.spyOn(
      s.service as unknown as { resolveSource: () => Promise<string> },
      'resolveSource',
    ).mockResolvedValue('CO');
    vi.spyOn(
      s.service as unknown as { withPricing: (o: unknown[]) => Promise<unknown[]> },
      'withPricing',
    ).mockImplementation((o) => Promise.resolve(o));

    const selection = await s.service.getSelection(TENANT, {
      pickUpLocation: 'MIA',
      dropOffLocation: 'MIA',
      pickUpDate: '2026-12-01',
      dropOffDate: '2026-12-05',
      pickUpHour: '1000',
      dropOffHour: '1000',
      rateType: 'best',
      country: 'US',
      companyCode: 'ZE',
      sippCode: 'ECMR',
    });

    expect(selection.funding).toMatchObject({
      status: 'blocked',
      reason: 'PORTFOLIO_CURRENCY_NOT_ENABLED',
    });
    expect(s.policy.previewBookingHold).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({
        amount: { amountMinor: 15000, currency: 'USD' },
        vertical: 'cars',
      }),
      { reportNetworkBlock: true },
    );
  });
});

/*
 * CAMP-166 (decisión del founder del 2027-01-02): se retiene sólo lo que AgentCars le cobra a la
 * agencia. En prepago, la venta menos lo del mostrador; con pago en destino, nada.
 */
describe('CarsService: qué retiene según el modo de pago (CAMP-166)', () => {
  const POD = { ...SELECTION, paymentOption: 'pod' };
  const POD_INPUT = { ...INPUT, paymentType: 'pod' } as ConfirmInput;
  const SEARCH = {
    pickUpLocation: 'MIA',
    dropOffLocation: 'MIA',
    pickUpDate: '2026-12-01',
    dropOffDate: '2026-12-05',
    pickUpHour: '1000',
    dropOffHour: '1000',
    rateType: 'best',
    country: 'US',
    companyCode: 'ZE',
    sippCode: 'ECMR',
  } as const;

  it('pago en destino: abre la orden y confirma sin mirar ni retener la cartera', async () => {
    const s = await setup(true, POD);
    s.policy.assertBookingHoldAffordable.mockRejectedValue(
      new BookingHoldRejectedError('PORTFOLIO_CURRENCY_NOT_ENABLED', { amountCurrency: 'USD' }),
    );

    const res = await s.service.book(TENANT, USER, POD_INPUT, KEY);

    expect(res).toEqual({ ...BOOKED, recorded: true });
    expect(s.calls).toEqual(['open', 'confirm', 'settle:confirmed']);
    expect(s.policy.holdBookingIntent).not.toHaveBeenCalled();
    // La orden sigue diciendo la venta entera, y nada de lo que se paga aparte.
    const opened = (s.intents.openExternalCreateIntent.mock.calls[0] as unknown[])[2];
    expect(opened).toMatchObject({
      totalAmountMinor: 15000,
      selectedOffer: { paymentType: 'pod', pricing: { finalMinor: 15000 } },
    });
    expect(JSON.stringify(opened)).not.toContain('atCounterMinor');
  });

  it('un prepago que se paga entero en el mostrador tampoco retiene', async () => {
    const s = await setup(true, {
      ...SELECTION,
      base: { amountMinor: 0, currency: 'USD' },
      tax: SELECTION.rateAmount,
    });
    await s.service.book(TENANT, USER, { ...INPUT, realBase: 0, realTax: 143.5 }, KEY);
    expect(s.calls).toEqual(['open', 'confirm', 'settle:confirmed']);
  });

  it('la orden confirmada conserva lo del mostrador', async () => {
    const s = await setup();
    await s.service.book(TENANT, USER, INPUT, KEY);
    expect(s.intents.settleExternalCreateIntent).toHaveBeenCalledWith(
      TENANT,
      expect.anything(),
      expect.objectContaining({
        snapshot: expect.objectContaining({
          totalAmountMinor: 15000,
          selectedOffer: expect.objectContaining({
            pricing: expect.objectContaining({ atCounterMinor: 2550 }) as unknown,
          }) as unknown,
        }) as unknown,
      }),
    );
  });

  it('la selección con pago en destino no trae aviso de cartera', async () => {
    const s = await setup(true, POD);
    const internals = s.service as unknown as {
      resolveSource: () => Promise<string>;
      withPricing: (o: unknown[]) => Promise<unknown[]>;
    };
    vi.spyOn(internals, 'resolveSource').mockResolvedValue('CO');
    vi.spyOn(internals, 'withPricing').mockImplementation((o) => Promise.resolve(o));

    const selection = await s.service.getSelection(TENANT, { ...SEARCH, paymentType: 'pod' });

    expect(selection.funding).toBeUndefined();
    expect(s.policy.previewBookingHold).not.toHaveBeenCalled();
  });

  it('carAgencyCharge: un mostrador en otra moneda no se descuenta', () => {
    const total = { amountMinor: 14350, currency: 'USD' };
    expect(carAgencyCharge('ppd', total, { amountMinor: 2550, currency: 'USD' })).toEqual({
      atCounterMinor: 2550,
    });
    expect(carAgencyCharge('ppd', total, { amountMinor: 2550, currency: 'COP' })).toEqual({
      atCounterMinor: 0,
    });
    expect(carAgencyCharge('pod', total, { amountMinor: 0, currency: 'USD' })).toBeUndefined();
  });

  it('isPayAtDestinationCar lee el modo de pago guardado en la orden', () => {
    expect(isPayAtDestinationCar({ paymentType: 'pod' })).toBe(true);
    expect(isPayAtDestinationCar({ paymentType: 'ppd' })).toBe(false);
    expect(isPayAtDestinationCar(null)).toBe(false);
  });
});

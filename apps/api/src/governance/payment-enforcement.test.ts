import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ActivitiesService } from '../activities/activities.service.js';
import { CarsService } from '../cars/cars.service.js';
import { DespegarHotelReservationsService } from '../hotels/despegar-hotel-reservations.service.js';
import { HotelBookingService } from '../hotels/hotel-booking.service.js';
import { HotelPrebookService } from '../hotels/hotel-prebook.service.js';
import { DespegarHotelProviderAdapter } from '../providers-despegar/despegar-hotel-provider.adapter.js';
import { GovernancePaymentsService } from './governance-payments.service.js';

/*
 * Un interruptor del tablero tiene que frenar la venta: con la forma de pago apagada, nada llega al
 * proveedor. Despegar hoteles la tenía en el catálogo y nadie la exigía.
 */

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

/** El gobierno con sólo estos elementos encendidos (`proveedor` o `proveedor/forma`). */
function governance(...on: string[]): GovernancePaymentsService {
  return new GovernancePaymentsService({
    snapshotFor: () =>
      Promise.resolve({
        bootstrapped: true,
        rows: on.map((item) => {
          const [provider = '', method = ''] = item.split('/');
          return {
            source: 'rule' as const,
            provider,
            method,
            tenantId: null,
            depth: 1,
            enabled: true,
            profileId: null,
            profileName: null,
          };
        }),
      }),
  } as never);
}

describe('Despegar hoteles', () => {
  const MODALITIES = [
    {
      modality: 'PAYINADVANCE',
      options: [
        { optionType: 'CURRENT_ACCOUNT' },
        { optionType: 'DEFERRED' },
        { optionType: 'CASH' },
      ],
    },
  ];

  function direct(gov: GovernancePaymentsService) {
    const acl = {
      book: vi.fn(() => Promise.resolve({ reservationId: '' })),
      getPaymentOptions: vi.fn(() => Promise.resolve(MODALITIES)),
      confirmPriceJump: vi.fn(),
      recoverBooking: vi.fn(() => Promise.resolve({ reservationId: '' })),
    };
    const entry = { capabilities: new Proxy({}, { get: () => true }), adapter: acl };
    const service = new DespegarHotelReservationsService(
      {
        byCodeForOffer: () => Promise.resolve(entry),
        byCode: () => Promise.resolve(entry),
      } as never,
      { forTenant: () => Promise.resolve(acl) } as never,
      { execute: (_c: string, op: () => unknown) => op() } as never,
      { isOwned: () => Promise.resolve(true), record: () => Promise.resolve() } as never,
      gov,
    );
    return { service, acl };
  }

  it('el Book directo con una forma apagada es 403 y no llega a Despegar', async () => {
    const { service, acl } = direct(governance('despegar-hotels', 'despegar-hotels/deferred'));
    const req = { payment: { optionType: 'CURRENT_ACCOUNT' } } as never;
    await expect(service.book(TENANT, req)).rejects.toBeInstanceOf(ForbiddenException);
    expect(acl.book).not.toHaveBeenCalled();
    await service.book(TENANT, { payment: { optionType: 'DEFERRED' } } as never);
    expect(acl.book).toHaveBeenCalledTimes(1);
  });

  it('los medios de pago que se ofrecen son sólo los encendidos', async () => {
    const { service } = direct(governance('despegar-hotels', 'despegar-hotels/current_account'));
    const out = await service.getPaymentOptions(TENANT, {} as never);
    expect(out.map((m) => m.options.map((o) => o.optionType))).toEqual([['CURRENT_ACCOUNT']]);
  });

  it('la cuenta declara con qué paga: cuenta corriente, o lo que tenga configurado', () => {
    const of = (o: object) => new DespegarHotelProviderAdapter({} as never, o).bookPaymentMethod;
    expect(of({})).toBe('current_account');
    expect(of({ paymentType: 'DEFERRED' })).toBe('deferred');
    expect(of({ paymentType: 'ONE_CARD' })).toBe('card_token');
  });

  it('el PreBook y el Book con orden cortan antes de leer la oferta', async () => {
    const adapter = {
      bookPaymentMethod: 'current_account',
      prebookWithContext: vi.fn(),
      bookWithContext: vi.fn(),
      searchAccount: {},
      newBookingReference: vi.fn(),
      checkBookingGuests: vi.fn(),
      offerInvalidatedBy: vi.fn(),
      getBookingByReference: vi.fn(),
    };
    const registry = {
      byCodeForOffer: () =>
        Promise.resolve({ code: 'despegar-hotels', adapter, circuit: {}, searchProfile: {} }),
    };
    const touched = vi.fn(() => Promise.reject(new Error('no debía llegar')));
    const none = {} as never;
    const prebooks = (gov: GovernancePaymentsService) =>
      new HotelPrebookService(
        registry as never,
        { resolveOffer: touched } as never,
        none,
        none,
        none,
        none,
        none,
        none,
        none,
        gov,
      );
    const bookings = (gov: GovernancePaymentsService) =>
      new HotelBookingService(
        registry as never,
        { get: touched } as never,
        none,
        none,
        none,
        none,
        none,
        none,
        none,
        none,
        none,
        none,
        none,
        { syncWaitMs: 1 },
        gov,
      );
    const input = { providerCode: 'despegar-hotels' } as never;
    const KEY = '44444444-4444-4444-8444-444444444444';
    const off = governance('despegar-hotels');
    await expect(prebooks(off).prebook(TENANT, input, USER)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(bookings(off).book(TENANT, USER, KEY, input)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(touched).not.toHaveBeenCalled();

    const on = governance('despegar-hotels', 'despegar-hotels/current_account');
    await expect(prebooks(on).prebook(TENANT, input, USER)).rejects.toThrow('no debía llegar');
    await expect(bookings(on).book(TENANT, USER, KEY, input)).rejects.toThrow('no debía llegar');
  });

  it('al recuperar una reserva sólo se exige la forma que se elige', async () => {
    const { service, acl } = direct(governance('despegar-hotels', 'despegar-hotels/deferred'));
    const recover = (body: object) => service.recoverBooking(TENANT, body as never);
    await expect(recover({ paymentType: 'CURRENT_ACCOUNT' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    // Un tipo que no está en el catálogo tampoco pasa.
    await expect(recover({ paymentType: 'OTRO' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(acl.recoverBooking).not.toHaveBeenCalled();
    await recover({});
    await recover({ paymentType: 'DEFERRED' });
    expect(acl.recoverBooking).toHaveBeenCalledTimes(2);
  });
});

describe('Despegar actividades', () => {
  function activities(gov: GovernancePaymentsService) {
    vi.stubEnv('DESPEGAR_ACTIVITIES_ENABLED', 'true');
    const forTenant = vi.fn(() => Promise.reject(new Error('llegó al proveedor')));
    const none = {} as never;
    const service = new ActivitiesService(
      { forTenant } as never,
      none,
      none,
      none,
      none,
      undefined,
      gov,
    );
    return { service, forTenant };
  }

  it('apagado para el nodo: ni busca ni reserva, y el estado lo dice', async () => {
    const { service, forTenant } = activities(governance());
    await expect(service.search(TENANT, {} as never)).rejects.toBeInstanceOf(ForbiddenException);
    expect(await service.statusFor(TENANT)).toMatchObject({
      enabled: false,
      reason: 'not-enabled',
    });
    expect(forTenant).not.toHaveBeenCalled();
  });

  it('encendido sin su cuenta corriente: busca, pero no reserva', async () => {
    const { service } = activities(governance('despegar-activities'));
    await expect(service.search(TENANT, {} as never)).rejects.toThrow('llegó al proveedor');
    await expect(service.prebook(TENANT, {} as never)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.book(TENANT, USER, {} as never)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});

describe('AgentCars', () => {
  it('la forma de pago apagada se avisa al buscar y no recién al reservar', async () => {
    const forTenant = vi.fn(() => Promise.reject(new Error('llegó al proveedor')));
    const none = {} as never;
    const service = new CarsService(
      { forTenant } as never,
      none,
      none,
      none,
      none,
      none,
      governance('agent-cars', 'agent-cars/prepaid'),
    );
    const search = (paymentType: 'ppd' | 'pod') =>
      service.getMatrix(TENANT, { paymentType } as never);
    await expect(search('pod')).rejects.toBeInstanceOf(ForbiddenException);
    expect(forTenant).not.toHaveBeenCalled();
    await expect(search('ppd')).rejects.toThrow('llegó al proveedor');
  });
});

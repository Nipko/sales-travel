import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HotelOfferSchema, type HotelSearchCriteria } from '@sales-travel/canonical';
import type { HotelBookingRoomGuests } from '@sales-travel/domain';
import { describe, expect, it } from 'vitest';
import type { HotelPrebookContextRequest } from '../providers/hotel-provider.types.js';
import {
  FAKE_FILLER_COUNT,
  FAKE_FILLER_HOTELS,
  FAKE_HOTELS,
  FakeHotelBookings,
  FakeHotelsAdapter,
  FakeHotelsFactory,
  type FakeHotelAccounts,
} from './fake-hotels.js';

const CTX = { tenantId: '11111111-1111-4111-8111-111111111111' };
const ACCOUNT = {
  accountId: '00000000-0000-4000-8000-0000000fa4e1',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

const criteria = (extra: Partial<HotelSearchCriteria> = {}): HotelSearchCriteria => ({
  hotelIds: FAKE_HOTELS.map((h) => h.hotelId),
  checkinDate: '2027-03-10',
  checkoutDate: '2027-03-13',
  rooms: [{ adults: 2, childrenAges: [] }],
  currency: 'COP',
  ...extra,
});

const guests = (lastName: string): HotelBookingRoomGuests[] => [
  {
    guests: [
      { paxType: 'ADT', title: 'Mr', firstName: 'Ana', lastName },
      { paxType: 'ADT', title: 'Mrs', firstName: 'Luz', lastName },
    ],
  },
];

async function searched(adapter = new FakeHotelsAdapter(ACCOUNT, new FakeHotelBookings())) {
  const found = await adapter.searchAvailabilityWithContext(criteria(), CTX);
  const packOf = (rate: string) => {
    const ctx = found.packs.find((p) => p.offerRef.includes(`-${rate}-`))!;
    const pack = found.offers
      .flatMap((o) => o.roompacks)
      .find((r) => r.provider.offerRef === ctx.offerRef)!;
    return { ctx, pack };
  };
  return { adapter, found, packOf };
}

function c1(
  ctx: { hotelId: string; offerRef: string; totalText: string; providerData?: object },
  pack: { price: { total: { amountMinor: number; currency: string } } },
): HotelPrebookContextRequest {
  return {
    searchId: 'fkh-x',
    hotelId: ctx.hotelId,
    offerRef: ctx.offerRef,
    searchSentAt: Date.now(),
    rooms: [{ adults: 2, childrenAges: [] }],
    baseline: {
      stage: 'C1',
      totalText: ctx.totalText,
      seen: { total: pack.price.total, refundable: true, board: 'RO', atPropertyCharges: [] },
    },
    providerData: ctx.providerData as HotelPrebookContextRequest['providerData'],
  };
}

describe('FakeHotelsAdapter (INF-4)', () => {
  it('busca los hoteles pedidos con un contexto por tarifa, y las ofertas son canónicas', async () => {
    const { found } = await searched();
    expect(found.offers.map((o) => o.hotelId)).toEqual(['FK-1', 'FK-2', 'FK-3', 'FK-4']);
    for (const offer of found.offers) expect(HotelOfferSchema.safeParse(offer).success).toBe(true);
    expect(found.packs).toHaveLength(6);
    expect(found.searchId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    // 3 noches × 250.000 COP para una habitación.
    const ok = found.packs.find((p) => p.offerRef.includes('-OK-'))!;
    expect(ok.totalText).toBe('750000.00');
  });

  it('sólo reembolsables deja fuera la no reembolsable', async () => {
    const adapter = new FakeHotelsAdapter(ACCOUNT, new FakeHotelBookings());
    const found = await adapter.searchAvailabilityWithContext(
      criteria({ refundableOnly: true }),
      CTX,
    );
    expect(found.packs.some((p) => p.offerRef.includes('-NR-'))).toBe(false);
  });

  it('PreBook: el de paquete trae su señal; el de cargos los declara; NR no es reembolsable', async () => {
    const { adapter, packOf } = await searched();
    const pkg = packOf('PKG');
    expect((await adapter.prebookWithContext(c1(pkg.ctx, pkg.pack), CTX)).result.signals).toEqual([
      'PACKAGE_WITH_FLIGHT_ONLY',
    ]);
    const cargo = packOf('CARGO');
    const conCargo = await adapter.prebookWithContext(c1(cargo.ctx, cargo.pack), CTX);
    expect(conCargo.result.roompack.atPropertyCharges).toHaveLength(1);
    const nr = packOf('NR');
    const noReemb = await adapter.prebookWithContext(c1(nr.ctx, nr.pack), CTX);
    expect(noReemb.result.roompack.cancellation.status).toBe('non_refundable');
  });

  it('C2: SUBE sube un 5 %, BAJA baja un 5 %, OK no cambia', async () => {
    const { adapter, packOf } = await searched();
    const c2 = async (rate: string) => {
      const { ctx, pack } = packOf(rate);
      const first = await adapter.prebookWithContext(c1(ctx, pack), CTX);
      return adapter.prebookWithContext(
        {
          ...c1(ctx, pack),
          baseline: {
            stage: 'C2',
            accepted: {
              totalText: first.pack.totalText,
              roompack: first.result.roompack,
              signals: first.result.signals,
              rateConditionsHash: first.rateConditionsHash,
            },
          },
        },
        CTX,
      );
    };
    expect((await c2('SUBE')).comparison.outcome).toBe('INCREASED');
    expect((await c2('BAJA')).comparison.outcome).toBe('DECREASED');
    expect((await c2('OK')).comparison.outcome).toBe('UNCHANGED');
  });

  it('huéspedes con las reglas de TBO: números y duplicados no pasan', () => {
    const adapter = new FakeHotelsAdapter(ACCOUNT, new FakeHotelBookings());
    const occupancy = [{ adults: 2, childrenAges: [] }];
    expect(adapter.checkBookingGuests(guests('Pérez'), occupancy).ok).toBe(true);
    const numero = adapter.checkBookingGuests(guests('Perez2'), occupancy);
    expect(numero.ok).toBe(false);
    const dup = adapter.checkBookingGuests(
      [
        {
          guests: [
            { paxType: 'ADT', title: 'Mr', firstName: 'Ana', lastName: 'Ruiz' },
            { paxType: 'ADT', title: 'Mr', firstName: 'ANA', lastName: 'ruiz' },
          ],
        },
      ],
      occupancy,
    );
    expect(dup.ok ? [] : dup.issues).toContain('rooms.0.guests.1:duplicate_guest');
  });

  it('Book por apellido: confirmada, pendiente que la lectura confirma, rechazo e incierto', async () => {
    const adapter = new FakeHotelsAdapter(ACCOUNT, new FakeHotelBookings());
    const book = (lastName: string) =>
      adapter.bookWithContext(
        {
          offerRef: 'FKH-FK-1-OK-abc',
          totalText: '750000.00',
          bookingReference: adapter.newBookingReference(),
          searchSentAt: Date.now(),
          occupancy: [{ adults: 2, childrenAges: [] }],
          rooms: guests(lastName),
          contact: { email: 'a@b.co', phone: { countryCode: '+57', number: '3001234567' } },
        },
        CTX,
      );
    const ok = await book('Ruiz');
    expect(ok.result.outcome).toBe('CONFIRMED');
    const pendiente = await book('Pendiente');
    expect(pendiente.result.outcome).toBe('PENDING');
    const leida = await adapter.getBookingByClientReference(
      pendiente.result.bookingReference!,
      CTX,
    );
    expect(leida.status).toBe('CONFIRMED');

    const rechazo = await book('Rechazo').catch((e: unknown) => e);
    expect(adapter.bookFailureOf(rechazo)).toMatchObject({ outcome: 'FAILED', dispatched: true });
    const incierto = await book('Incierto').catch((e: unknown) => e);
    expect(adapter.bookFailureOf(incierto)).toMatchObject({ outcome: 'UNCERTAIN' });

    const cancel = await adapter.cancelBooking(
      { providerBookingId: ok.result.providerBookingId! },
      CTX,
    );
    expect(cancel.success).toBe(true);
    expect((await adapter.getBooking(ok.result.providerBookingId!, CTX)).status).toBe('CANCELLED');
  });

  it('una referencia que no es del falso no se revalida', async () => {
    const adapter = new FakeHotelsAdapter(ACCOUNT, new FakeHotelBookings());
    await expect(
      adapter.prebookWithContext(
        {
          ...c1(
            { hotelId: 'FK-1', offerRef: 'otra', totalText: '1.00' },
            { price: { total: { amountMinor: 100, currency: 'COP' } } },
          ),
        },
        CTX,
      ),
    ).rejects.toThrow(/missing-choice/);
  });
});

describe('FakeHotelsFactory', () => {
  const owner = '22222222-2222-4222-8222-222222222222';
  const accounts: FakeHotelAccounts = {
    forTenant: (tenantId) =>
      Promise.resolve(
        tenantId === 'sin-cuenta'
          ? undefined
          : { id: ACCOUNT.accountId, ownerTenantId: owner, updatedAt: new Date(ACCOUNT.updatedAt) },
      ),
    forOrder: () => Promise.resolve(undefined),
  };

  it('hereda la cuenta del consolidador y conserva la huella de la fila', async () => {
    const factory = new FakeHotelsFactory(accounts);
    const r = await factory.resolveForTenant(CTX.tenantId);
    expect(r.credentialSource).toBe('inherited');
    expect(r.accountOwnerTenantId).toBe(owner);
    expect((r.adapter as FakeHotelsAdapter).searchAccount).toEqual(ACCOUNT);
    expect((await factory.resolveForTenant(owner)).credentialSource).toBe('own');
  });

  it('sin cuenta en la red, ni orden, no resuelve', async () => {
    const factory = new FakeHotelsFactory(accounts);
    await expect(factory.resolveForTenant('sin-cuenta')).rejects.toThrow(/cuenta activa/);
    await expect(factory.resolveForOrder(CTX.tenantId, 'x')).rejects.toThrow(/cuenta activa/);
  });

  it('una reserva hecha con un adapter se lee con el de la orden', async () => {
    const factory = new FakeHotelsFactory({
      ...accounts,
      forOrder: () =>
        Promise.resolve({ id: ACCOUNT.accountId, ownerTenantId: owner, updatedAt: new Date(0) }),
    });
    const venta = (await factory.resolveForTenant(CTX.tenantId)).adapter as FakeHotelsAdapter;
    const b = await venta.book(
      {
        offer: { name: 'fake-hotels', offerRef: 'FKH-FK-1-OK-abc' },
        bookingReference: 'FKR1',
        rooms: guests('Ruiz'),
        contact: { email: 'a@b.co', phone: { countryCode: '+57', number: '3001234567' } },
        payment: { kind: 'agency-credit' },
      },
      CTX,
    );
    const post = (await factory.resolveForOrder(CTX.tenantId, 'o')).adapter;
    expect((await post.getBooking(b.providerBookingId!, CTX)).found).toBe(true);
  });

  it('el stack E2E lo enciende; producción y CERT no tienen la variable', () => {
    const compose = readFileSync(
      join(__dirname, '..', '..', '..', 'web-b2b', 'e2e', 'docker-compose.e2e.yml'),
      'utf8',
    );
    expect(compose).toMatch(/FAKE_PROVIDERS: '1'/);
    const seed = readFileSync(
      join(__dirname, '..', '..', '..', 'web-b2b', 'e2e', 'env', 'seed.sql'),
      'utf8',
    );
    for (const h of FAKE_HOTELS) expect(seed).toContain(`'${h.hotelId}', 'MDE', 'CO', '${h.name}'`);
    expect(seed).toContain(
      `'fake-hotels', 'CTG', 'CO', 'Cartagena', 'cartagena', ${FAKE_FILLER_COUNT}`,
    );
    expect(seed).toContain(`generate_series(0, ${FAKE_FILLER_COUNT - 1})`);
  });

  it('HOT-07: cada tarifa de la búsqueda vence a los 27 minutos, como TBO', async () => {
    const found = await new FakeHotelsAdapter(
      ACCOUNT,
      new FakeHotelBookings(),
    ).searchAvailabilityWithContext(criteria(), CTX);
    for (const pack of found.offers.flatMap((o) => o.roompacks)) {
      expect(Date.parse(pack.expiresAt!) - found.searchSentAt).toBe(27 * 60_000);
    }
  });

  it('HOT-06: Cartagena tiene más hoteles que un tramo, con precios distintos', async () => {
    expect(FAKE_FILLER_HOTELS.length).toBeGreaterThan(100);
    const adapter = new FakeHotelsAdapter(ACCOUNT, new FakeHotelBookings());
    const found = await adapter.searchAvailabilityWithContext(
      criteria({ hotelIds: FAKE_FILLER_HOTELS.slice(0, 3).map((h) => h.hotelId) }),
      CTX,
    );
    const totals = found.offers.map((o) => o.roompacks[0]!.price.total.amountMinor);
    expect(totals).toHaveLength(3);
    expect(totals[0]).toBeLessThan(totals[2]!);
    expect(totals[1]).toBeGreaterThan(totals[2]!);
  });
});

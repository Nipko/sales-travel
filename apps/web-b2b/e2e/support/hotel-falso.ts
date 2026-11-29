import { expect } from '@playwright/test';
import { como } from '../api/support/cliente';
import { fechaEn } from './venta';

/** Una reserva confirmada de FK-1 (estable, reembolsable) del vendedor A, hecha por HTTP. */
export async function reservaDeHotelFalso(lastName = 'Postventa'): Promise<string> {
  const api = await como('vendedorA');
  const dia = (n: number) => fechaEn(n).toISOString().slice(0, 10);
  const b = await api.post<{
    hotels: {
      roompacks: { provider: { name: string; offerRef: string; raw?: { searchId?: string } } }[];
    }[];
  }>('/hotels/availability', {
    destinationId: 'fake-hotels:MDE',
    checkinDate: dia(60),
    checkoutDate: dia(62),
    currency: 'COP',
    rooms: [{ adults: 2, childrenAges: [] }],
  });
  expect(b.status, b.text.slice(0, 200)).toBeLessThan(300);
  const pack = b.body.hotels
    .flatMap((h) => h.roompacks)
    .find((p) => p.provider.offerRef.includes('-OK-'))!;
  const p = await api.post<{
    prebookRef: string;
    roompack: {
      price: { total: { amountMinor: number; currency: string } };
      pricing?: { finalMinor: number };
    };
  }>('/hotels/prebook', {
    providerCode: 'fake-hotels',
    searchId: pack.provider.raw?.searchId,
    offerRef: pack.provider.offerRef,
  });
  expect(p.status, p.text.slice(0, 200)).toBeLessThan(300);
  const r = await api.pedir<{ orderId: string; status: string }>('POST', '/hotels/book', {
    body: {
      providerCode: 'fake-hotels',
      prebookRef: p.body.prebookRef,
      acceptedTotal: {
        amountMinor: p.body.roompack.pricing?.finalMinor ?? p.body.roompack.price.total.amountMinor,
        currency: p.body.roompack.price.total.currency,
      },
      rooms: [
        {
          guests: [
            { paxType: 'ADT', title: 'Mr', firstName: 'Ana', lastName },
            { paxType: 'ADT', title: 'Mrs', firstName: 'Luz', lastName },
          ],
        },
      ],
      contact: {
        email: 'huesped-qa40@e2e.test',
        phone: { countryCode: '+57', number: '3001234567' },
      },
    },
    headers: { 'idempotency-key': crypto.randomUUID() },
  });
  expect(r.status, r.text.slice(0, 200)).toBe(201);
  return r.body.orderId;
}

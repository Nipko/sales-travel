import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import type { Api } from '../api/support/cliente';

const dentroDe = (dias: number) =>
  new Date(Date.now() + dias * 86_400_000).toISOString().slice(0, 10);

export const criterioVueloFalso = () => ({
  origin: 'BOG',
  destination: 'MDE',
  departureDate: dentroDe(55),
  paxCount: { adults: 1, children: 0, infants: 0 },
  currency: 'COP',
});

export interface OfertaFalsa {
  provider: { name: string; offerRef: string };
}

/** Reserva el vuelo falso «FIJO» por HTTP; el apellido elige el desenlace (RECHAZO, …). */
export async function reservaDeVueloFalso(api: Api, surname: string): Promise<string | undefined> {
  const searchCriteria = criterioVueloFalso();
  const s = await api.post<{ offers: OfertaFalsa[] }>('/search/flights', searchCriteria);
  expect(s.status, s.text.slice(0, 200)).toBeLessThan(300);
  const offer = s.body.offers.find(
    (o) => o.provider.name === 'fake-flights' && o.provider.offerRef.startsWith('FAKE-FIJO'),
  );
  const r = await api.pedir<{ order?: { id: string } }>('POST', '/orders', {
    body: {
      offer,
      searchCriteria,
      passengers: [
        {
          paxId: 'ADT_1',
          paxType: 'ADT',
          givenName: 'Prueba',
          surname,
          birthdate: '1990-05-15',
          gender: 'F',
          citizenshipCountryCode: 'CO',
          identityDoc: { type: 'CC', number: '1020304050', issuingCountryCode: 'CO' },
        },
      ],
      contactInfo: { email: `qa41-hoy-${randomUUID().slice(0, 8)}@e2e.test`, phone: '3001234567' },
    },
    headers: { 'idempotency-key': randomUUID() },
  });
  return r.body.order?.id;
}

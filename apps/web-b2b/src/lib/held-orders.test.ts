import { describe, expect, it } from 'vitest';
import { heldOrdersOf, passengerNames } from './held-orders';

describe('heldOrdersOf — las reservas con saldo retenido', () => {
  it('sólo las pendientes de emisión con saldo retenido, con monto entero y moneda', () => {
    const held = heldOrdersOf({
      orders: [
        {
          id: 'o1',
          status: 'pending',
          walletHold: 'held',
          orderNumber: 1042,
          totalAmount: 250_000,
          currency: 'USD',
          provider: 'latam-ndc',
          searchCriteria: { vertical: 'flights' },
          passengers: [{ firstName: 'Ana', lastName: 'Pérez' }],
        },
        { id: 'o2', status: 'confirmed', walletHold: 'held', totalAmount: 1, currency: 'USD' },
        { id: 'o3', status: 'pending', walletHold: 'held', totalAmount: 1.5, currency: 'USD' },
      ],
    });
    expect(held).toEqual([
      {
        id: 'o1',
        orderNumber: 1042,
        totalAmountMinor: 250_000,
        currency: 'USD',
        provider: 'latam-ndc',
        searchCriteria: { vertical: 'flights' },
        passengerNames: 'Ana Pérez',
      },
    ]);
  });

  it('una pendiente sin retención abierta (cuenta propia, exenta, cobrada) no se ofrece', () => {
    const base = { status: 'pending', totalAmount: 1_000, currency: 'USD' };
    expect(
      heldOrdersOf({
        orders: [
          { ...base, id: 'byoc', walletHold: null },
          { ...base, id: 'sin-dato' },
          { ...base, id: 'cobrada', walletHold: 'captured' },
        ],
      }),
    ).toEqual([]);
  });

  it('sin listado, nada', () => {
    expect(heldOrdersOf(null)).toEqual([]);
    expect(heldOrdersOf({ orders: 'x' })).toEqual([]);
  });
});

describe('passengerNames', () => {
  it('lee el JSON guardado como texto y omite los vacíos', () => {
    expect(passengerNames(JSON.stringify([{ firstName: 'Ana', lastName: 'Pérez' }, {}]))).toBe(
      'Ana Pérez',
    );
  });

  it('QA-H-73: los pasajeros de vuelos (givenName/surname) también tienen nombre', () => {
    expect(
      passengerNames([
        { paxId: 'ADT_1', givenName: 'Prueba', surname: 'Liberar' },
        { givenName: 'Luz', surname: 'Pérez' },
      ]),
    ).toBe('Prueba Liberar, Luz Pérez');
  });

  it('sin nombres legibles, "Pasajeros"', () => {
    expect(passengerNames('{roto')).toBe('Pasajeros');
    expect(passengerNames(undefined)).toBe('Pasajeros');
    expect(passengerNames([])).toBe('Pasajeros');
  });
});

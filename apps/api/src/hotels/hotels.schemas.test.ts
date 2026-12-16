import { z } from '@sales-travel/validation';
import { describe, expect, it } from 'vitest';
import { HOTEL_CONTENT_BATCH_MAX_HOTELS } from './hotel-content.service.js';
import { PROVIDER_DESTINATION_INVALID } from './hotel-destination.js';
import {
  BookSchema,
  CancelBodySchema,
  CommissionBodySchema,
  GUEST_NATIONALITY_INVALID,
  HotelAvailabilityInputSchema,
  HotelAvailabilityMoreBodySchema,
  HotelContentBatchBodySchema,
  HotelDetailInputSchema,
  HotelPrebookBodySchema,
  HotelSuggestQuerySchema,
  PLATFORM_OCCUPANCY_LIMITS,
  PaymentOptionsQuerySchema,
  PrebookSchema,
  RecoveryBodySchema,
  RoomDistributionSchema,
  SpecialRequestBodySchema,
  isNeutralHotelPrebook,
  HotelBookInputSchema,
} from './hotels.schemas.js';

/**
 * Bordes de los esquemas de `/hotels/*` (PR-0.1).
 *
 * Son la única validación entre el browser y los proveedores: lo que pasa acá sale a alguno. Los
 * límites de ocupación (1-8 habitaciones, 1-8 adultos, hasta 6 niños de 0 a 17 años) son los de
 * la plataforma; desde PR-0.5 cada proveedor declara los suyos, más estrechos, y queda fuera de
 * la búsqueda con motivo (`hotel-search.aggregate.test.ts`). Lo que PR-0.5 cambió está marcado.
 */

const busqueda = {
  checkinDate: '2026-11-10',
  checkoutDate: '2026-11-13',
  rooms: [{ adults: 2, childrenAges: [7] }],
  destinationId: 2345,
};

function habitaciones(n: number) {
  return Array.from({ length: n }, () => ({ adults: 1 }));
}

function mensajesDe(r: { success: boolean; error?: { issues: { message: string }[] } }) {
  return r.error?.issues.map((i) => i.message) ?? [];
}

describe('PLATFORM_OCCUPANCY_LIMITS', () => {
  it('son los topes que aplica el borde', () => {
    expect(PLATFORM_OCCUPANCY_LIMITS).toEqual({
      maxRooms: 8,
      maxAdultsPerRoom: 8,
      maxChildrenPerRoom: 6,
      maxChildAge: 17,
    });
  });
});

describe('RoomDistributionSchema — ocupación de una habitación', () => {
  it.each([1, 8])('%i adultos pasa', (adults) => {
    expect(RoomDistributionSchema.safeParse({ adults }).success).toBe(true);
  });

  it.each([0, 9, 1.5])('%s adultos no pasa', (adults) => {
    expect(RoomDistributionSchema.safeParse({ adults }).success).toBe(false);
  });

  it('sin niños, `childrenAges` queda en []', () => {
    expect(RoomDistributionSchema.parse({ adults: 2 })).toEqual({ adults: 2, childrenAges: [] });
  });

  it('hasta 6 niños', () => {
    const seis = [1, 2, 3, 4, 5, 6];
    expect(RoomDistributionSchema.safeParse({ adults: 2, childrenAges: seis }).success).toBe(true);
    expect(
      RoomDistributionSchema.safeParse({ adults: 2, childrenAges: [...seis, 7] }).success,
    ).toBe(false);
  });

  it.each([0, 17])('edad %i pasa', (edad) => {
    expect(RoomDistributionSchema.safeParse({ adults: 1, childrenAges: [edad] }).success).toBe(
      true,
    );
  });

  it.each([-1, 18, 3.5])('edad %s no pasa', (edad) => {
    expect(RoomDistributionSchema.safeParse({ adults: 1, childrenAges: [edad] }).success).toBe(
      false,
    );
  });
});

describe('HotelAvailabilityInputSchema', () => {
  it('el cuerpo que manda la web pasa', () => {
    expect(HotelAvailabilityInputSchema.safeParse(busqueda).success).toBe(true);
  });

  it.each([1, 8])('%i habitaciones pasa', (n) => {
    const r = HotelAvailabilityInputSchema.safeParse({ ...busqueda, rooms: habitaciones(n) });
    expect(r.success).toBe(true);
  });

  it.each([0, 9])('%i habitaciones no pasa', (n) => {
    const r = HotelAvailabilityInputSchema.safeParse({ ...busqueda, rooms: habitaciones(n) });
    expect(r.success).toBe(false);
  });

  it('sin destino ni IDs de hotel no pasa, y el error se cuelga de `destinationId`', () => {
    const { destinationId: _sinDestino, ...resto } = busqueda;
    const r = HotelAvailabilityInputSchema.safeParse(resto);

    expect(r.success).toBe(false);
    expect(r.error?.issues).toEqual([
      expect.objectContaining({
        path: ['destinationId'],
        message: 'Indica un destino o al menos un ID de hotel.',
      }),
    ]);
  });

  it('una lista de IDs vacía no reemplaza al destino', () => {
    const { destinationId: _sinDestino, ...resto } = busqueda;
    expect(HotelAvailabilityInputSchema.safeParse({ ...resto, hotelIds: [] }).success).toBe(false);
  });

  it('IDs de hotel sin destino pasa', () => {
    const { destinationId: _sinDestino, ...resto } = busqueda;
    expect(HotelAvailabilityInputSchema.safeParse({ ...resto, hotelIds: ['101'] }).success).toBe(
      true,
    );
  });

  it('hasta 100 IDs de hotel', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => String(i + 1));
    expect(
      HotelAvailabilityInputSchema.safeParse({ ...busqueda, hotelIds: ids(100) }).success,
    ).toBe(true);
    expect(
      HotelAvailabilityInputSchema.safeParse({ ...busqueda, hotelIds: ids(101) }).success,
    ).toBe(false);
  });

  it('un ID de hotel vacío no pasa', () => {
    expect(HotelAvailabilityInputSchema.safeParse({ ...busqueda, hotelIds: [''] }).success).toBe(
      false,
    );
  });

  it('el destino se coacciona desde texto', () => {
    const r = HotelAvailabilityInputSchema.parse({ ...busqueda, destinationId: '2345' });
    expect(r.destinationId).toBe(2345);
  });

  it.each([0, -5, 1.5, 'abc'])('destino %s no pasa', (destinationId) => {
    expect(HotelAvailabilityInputSchema.safeParse({ ...busqueda, destinationId }).success).toBe(
      false,
    );
  });

  it.each([0, -5, 1.5, 'abc', null, ''])(
    'destino %s: el mismo error que antes de aceptar ciudades de proveedor',
    (destinationId) => {
      const antes = z
        .object({ destinationId: z.coerce.number().int().positive().optional() })
        .safeParse({ destinationId });
      const ahora = HotelAvailabilityInputSchema.safeParse({ ...busqueda, destinationId });

      const deDestino = (issues: readonly z.ZodIssue[] | undefined) =>
        (issues ?? []).filter((i) => i.path[0] === 'destinationId');
      expect(deDestino(ahora.error?.issues)).toEqual(deDestino(antes.error?.issues));
      expect(deDestino(ahora.error?.issues)).not.toEqual([]);
    },
  );

  it('una ciudad del catálogo local de un proveedor pasa tal cual (docs/tbo/05 §8.5)', () => {
    expect(
      HotelAvailabilityInputSchema.parse({ ...busqueda, destinationId: 'tbo-hotels:150184' })
        .destinationId,
    ).toBe('tbo-hotels:150184');
    expect(
      HotelAvailabilityInputSchema.parse({ ...busqueda, destinationId: ' tbo-hotels:150184 ' })
        .destinationId,
    ).toBe('tbo-hotels:150184');
  });

  it.each(['TBO:150184', 'tbo-hotels:', 'tbo-hotels:15 01', 'tbo-hotels:1:2', ':150184'])(
    'destino de proveedor %s no pasa, con un mensaje que lo dice',
    (destinationId) => {
      const r = HotelAvailabilityInputSchema.safeParse({ ...busqueda, destinationId });
      expect(r.success).toBe(false);
      expect(r.error?.issues).toEqual([
        expect.objectContaining({ path: ['destinationId'], message: PROVIDER_DESTINATION_INVALID }),
      ]);
    },
  );

  it.each(['2026-1-10', '10/11/2026', '2026-11-10T00:00:00Z'])(
    'fecha %s no pasa: se exige YYYY-MM-DD',
    (checkinDate) => {
      const r = HotelAvailabilityInputSchema.safeParse({ ...busqueda, checkinDate });
      expect(r.success).toBe(false);
      expect(mensajesDe(r)).toContain('fecha esperada YYYY-MM-DD');
    },
  );

  it('QA-M-03: la fecha tiene que existir; el orden de las fechas no lo valida el esquema', () => {
    // Una sola definición de fecha (packages/validation): un mes 13 ya no pasa.
    const r = HotelAvailabilityInputSchema.safeParse({ ...busqueda, checkinDate: '2026-13-45' });
    expect(r.success).toBe(false);
    expect(mensajesDe(r)).toContain('esa fecha no existe');
    // Discutible y sin cambios: el orden lo valida la web antes de llamar (`hoteles/actions.ts`).
    expect(
      HotelAvailabilityInputSchema.safeParse({
        ...busqueda,
        checkinDate: '2026-11-13',
        checkoutDate: '2026-11-10',
      }).success,
    ).toBe(true);
  });

  it('PR-0.5: la moneda de VENTA se normaliza a mayúsculas; el país del punto de venta, no', () => {
    // La puerta de moneda compara contra la moneda de cada tarifa, que llega en mayúsculas: un
    // `cop` sin normalizar las descartaría todas. El país sigue yendo tal cual al proveedor.
    const r = HotelAvailabilityInputSchema.parse({
      ...busqueda,
      currency: ' cop ',
      countryCode: 'co',
    });
    expect(r.currency).toBe('COP');
    expect(r.countryCode).toBe('co');
    expect(HotelAvailabilityInputSchema.safeParse({ ...busqueda, currency: 'C0P' }).success).toBe(
      false,
    );
    expect(HotelAvailabilityInputSchema.safeParse({ ...busqueda, currency: 'CO' }).success).toBe(
      false,
    );
    expect(
      HotelAvailabilityInputSchema.safeParse({ ...busqueda, countryCode: 'COL' }).success,
    ).toBe(false);
  });

  it('idioma sólo EN, ES o PT, en mayúsculas', () => {
    expect(HotelAvailabilityInputSchema.safeParse({ ...busqueda, language: 'ES' }).success).toBe(
      true,
    );
    expect(HotelAvailabilityInputSchema.safeParse({ ...busqueda, language: 'es' }).success).toBe(
      false,
    );
    expect(HotelAvailabilityInputSchema.safeParse({ ...busqueda, language: 'FR' }).success).toBe(
      false,
    );
  });

  it('PR-0.5: el TTL ya no es parte del borde: se descarta como cualquier clave desconocida', () => {
    // Era un parámetro de Despegar que la web nunca mandó y que el contrato neutral no tiene.
    const r = HotelAvailabilityInputSchema.parse({ ...busqueda, ttl: 30 });
    expect(r).not.toHaveProperty('ttl');
  });

  it('PR-0.5: nacionalidad del huésped principal, ISO alfa-2, normalizada a mayúsculas', () => {
    const r = HotelAvailabilityInputSchema.parse({ ...busqueda, guestNationality: 'ar' });
    expect(r.guestNationality).toBe('AR');
    expect(HotelAvailabilityInputSchema.parse(busqueda)).not.toHaveProperty('guestNationality');
  });
});

describe('guestNationality — nacionalidad del pasajero principal (RF-06, PR-2.4)', () => {
  function nacionalidad(valor: unknown) {
    return HotelAvailabilityInputSchema.safeParse({ ...busqueda, guestNationality: valor });
  }

  it("RF-06 CA 2: el alfa-3 del CRM se convierte: 'COL' → 'CO'", () => {
    expect(nacionalidad('COL').data?.guestNationality).toBe('CO');
  });

  it('PR-2.4 cambia PR-0.5: un alfa-3 ya no se rechaza, se convierte', () => {
    expect(nacionalidad('ARG').data?.guestNationality).toBe('AR');
    expect(nacionalidad(' ven ').data?.guestNationality).toBe('VE');
  });

  it.each(['Colombia', 'colombiano', 'XX', 'XKX', 'C0', '12', 'COLO', 'ß'])(
    'RF-06 CA 2: "%s" no convierte, no se envía y se le pide al vendedor',
    (valor) => {
      const r = nacionalidad(valor);
      expect(r.success).toBe(false);
      expect(r.error?.issues).toEqual([
        expect.objectContaining({ path: ['guestNationality'], message: GUEST_NATIONALITY_INVALID }),
      ]);
    },
  );

  it('el mensaje le dice al vendedor qué escribir y no repite lo que escribió', () => {
    expect(GUEST_NATIONALITY_INVALID).toContain('CO o COL');
    expect(nacionalidad('colombiano').error?.message).not.toContain('colombiano');
  });

  it.each(['', '   '])(
    'vacía ("%s") cuenta como ausente: el proveedor que la exige queda fuera',
    (valor) => {
      const r = nacionalidad(valor);
      expect(r.success).toBe(true);
      expect(r.data?.guestNationality).toBeUndefined();
    },
  );

  it('un valor que no es texto no pasa', () => {
    expect(nacionalidad(57).success).toBe(false);
  });

  it('el país del punto de venta no se convierte en nacionalidad', () => {
    const r = HotelAvailabilityInputSchema.parse({ ...busqueda, countryCode: 'CO' });
    expect(r.guestNationality).toBeUndefined();
  });

  it('el detalle aplica la misma regla', () => {
    const detalle = {
      hotelId: '101',
      checkinDate: '2026-11-10',
      checkoutDate: '2026-11-13',
      rooms: [{ adults: 2 }],
    };
    expect(
      HotelDetailInputSchema.parse({ ...detalle, guestNationality: 'per' }).guestNationality,
    ).toBe('PE');
    expect(HotelDetailInputSchema.safeParse({ ...detalle, guestNationality: 'Perú' }).success).toBe(
      false,
    );
  });
});

describe('HotelDetailInputSchema', () => {
  const detalle = {
    hotelId: '101',
    checkinDate: '2026-11-10',
    checkoutDate: '2026-11-13',
    rooms: [{ adults: 2 }],
  };

  it('pasa con hotel, fechas y habitaciones', () => {
    expect(HotelDetailInputSchema.parse(detalle)).toEqual({
      ...detalle,
      rooms: [{ adults: 2, childrenAges: [] }],
    });
  });

  it('el hotel es obligatorio', () => {
    expect(HotelDetailInputSchema.safeParse({ ...detalle, hotelId: '' }).success).toBe(false);
  });

  it('PR-0.5: el proveedor, si se nombra, es un código del registry', () => {
    expect(HotelDetailInputSchema.parse({ ...detalle, provider: 'despegar-hotels' }).provider).toBe(
      'despegar-hotels',
    );
    expect(
      HotelDetailInputSchema.safeParse({ ...detalle, provider: 'Despegar Hotels' }).success,
    ).toBe(false);
  });

  it('PR-0.5: moneda y nacionalidad normalizadas como en la búsqueda', () => {
    const r = HotelDetailInputSchema.parse({ ...detalle, currency: 'brl', guestNationality: 'pe' });
    expect(r.currency).toBe('BRL');
    expect(r.guestNationality).toBe('PE');
  });

  it('mismos límites de habitaciones que la búsqueda', () => {
    expect(HotelDetailInputSchema.safeParse({ ...detalle, rooms: habitaciones(8) }).success).toBe(
      true,
    );
    expect(HotelDetailInputSchema.safeParse({ ...detalle, rooms: habitaciones(9) }).success).toBe(
      false,
    );
    expect(HotelDetailInputSchema.safeParse({ ...detalle, rooms: [] }).success).toBe(false);
  });
});

describe('HotelSuggestQuerySchema', () => {
  it('texto de 1 a 120 caracteres', () => {
    expect(HotelSuggestQuerySchema.safeParse({ q: 'b' }).success).toBe(true);
    expect(HotelSuggestQuerySchema.safeParse({ q: '' }).success).toBe(false);
    expect(HotelSuggestQuerySchema.safeParse({ q: 'x'.repeat(121) }).success).toBe(false);
  });
});

describe('PrebookSchema', () => {
  it('idioma en minúsculas (al revés que la búsqueda)', () => {
    expect(PrebookSchema.safeParse({ choiceId: 'CH-1', lang: 'es' }).success).toBe(true);
    expect(PrebookSchema.safeParse({ choiceId: 'CH-1', lang: 'ES' }).success).toBe(false);
  });

  it('`include` sólo admite las tres secciones de Despegar', () => {
    expect(
      PrebookSchema.safeParse({
        choiceId: 'CH-1',
        include: ['EXCHANGE_POLICIES', 'IMPORTANT_DATA', 'HINTS'],
      }).success,
    ).toBe(true);
    expect(PrebookSchema.safeParse({ choiceId: 'CH-1', include: ['OTHER'] }).success).toBe(false);
  });

  it('sin `choiceId` no pasa', () => {
    expect(PrebookSchema.safeParse({}).success).toBe(false);
  });
});

describe('HotelPrebookBodySchema (PR-4.5): el cuerpo neutral o el de Despegar', () => {
  const NEUTRAL = {
    providerCode: 'tbo-hotels',
    searchId: '6110a41c-558c-405c-a0d3-6bdd3e131146',
    offerRef: '1120548!TB!4!TB!6110a41c-558c-405c-a0d3-6bdd3e131146',
  };

  it('el neutral es proveedor, búsqueda y tarifa; lo que venga de más se descarta (RF-08 CA-4)', () => {
    const parsed = HotelPrebookBodySchema.parse({
      ...NEUTRAL,
      rooms: [{ adults: 1, childrenAges: [] }],
      totalText: '1.00',
      guestNationality: 'AR',
    });

    expect(parsed).toEqual(NEUTRAL);
    expect(isNeutralHotelPrebook(parsed)).toBe(true);
  });

  it('el de Despegar pasa como siempre y no es el neutral', () => {
    const parsed = HotelPrebookBodySchema.parse({ choiceId: 'CH-1', lang: 'es' });

    expect(parsed).toEqual({ choiceId: 'CH-1', lang: 'es' });
    expect(isNeutralHotelPrebook(parsed)).toBe(false);
  });

  it.each([
    ['vacío', {}],
    ['neutral sin búsqueda', { providerCode: 'tbo-hotels', offerRef: 'x' }],
    ['un código de proveedor que no es del registry', { ...NEUTRAL, providerCode: 'TBO Hoteles' }],
    ['un id de búsqueda con comodines', { ...NEUTRAL, searchId: 'hotels:*' }],
  ])('%s no pasa', (_caso, cuerpo) => {
    expect(HotelPrebookBodySchema.safeParse(cuerpo).success).toBe(false);
  });

  it('D-TBO-08 A: un 400 sigue nombrando el campo que falta, en el cuerpo de Despegar y en el neutral', () => {
    const rutas = (body: unknown): string[] => {
      const parsed = HotelPrebookBodySchema.safeParse(body);
      return parsed.success ? [] : parsed.error.issues.map((i) => i.path.join('.'));
    };

    // Con `z.union` salían como un único `(general): Invalid input`.
    expect(rutas({})).toEqual(['choiceId']);
    expect(rutas({ choiceId: 'CH-1', lang: 'ES' })).toEqual(['lang']);
    expect(rutas({ providerCode: 'tbo-hotels', offerRef: 'x' })).toEqual(['searchId']);
    expect(rutas({ choiceId: '', providerCode: 'tbo-hotels' })).toEqual(['choiceId']);
    expect(rutas(null)).toEqual(['']);
    expect(rutas('texto')).toEqual(['']);
  });
});

describe('PaymentOptionsQuerySchema', () => {
  it('los números del query string se coaccionan', () => {
    expect(PaymentOptionsQuerySchema.parse({ prebookId: 'PB-1', inputPoints: '10' })).toEqual({
      prebookId: 'PB-1',
      inputPoints: 10,
    });
  });

  it('`includeHints=false` en el query string llega como `true`', () => {
    // Discutible: `z.coerce.boolean()` convierte cualquier texto no vacío en `true`. Queda fijado
    // para que el arreglo sea una decisión visible.
    expect(PaymentOptionsQuerySchema.parse({ prebookId: 'PB-1', includeHints: 'false' })).toEqual({
      prebookId: 'PB-1',
      includeHints: true,
    });
  });

  it('puntos negativos no pasan', () => {
    expect(
      PaymentOptionsQuerySchema.safeParse({ prebookId: 'PB-1', inputPoints: -1 }).success,
    ).toBe(false);
  });
});

describe('BookSchema', () => {
  const reserva = {
    prebookId: 'PB-0001',
    externalBookingReference: 'ISO-0001',
    contact: { email: 'reservas@agencia.example' },
    travelers: [{ referenceId: '1', firstName: 'Ana', lastName: 'Prueba' }],
    payment: {
      optionType: 'ONE_CARD',
      units: [{ planId: 'PL-1', secureToken: 'tok_hosted' }],
      invoices: [
        {
          fiscalStatus: 'PERSONA_FISICA',
          fiscalIdentification: { type: 'CC', number: '123' },
        },
      ],
    },
  };

  it('la reserva mínima pasa', () => {
    expect(BookSchema.safeParse(reserva).success).toBe(true);
  });

  it('cuenta corriente: sin plan ni token, pero con facturas', () => {
    const cuenta = {
      ...reserva,
      payment: { optionType: 'CURRENT_ACCOUNT', invoices: reserva.payment.invoices },
    };
    expect(BookSchema.safeParse(cuenta).success).toBe(true);
    const sinFactura = { ...reserva, payment: { optionType: 'CURRENT_ACCOUNT' } };
    const r = BookSchema.safeParse(sinFactura);
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path.join('.'))).toContain('payment.invoices');
  });

  it('diferido: con plan y sin facturas; sin plan no pasa', () => {
    const diferido = {
      ...reserva,
      payment: { optionType: 'DEFERRED', units: [{ planId: 'PL-9' }] },
    };
    expect(BookSchema.safeParse(diferido).success).toBe(true);
    const sinPlan = { ...reserva, payment: { optionType: 'DEFERRED', units: [{}] } };
    expect(BookSchema.safeParse(sinPlan).success).toBe(false);
  });

  it('una forma de pago desconocida no pasa', () => {
    const otra = { ...reserva, payment: { ...reserva.payment, optionType: 'CASH' } };
    expect(BookSchema.safeParse(otra).success).toBe(false);
  });

  it('nombres que salen sólo con letras (con tildes y ñ) y espacios, como pide HotelDO', () => {
    const viajero = (firstName: string, lastName: string) => ({
      ...reserva,
      travelers: [{ referenceId: '1', firstName, lastName }],
    });
    expect(BookSchema.safeParse(viajero('María José', 'Muñoz Peña')).success).toBe(true);
    // Guion y apóstrofo se adaptan (H5): no se le rechazan al vendedor.
    const adaptado = BookSchema.safeParse(viajero('Ana-María', "O'Neil"));
    expect(adaptado.success && adaptado.data.travelers[0]).toMatchObject({
      firstName: 'Ana María',
      lastName: 'ONeil',
    });
    expect(BookSchema.safeParse(viajero('Ana2', 'Prueba')).success).toBe(false);
    expect(BookSchema.safeParse(viajero('Ана', 'Prueba')).success).toBe(false);
  });

  it('al menos un viajero y una unidad de pago', () => {
    expect(BookSchema.safeParse({ ...reserva, travelers: [] }).success).toBe(false);
    expect(
      BookSchema.safeParse({ ...reserva, payment: { ...reserva.payment, units: [] } }).success,
    ).toBe(false);
  });

  it('nombre hasta 28 caracteres y apellido hasta 29 (límites de Despegar)', () => {
    const viajero = (firstName: string, lastName: string) => ({
      ...reserva,
      travelers: [{ referenceId: '1', firstName, lastName }],
    });
    expect(BookSchema.safeParse(viajero('a'.repeat(28), 'b'.repeat(29))).success).toBe(true);
    expect(BookSchema.safeParse(viajero('a'.repeat(29), 'b')).success).toBe(false);
    expect(BookSchema.safeParse(viajero('a', 'b'.repeat(30))).success).toBe(false);
  });

  it('el email de contacto se valida', () => {
    expect(BookSchema.safeParse({ ...reserva, contact: { email: 'no-es-email' } }).success).toBe(
      false,
    );
  });

  it('la unidad de pago exige el token del checkout hosted', () => {
    const sinToken = { ...reserva, payment: { ...reserva.payment, units: [{ planId: 'PL-1' }] } };
    expect(BookSchema.safeParse(sinToken).success).toBe(false);
  });

  it('una clave con forma de tarjeta en la unidad de pago no sobrevive al esquema', () => {
    // PCI SAQ-A: el esquema descarta lo que no declara, así que un dato de tarjeta que llegue
    // del browser no viaja a Despegar.
    const conTarjeta = {
      ...reserva,
      payment: {
        ...reserva.payment,
        units: [{ planId: 'PL-1', secureToken: 'tok_hosted', cardNumber: '4111111111111111' }],
      },
    };
    const r = BookSchema.parse(conTarjeta);
    expect(r.payment.units[0]).toEqual({ planId: 'PL-1', secureToken: 'tok_hosted' });
  });

  it('`testCase` sólo admite el escenario de sandbox `pricejump`', () => {
    expect(BookSchema.safeParse({ ...reserva, testCase: 'pricejump' }).success).toBe(true);
    expect(BookSchema.safeParse({ ...reserva, testCase: 'otro' }).success).toBe(false);
  });
});

describe('CancelBodySchema', () => {
  it('el motivo es opcional', () => {
    expect(CancelBodySchema.parse({})).toEqual({});
  });

  it('sólo motivos del catálogo de Despegar', () => {
    expect(CancelBodySchema.safeParse({ reason: 'ILLNESS' }).success).toBe(true);
    expect(CancelBodySchema.safeParse({ reason: 'CAPRICHO' }).success).toBe(false);
  });
});

describe('RecoveryBodySchema', () => {
  it('al menos una confirmación', () => {
    const base = { messageType: 'PRICE_JUMP' };
    expect(
      RecoveryBodySchema.safeParse({ ...base, confirmations: [{ flavorId: 'H0', confirm: true }] })
        .success,
    ).toBe(true);
    expect(RecoveryBodySchema.safeParse({ ...base, confirmations: [] }).success).toBe(false);
  });
});

describe('HotelContentBatchBodySchema (fotos de los resultados por lote)', () => {
  const hotel = { providerCode: 'tbo-hotels', hotelId: '1010099' };

  it('idioma en minúsculas y español por defecto', () => {
    expect(HotelContentBatchBodySchema.parse({ hotels: [hotel] })).toEqual({
      lang: 'es',
      hotels: [hotel],
    });
    expect(HotelContentBatchBodySchema.parse({ lang: 'PT', hotels: [hotel] }).lang).toBe('pt');
  });

  it('de 1 a HOTEL_CONTENT_BATCH_MAX_HOTELS hoteles: más es un 400, no una consulta enorme', () => {
    expect(HotelContentBatchBodySchema.safeParse({ hotels: [] }).success).toBe(false);
    const muchos = Array.from({ length: HOTEL_CONTENT_BATCH_MAX_HOTELS + 1 }, (_, i) => ({
      providerCode: 'tbo-hotels',
      hotelId: String(i),
    }));
    expect(HotelContentBatchBodySchema.safeParse({ hotels: muchos }).success).toBe(false);
    expect(
      HotelContentBatchBodySchema.safeParse({
        hotels: muchos.slice(0, HOTEL_CONTENT_BATCH_MAX_HOTELS),
      }).success,
    ).toBe(true);
  });

  it('código de proveedor y de hotel con su forma; nada de más', () => {
    for (const body of [
      { hotels: [{ providerCode: 'TBO Hotels', hotelId: '1' }] },
      { hotels: [{ providerCode: 'tbo-hotels', hotelId: '../1' }] },
      { hotels: [{ ...hotel, url: 'https://evil.example' }] },
      { hotels: [hotel], extra: true },
      { hotels: [hotel], lang: 'fr' },
    ]) {
      expect(HotelContentBatchBodySchema.safeParse(body).success).toBe(false);
    }
  });
});

describe('HotelAvailabilityMoreBodySchema — el tramo siguiente (docs/tbo/02 §4.4)', () => {
  const SESION = '5b0e8d1c-2a4f-4c6e-9b7a-0d3e1f2a4b6c';

  it('sólo la búsqueda y el tramo', () => {
    expect(HotelAvailabilityMoreBodySchema.parse({ sessionId: SESION, page: 1 })).toEqual({
      sessionId: SESION,
      page: 1,
    });
  });

  it('nada de fechas, ocupación ni nacionalidad: las guardó el servidor con el primer tramo', () => {
    expect(
      HotelAvailabilityMoreBodySchema.safeParse({
        sessionId: SESION,
        page: 1,
        guestNationality: 'CO',
      }).success,
    ).toBe(false);
  });

  it.each([
    ['un id que no es un UUID', { sessionId: 'hotels:*', page: 1 }],
    ['el tramo 0, que es la búsqueda', { sessionId: SESION, page: 0 }],
    ['un tramo con decimales', { sessionId: SESION, page: 1.5 }],
    ['un tramo absurdo', { sessionId: SESION, page: 1_000 }],
    ['un tramo en texto', { sessionId: SESION, page: '1' }],
  ])('rechaza %s', (_caso, body) => {
    expect(HotelAvailabilityMoreBodySchema.safeParse(body).success).toBe(false);
  });
});

describe('RecoveryBodySchema', () => {
  it('salto de precio con confirmaciones; sin ellas no pasa', () => {
    expect(
      RecoveryBodySchema.safeParse({
        messageType: 'PRICE_JUMP',
        confirmations: [{ flavorId: 'H0', confirm: true }],
      }).success,
    ).toBe(true);
    const r = RecoveryBodySchema.safeParse({ messageType: 'PRICE_JUMP' });
    expect(r.error?.issues.map((i) => i.path.join('.'))).toEqual(['confirmations']);
  });

  it('reserva en espera de pago: sólo con la cuenta corriente', () => {
    expect(
      RecoveryBodySchema.safeParse({
        messageType: 'WAITING_PAYMENT_SELECTION',
        paymentType: 'CURRENT_ACCOUNT',
      }).success,
    ).toBe(true);
    const r = RecoveryBodySchema.safeParse({ messageType: 'WAITING_PAYMENT_SELECTION' });
    expect(r.error?.issues.map((i) => i.path.join('.'))).toEqual(['paymentType']);
    expect(
      RecoveryBodySchema.safeParse({
        messageType: 'WAITING_PAYMENT_SELECTION',
        paymentType: 'CREDIT_CARD',
      }).success,
    ).toBe(false);
  });
});

describe('CommissionBodySchema y SpecialRequestBodySchema', () => {
  it('la comisión es un número no negativo con su prebook', () => {
    expect(CommissionBodySchema.safeParse({ prebookId: 'PB', commission: 12.5 }).success).toBe(
      true,
    );
    expect(CommissionBodySchema.safeParse({ prebookId: 'PB', commission: -1 }).success).toBe(false);
  });

  it('el pedido especial es un código del catálogo', () => {
    expect(
      SpecialRequestBodySchema.safeParse({ code: 'LATE_CHECK_IN', value: '15:00' }).success,
    ).toBe(true);
    expect(SpecialRequestBodySchema.safeParse({ code: 'late check in' }).success).toBe(false);
  });
});

describe('BookSchema — pago diferido sin unidades', () => {
  it('sin unidades falta el plan', () => {
    const r = BookSchema.safeParse({
      prebookId: 'PB',
      externalBookingReference: 'X',
      contact: { email: 'a@b.co' },
      travelers: [{ referenceId: '0', firstName: 'Ana', lastName: 'Prueba' }],
      payment: { optionType: 'DEFERRED' },
    });
    expect(r.error?.issues.map((i) => i.path.join('.'))).toEqual(['payment.units']);
  });
});

describe('HotelBookInputSchema contacto (HOT-09)', () => {
  const reserva = (number: string, email = 'cliente@correo.co') => ({
    providerCode: 'tbo-hotels',
    prebookRef: '00000000-0000-4000-8000-000000000001',
    acceptedTotal: { amountMinor: 10000, currency: 'USD' },
    rooms: [{ guests: [{ paxType: 'ADT', title: 'Mr', firstName: 'Ana', lastName: 'Ruiz' }] }],
    contact: { email, phone: { countryCode: '+57', number } },
  });
  const rutas = (body: unknown) => {
    const r = HotelBookInputSchema.safeParse(body);
    return r.success ? [] : [...new Set(r.error.issues.map((i) => i.path.join('.')))];
  };

  it('el teléfono necesita al menos 4 dígitos, aunque el formato sea válido', () => {
    expect(rutas(reserva('----'))).toEqual(['contact.phone.number']);
    expect(rutas(reserva('1 2-3'))).toEqual(['contact.phone.number']);
    expect(rutas(reserva('300 123 4567'))).toEqual([]);
  });

  it('rechaza un correo inválido y un teléfono de 3 caracteres', () => {
    expect(rutas(reserva('123'))).toEqual(['contact.phone.number']);
    expect(rutas(reserva('3001234567', 'no-es-correo'))).toEqual(['contact.email']);
  });
});

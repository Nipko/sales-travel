import {
  OrderCreateDeclinedError,
  OrderCreateNotSentError,
  FlightSearchCriteriaSchema,
  type OrderCreateRequest,
} from '@sales-travel/domain';
import { describe, expect, it } from 'vitest';
import { gdsDocumentNumber, gdsName } from './booking/booking.request.builder';
import { mapCommitResult } from './booking/reservation.mapper';
import { catalogExpiry } from './shop/search.response.mapper';
import { buildBatchVoidRequest } from './ticketing/ticketing.request.builder';
import { BASE_CONFIG, fakeFetch, type FakeRoute } from './__fixtures__/fake-fetch';
import {
  PRICE_RESPONSE,
  SEARCH_ONE_WAY,
  SYSTEM_COMMUNICATION_ERROR,
  WORKBENCH_CREATED,
  reservation,
} from './__fixtures__/synthetic';
import {
  TravelportApiError,
  TravelportBusinessError,
  TravelportCancelOutcomeUnknownError,
  TravelportCredentialsMissingError,
  TravelportOperationNotSupportedError,
} from './errors';
import {
  TravelportFlightAdapter,
  type TravelportAdapterOptions,
} from './travelport-flight.adapter';

const TENANT = '00000000-0000-4000-8000-000000000001';
const ctx = { tenantId: TENANT, requestId: 'req-1' };
const NOW = () => new Date('2026-12-01T12:00:00Z');
const criteria = FlightSearchCriteriaSchema.parse({
  origin: 'BOG',
  destination: 'MIA',
  departureDate: '2026-12-15',
  paxCount: { adults: 1 },
  currency: 'USD',
});

function adapter(
  routes: FakeRoute[],
  opts: Partial<TravelportAdapterOptions> = {},
  cfg: Record<string, unknown> = {},
) {
  const fake = fakeFetch(routes);
  const a = new TravelportFlightAdapter(
    { ...BASE_CONFIG, ...cfg },
    { fetchImpl: fake.fetch, now: NOW, ...opts },
  );
  return { a, calls: fake.calls };
}

async function searchedOffer() {
  const { a } = adapter([
    { method: 'POST', match: 'catalogproductofferings', body: SEARCH_ONE_WAY },
  ]);
  return (await a.search(criteria, ctx))[0]!;
}

function bookingRequest(offer: Awaited<ReturnType<typeof searchedOffer>>): OrderCreateRequest {
  return {
    offer,
    criteria,
    passengers: [
      {
        paxId: 'p1',
        paxType: 'ADT',
        givenName: 'José',
        surname: 'Pérez Gómez',
        birthdate: '1985-03-02',
        gender: 'M',
        citizenshipCountryCode: 'CO',
        identityDoc: {
          type: 'P',
          number: 'AB123456',
          issuingCountryCode: 'CO',
          expiryDate: '2030-01-01',
        },
      },
    ],
    contactInfo: {
      email: 'agente@example.com',
      phone: '+57 300 1234567',
      countryDialingCode: '57',
    },
  };
}

describe('construcción', () => {
  it('sin credenciales no se construye', () => {
    expect(() => new TravelportFlightAdapter({ ...BASE_CONFIG, clientSecret: '' })).toThrow(
      TravelportCredentialsMissingError,
    );
    expect(() => new TravelportFlightAdapter({ ...BASE_CONFIG, pcc: undefined })).toThrow(
      TravelportCredentialsMissingError,
    );
  });
});

describe('cliente HTTP', () => {
  it('manda las cabeceras obligatorias y TVP-PCC-CORE cuando no hay access group', async () => {
    const { a, calls } = adapter([
      { method: 'POST', match: 'catalogproductofferings', body: SEARCH_ONE_WAY },
    ]);
    await a.search(criteria, ctx);
    const token = calls[0]!;
    expect(token.url).toBe('https://auth.pp.travelport.net/oauth/token');
    expect(String(token.body)).toContain('grant_type=password');
    const search = calls[1]!;
    expect(search.url).toBe(
      'https://api.pp.travelport.net/11/air/catalog/search/catalogproductofferings',
    );
    expect(search.headers).toMatchObject({
      Authorization: 'Bearer tok-1',
      'Accept-Encoding': 'gzip, deflate',
      'Accept-Version': '11',
      'Content-Version': '11',
      'TVP-PCC-CORE': '79JP_1G',
      TraceId: 'req-1',
    });
    expect(search.headers['XAUTH_TRAVELPORT_ACCESSGROUP']).toBeUndefined();
  });

  it('con access group no manda TVP-PCC-CORE', async () => {
    const { a, calls } = adapter(
      [{ method: 'POST', match: 'catalogproductofferings', body: SEARCH_ONE_WAY }],
      {},
      { accessGroup: 'AG-1' },
    );
    await a.search(criteria, ctx);
    expect(calls[1]!.headers['XAUTH_TRAVELPORT_ACCESSGROUP']).toBe('AG-1');
    expect(calls[1]!.headers['TVP-PCC-CORE']).toBeUndefined();
  });

  it('reutiliza el token entre llamadas', async () => {
    const { a, calls } = adapter([
      { method: 'POST', match: 'catalogproductofferings', body: SEARCH_ONE_WAY },
    ]);
    await a.search(criteria, ctx);
    await a.search(criteria, ctx);
    expect(calls.filter((c) => c.url.includes('/oauth/token'))).toHaveLength(1);
  });

  it('COMMUNICATION ERROR con HTTP 200 es una caída, no un rechazo de negocio', async () => {
    const { a } = adapter([
      { method: 'POST', match: 'catalogproductofferings', body: SYSTEM_COMMUNICATION_ERROR },
    ]);
    const err = await a.search(criteria, ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TravelportApiError);
    expect(err).not.toBeInstanceOf(TravelportBusinessError);
    expect((err as TravelportApiError).status).toBe(502);
  });

  it('un Result/Error con HTTP 200 es un rechazo de negocio que no abre el circuito', async () => {
    const { a } = adapter([
      {
        method: 'POST',
        match: 'catalogproductofferings',
        body: {
          CatalogProductOfferingsResponse: {
            Result: { Error: [{ SourceID: 'API', SourceCode: '9001', Message: 'x' }] },
          },
        },
      },
    ]);
    const err = await a.search(criteria, ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TravelportBusinessError);
    expect((err as TravelportBusinessError).failure.circuit).toBe('IGNORE');
  });
});

describe('priceOffer', () => {
  it('detecta el cambio de precio y guarda el identificador tarifado sin _PC', async () => {
    const offer = await searchedOffer();
    const { a, calls } = adapter([{ method: 'POST', match: 'price/offers', body: PRICE_RESPONSE }]);
    const result = await a.priceOffer(offer, criteria, ctx);
    expect(result.priceChanged).toBe(true);
    expect(result.offer.total).toEqual({ amountMinor: 33050, currency: 'USD' });
    expect(result.offer.provider.raw).toMatchObject({
      pricedCatalogId: 'priced-synthetic-0001',
      pricedOfferIds: ['o0'],
    });
    // El plazo de emisión (≈24 h) no alarga la vida del catálogo tarifado: 11 min en GDS.
    expect(result.offer.expiresAtSource).toBe('platform-policy');
    expect(result.offer.expiresAt).toBe('2026-12-01T12:11:00.000Z');
    const body = calls[1]!.body as Record<string, unknown>;
    expect(body['@type']).toBe('OfferQueryBuildFromCatalogProductOfferings');
    expect(body['BuildFromCatalogProductOfferingsRequestAir']).toMatchObject({
      CatalogProductOfferingsIdentifier: { Identifier: { value: 'cat-synthetic-0001' } },
      CatalogProductOfferingSelection: [
        {
          CatalogProductOfferingIdentifier: { Identifier: { value: 'o1' } },
          ProductIdentifier: [{ Identifier: { value: 'p0' } }],
        },
      ],
    });
  });
});

describe('createOrder', () => {
  it('arma el workbench en orden y devuelve el localizador de Travelport', async () => {
    const offer = await searchedOffer();
    const { a, calls } = adapter([
      { method: 'POST', match: /reservationworkbench$/, body: WORKBENCH_CREATED },
      {
        method: 'POST',
        match: '/offers/buildfromcatalogproductofferings',
        body: { OfferListResponse: {} },
      },
      {
        method: 'POST',
        match: '/travelers',
        body: { TravelerResponse: { Traveler: { Identifier: { value: 'TRV-1' } } } },
      },
      {
        method: 'POST',
        match: '/primarycontacts',
        body: { PrimaryContactResponse: { '@type': 'PrimaryContactResponse' } },
      },
      {
        method: 'POST',
        match: '/book/reservation/reservations/wb-synthetic-1',
        body: reservation({ locator: 'ABC123', airline: { source: 'AV', value: 'XYZ789' } }),
      },
    ]);
    const result = await a.createOrder(bookingRequest(offer), ctx);
    expect(result).toMatchObject({ outcome: 'CONFIRMED', orderId: 'ABC123', pnr: 'ABC123' });
    expect(calls.slice(1).map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      'POST /11/air/book/session/reservationworkbench',
      'POST /11/air/book/traveler/reservationworkbench/wb-synthetic-1/travelers',
      'POST /11/air/book/primarycontact/reservationworkbench/wb-synthetic-1/primarycontacts',
      'POST /11/air/book/airoffer/reservationworkbench/wb-synthetic-1/offers/buildfromcatalogproductofferings',
      'POST /11/air/book/reservation/reservations/wb-synthetic-1',
    ]);
    expect(calls[1]!.body).toEqual({ '@type': 'ReservationID' });
    expect(calls[2]!.body).toMatchObject({
      '@type': 'Traveler',
      passengerTypeCode: 'ADT',
      gender: 'Male',
      PersonName: { Given: 'JOSE', Surname: 'PEREZ GOMEZ' },
      Email: [{ value: 'agente@example.com' }],
      TravelDocument: [{ docType: 'Passport', PersonName: { '@type': 'PersonName' } }],
    });
    expect(calls[3]!.body).toMatchObject({
      '@type': 'PrimaryContact',
      Email: { value: 'agente@example.com' },
      TravelerIdentifier: { Identifier: { value: 'TRV-1' } },
    });
    // El alta usa el catálogo de la BÚSQUEDA, como el DevKit.
    expect(calls[4]!.body).toMatchObject({
      '@type': 'OfferQueryBuildFromCatalogProductOfferings',
      BuildFromCatalogProductOfferingsRequestAir: {
        CatalogProductOfferingsIdentifier: { Identifier: { value: 'cat-synthetic-0001' } },
      },
    });
    // GDS: commit en dos pasos con error ante cambio de precio.
    expect(calls[5]!.body).toMatchObject({
      '@type': 'ReservationQueryCommitReservation',
      enableTwoStepCommitInd: true,
      errorWhenOfferPriceChangesInd: true,
    });
  });

  it('un nombre que no pasa el builder no sale a la red', async () => {
    const offer = await searchedOffer();
    const { a, calls } = adapter([]);
    const req = bookingRequest(offer);
    req.passengers[0]!.givenName = 'J0SÉ#';
    await expect(a.createOrder(req, ctx)).rejects.toBeInstanceOf(OrderCreateNotSentError);
    expect(calls).toHaveLength(0);
  });

  it('si falla el alta de la oferta descarta el workbench y rechaza limpio', async () => {
    const offer = await searchedOffer();
    const { a, calls } = adapter([
      { method: 'POST', match: /reservationworkbench$/, body: WORKBENCH_CREATED },
      {
        method: 'POST',
        match: '/travelers',
        body: { TravelerResponse: { Traveler: { Identifier: { value: 'TRV-1' } } } },
      },
      {
        method: 'POST',
        match: '/primarycontacts',
        body: { PrimaryContactResponse: { '@type': 'PrimaryContactResponse' } },
      },
      {
        method: 'POST',
        match: '/offers/buildfromcatalogproductofferings',
        body: {
          OfferListResponse: { Result: { Error: [{ SourceID: '1G', SourceCode: '3001' }] } },
        },
      },
      { method: 'DELETE', match: 'reservationworkbench/wb-synthetic-1', status: 204 },
    ]);
    const err = await a.createOrder(bookingRequest(offer), ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrderCreateDeclinedError);
    expect((err as OrderCreateDeclinedError).codes).toEqual(['1G/3001']);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
  });

  it('cambio de precio en el commit de dos pasos: rechaza y descarta', async () => {
    const offer = await searchedOffer();
    const { a, calls } = adapter([
      { method: 'POST', match: /reservationworkbench$/, body: WORKBENCH_CREATED },
      { method: 'POST', match: '/offers/buildfromcatalogproductofferings', body: {} },
      {
        method: 'POST',
        match: '/travelers',
        body: { TravelerResponse: { Traveler: { Identifier: { value: 'TRV-1' } } } },
      },
      {
        method: 'POST',
        match: '/primarycontacts',
        body: { PrimaryContactResponse: { '@type': 'PrimaryContactResponse' } },
      },
      {
        method: 'POST',
        match: '/book/reservation/reservations/',
        body: {
          ReservationResponse: {
            Result: { status: 'Not Processed', Warning: [{ SourceCode: '4100' }] },
            Reservation: { Offer: [{ '@type': 'OfferModify', priceUpdatedInd: true }] },
          },
        },
      },
      { method: 'DELETE', match: 'reservationworkbench/wb-synthetic-1', status: 204 },
    ]);
    const err = await a.createOrder(bookingRequest(offer), ctx).catch((e: unknown) => e);
    expect((err as OrderCreateDeclinedError).codes).toEqual(['TP-PRICE-CHANGED']);
    expect(calls.at(-1)!.method).toBe('DELETE');
  });

  it('un timeout en el commit es incierto: se propaga sin descartar', async () => {
    const offer = await searchedOffer();
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const { a, calls } = adapter([
      { method: 'POST', match: /reservationworkbench$/, body: WORKBENCH_CREATED },
      { method: 'POST', match: '/offers/buildfromcatalogproductofferings', body: {} },
      {
        method: 'POST',
        match: '/travelers',
        body: { TravelerResponse: { Traveler: { Identifier: { value: 'TRV-1' } } } },
      },
      {
        method: 'POST',
        match: '/primarycontacts',
        body: { PrimaryContactResponse: { '@type': 'PrimaryContactResponse' } },
      },
      { method: 'POST', match: '/book/reservation/reservations/', throws: abort },
    ]);
    const err = await a.createOrder(bookingRequest(offer), ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TravelportApiError);
    expect(err).not.toBeInstanceOf(OrderCreateDeclinedError);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });
});

describe('posventa', () => {
  it('retrieveForDisplay: localizadores, estado y plazo de emisión', async () => {
    const { a } = adapter([
      {
        method: 'GET',
        match: '/book/reservation/reservations/ABC123',
        body: reservation({ locator: 'ABC123', airline: { source: 'AV', value: 'XYZ789' } }),
      },
    ]);
    const view = await a.retrieveForDisplay('ABC123', ctx);
    expect(view).toMatchObject({
      found: true,
      pnr: 'ABC123',
      status: 'confirmed',
      airlineLocators: [{ carrierCode: 'AV', locator: 'XYZ789' }],
      ticketingDeadline: { date: '2026-12-02', time: '14:00', zone: 'UTC' },
    });
  });

  it('cancelOrder: workbench post-commit, cancelitems sin /air, commit y relectura', async () => {
    let reads = 0;
    const fake = fakeFetch([
      { method: 'POST', match: 'buildfromlocator', body: reservation({ locator: 'ABC123' }) },
      {
        method: 'POST',
        match: '/11/book/reservationworkbench/wb-postcommit-1/reservations/cancelitems',
        body: {},
      },
      {
        method: 'POST',
        match: '/book/reservation/reservations/wb-postcommit-1',
        body: reservation({ locator: 'ABC123', cancelled: true }),
      },
    ]);
    const wrapped: typeof fetch = async (input, init) => {
      if (
        (typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
        ).includes('/reservations/ABC123')
      ) {
        reads++;
        return new Response(JSON.stringify(reservation({ locator: 'ABC123', cancelled: true })));
      }
      return fake.fetch(input, init);
    };
    const a = new TravelportFlightAdapter(BASE_CONFIG, { fetchImpl: wrapped, now: NOW });
    const result = await a.cancelOrder('ABC123', ctx);
    expect(result).toMatchObject({ success: true, settlement: 'final' });
    expect(fake.calls.find((c) => c.url.includes('buildfromlocator'))!.url).toContain(
      'Locator=ABC123',
    );
    expect(reads).toBe(1);
  });

  it('pago diferido, servicios y reshop no se fingen', async () => {
    const { a } = adapter([]);
    await expect(
      a.reshopWithTickets({ paidOrderId: 'x', bnplOrderId: 'y', ticketDocIds: [] }, ctx),
    ).rejects.toBeInstanceOf(TravelportOperationNotSupportedError);
  });
});

describe('emisión', () => {
  const routes = (commitBody: unknown): FakeRoute[] => [
    { method: 'POST', match: 'buildfromlocator', body: reservation({ locator: 'ABC123' }) },
    {
      method: 'POST',
      match: '/formofpayment',
      body: {
        FormOfPaymentResponse: { FormOfPayment: { Identifier: { value: 'FOP-1' } } },
      },
    },
    {
      method: 'POST',
      match: '/paymentoffer/',
      body: { PaymentResponse: { Payment: { Identifier: { value: 'PAY-1' } } } },
    },
    { method: 'POST', match: '/book/reservation/reservations/wb-postcommit-1', body: commitBody },
  ];

  it('apagada por defecto', async () => {
    const { a } = adapter(routes({}));
    await expect(a.issueTickets('ABC123', ctx, { travelerCount: 1 })).rejects.toBeInstanceOf(
      TravelportOperationNotSupportedError,
    );
  });

  it('FOP cash + pago por el total + commit → ISSUED', async () => {
    const { a, calls } = adapter(
      routes(reservation({ locator: 'ABC123', tickets: ['1341234567890'] })),
      { operations: new Set(['issue']) },
    );
    const result = await a.issueTickets('ABC123', ctx, { travelerCount: 1 });
    expect(result).toMatchObject({
      outcome: 'ISSUED',
      formOfPaymentType: 'CASH',
      documents: [{ number: '1341234567890', kind: 'TICKET', status: 'ISSUED' }],
    });
    const fop = calls.find((c) => c.url.includes('/formofpayment'))!;
    expect(fop.body).toEqual({
      '@type': 'FormOfPaymentCash',
      id: 'formOfPayment_1',
      FormOfPaymentRef: 'formOfPayment_1',
    });
    const pay = calls.find((c) => c.url.includes('/paymentoffer/'))!;
    expect(pay.body).toMatchObject({
      '@type': 'Payment',
      Amount: { code: 'USD', minorUnit: 2, currencySource: 'Charged', value: 330.5 },
      FormOfPaymentIdentifier: { Identifier: { value: 'FOP-1' } },
      OfferIdentifier: [{ id: 'offer_1', offerRef: 'offer_1', Identifier: { value: 'OFR-1' } }],
    });
    expect(JSON.stringify(calls.map((c) => c.body))).not.toMatch(/CardNumber|SeriesCode/);
  });

  it('factura: manda el número de la cuenta y sin él no llama a Travelport', async () => {
    const options = {
      operations: new Set(['issue'] as const),
      ticketingFormOfPayment: 'INVOICE',
    } as const;
    const con = adapter(routes(reservation({ locator: 'ABC123', tickets: ['1341234567890'] })), {
      ...options,
      invoiceNumber: 'F-100',
    });
    await con.a.issueTickets('ABC123', ctx, { travelerCount: 1 });
    expect(con.calls.find((c) => c.url.includes('/formofpayment'))!.body).toMatchObject({
      '@type': 'FormOfPaymentInvoice',
      InvoiceNumber: 'F-100',
    });

    const sin = adapter(routes({}), options);
    await expect(sin.a.issueTickets('ABC123', ctx, { travelerCount: 1 })).rejects.toMatchObject({
      operation: 'issue-invoice-number',
    });
    expect(sin.calls.filter((c) => c.url.includes('reservation'))).toEqual([]);
  });

  it('factura en una reserva NDC: no paga, descarta el workbench y lo dice', async () => {
    const ndc = JSON.parse(JSON.stringify(reservation({ locator: 'ABC123' }))) as {
      ReservationResponse: { Reservation: { Offer: Record<string, unknown>[] } };
    };
    for (const o of ndc.ReservationResponse.Reservation.Offer) o['ContentSource'] = 'NDC';
    const { a, calls } = adapter(
      [
        { method: 'POST', match: 'buildfromlocator', body: ndc },
        { method: 'DELETE', match: 'reservationworkbench/', status: 204 },
      ],
      { operations: new Set(['issue']), ticketingFormOfPayment: 'INVOICE', invoiceNumber: 'F-100' },
    );
    await expect(a.issueTickets('ABC123', ctx, { travelerCount: 1 })).rejects.toMatchObject({
      operation: 'issue-invoice-ndc',
    });
    expect(calls.some((c) => c.url.includes('/formofpayment'))).toBe(false);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
  });

  it('ya emitida → ALREADY_ISSUED sin pagar de nuevo', async () => {
    const { a, calls } = adapter(
      [
        {
          method: 'POST',
          match: 'buildfromlocator',
          body: reservation({ locator: 'ABC123', tickets: ['1341234567890'] }),
        },
        { method: 'DELETE', match: 'reservationworkbench/', status: 204 },
      ],
      { operations: new Set(['issue']) },
    );
    const result = await a.issueTickets('ABC123', ctx, { travelerCount: 1 });
    expect(result.outcome).toBe('ALREADY_ISSUED');
    expect(calls.some((c) => c.url.includes('/formofpayment'))).toBe(false);
  });
});

describe('condiciones de los tiquetes (CAMP-04)', () => {
  const emitida = (): FakeRoute[] => [
    {
      method: 'GET',
      match: '/book/reservation/reservations/ABC123',
      body: reservation({ locator: 'ABC123', tickets: ['1341234567890'] }),
    },
  ];

  it('con `void` encendida ofrece el intento de anulación en lote: decide Travelport', async () => {
    const { a } = adapter(emitida(), { operations: new Set(['void']) });
    const check = await a.checkTickets('ABC123', ctx);
    expect(check.tickets).toEqual([
      { number: '1341234567890', voidable: 'unknown', refundable: 'no' },
    ]);
    expect(check.cancelOffers).toEqual([
      { offerRef: 'travelport:batch-void:ABC123', kind: 'VOID' },
    ]);
  });

  it('sin `void` encendida no ofrece anular', async () => {
    const { a } = adapter(emitida());
    expect((await a.checkTickets('ABC123', ctx)).cancelOffers).toEqual([]);
  });
});

describe('búsqueda sin ofertas (CAMP-13)', () => {
  const conError = (message: string, sourceCode = '9000') => ({
    CatalogProductOfferingsResponse: {
      CatalogProductOfferings: { Identifier: { value: 'cat-1' } },
      Result: {
        Error: [{ StatusCode: 200, SourceID: '1G', SourceCode: sourceCode, Message: message }],
      },
    },
  });

  it('«NO OFFERS FOUND FOR THE CHANNEL» es una ruta sin vuelos, no una falla', async () => {
    const { a } = adapter([
      {
        method: 'POST',
        match: 'catalogproductofferings',
        body: conError('NO OFFERS FOUND FOR THE CHANNEL'),
      },
    ]);
    await expect(a.search(criteria, ctx)).resolves.toEqual([]);
  });

  it('otro error de la búsqueda sigue siendo error', async () => {
    const { a } = adapter([
      { method: 'POST', match: 'catalogproductofferings', body: conError('INVALID CITY CODE') },
    ]);
    await expect(a.search(criteria, ctx)).rejects.toThrow();
  });
});

describe('anulación en lote (CAMP-04)', () => {
  it('sin EMD en la reserva pide sólo tiquetes: con EMD de más Travelport rechaza el lote (2999)', () => {
    expect(buildBatchVoidRequest('ABC123')).toEqual({
      locator: { value: 'ABC123' },
      documentVoid: [{ documentType: 'Ticket' }],
    });
    expect(buildBatchVoidRequest('ABC123', { withEmd: true }).documentVoid).toEqual([
      { documentType: 'Ticket' },
      { documentType: 'EMD' },
    ]);
  });
});

describe('escrituras de cancelación con desenlace desconocido', () => {
  const timeout = (): Error => Object.assign(new Error('timeout'), { name: 'AbortError' });
  const emitida: FakeRoute = {
    method: 'GET',
    match: '/book/reservation/reservations/ABC123',
    body: reservation({ locator: 'ABC123', tickets: ['1341234567890'] }),
  };

  it('un timeout en la anulación en lote no se informa como "no se anuló nada"', async () => {
    const { a } = adapter(
      [emitida, { method: 'POST', match: 'documents/void', throws: timeout() }],
      { operations: new Set(['void']) },
    );
    await expect(
      a.cancelOrderAudited('ABC123', ctx, { ticketOperation: 'VOID' }),
    ).rejects.toMatchObject({ name: 'TravelportCancelOutcomeUnknownError', step: 'void' });
  });

  it('un rechazo explícito de la anulación sigue siendo un rechazo', async () => {
    const { a } = adapter(
      [
        emitida,
        {
          method: 'POST',
          match: 'documents/void',
          body: {
            DocumentVoidListResponse: {},
            Result: { Error: [{ SourceID: '1G', SourceCode: '2999' }] },
          },
        },
      ],
      { operations: new Set(['void']) },
    );
    const err = await a
      .cancelOrderAudited('ABC123', ctx, { ticketOperation: 'VOID' })
      .catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(TravelportCancelOutcomeUnknownError);
  });

  it('si la anulación entró y la cancelación falla, el desenlace es desconocido', async () => {
    const { a } = adapter(
      [
        emitida,
        {
          method: 'POST',
          match: 'documents/void',
          body: { DocumentVoidListResponse: { documentStatus: [{ status: 'Voided' }] } },
        },
        { method: 'POST', match: 'buildfromlocator', throws: timeout() },
      ],
      { operations: new Set(['void']) },
    );
    await expect(
      a.cancelOrderAudited('ABC123', ctx, { ticketOperation: 'VOID' }),
    ).rejects.toMatchObject({ step: 'cancel-after-void' });
  });

  it('un timeout en el commit de la cancelación no se reintenta como si no hubiera salido', async () => {
    const { a } = adapter([
      { method: 'POST', match: 'buildfromlocator', body: reservation({ locator: 'ABC123' }) },
      { method: 'POST', match: '/reservations/cancelitems', body: {} },
      {
        method: 'POST',
        match: '/book/reservation/reservations/wb-postcommit-1',
        throws: timeout(),
      },
    ]);
    await expect(a.cancelOrder('ABC123', ctx)).rejects.toMatchObject({
      name: 'TravelportCancelOutcomeUnknownError',
      step: 'cancel-commit',
    });
  });
});

describe('compensación y commit sin localizador', () => {
  it('una reserva confirmada sin localizador legible no es FAILED: la saga escala', () => {
    const result = mapCommitResult(reservation({}), []);
    expect(result.outcome).toBe('PENDING');
    expect(result.pnr).toBeUndefined();
  });

  it('sin reserva en la respuesta sí es FAILED', () => {
    expect(mapCommitResult({}, []).outcome).toBe('FAILED');
  });

  const cancelable: FakeRoute[] = [
    {
      method: 'GET',
      match: '/book/reservation/reservations/ABC123',
      body: reservation({ locator: 'ABC123' }),
    },
    { method: 'POST', match: 'buildfromlocator', body: reservation({ locator: 'ABC123' }) },
    { method: 'POST', match: '/reservations/cancelitems', body: {} },
    {
      method: 'POST',
      match: '/book/reservation/reservations/wb-postcommit-1',
      body: reservation({ locator: 'ABC123', cancelled: true }),
    },
  ];

  it('compensar todas las ofertas del PNR cancela la reserva completa', async () => {
    const { a, calls } = adapter(cancelable);
    const audit = await a.cancelOrderAudited('ABC123', ctx, { itemIds: ['OFR-1'] });
    expect(calls.some((c) => c.url.includes('cancelitems'))).toBe(true);
    expect(audit.audit).toMatchObject({ operation: 'cancel' });
  });

  it('cancelar sólo parte de las ofertas no se finge', async () => {
    const { a, calls } = adapter(cancelable);
    await expect(a.cancelOrderAudited('ABC123', ctx, { itemIds: ['OTRA'] })).rejects.toBeInstanceOf(
      TravelportOperationNotSupportedError,
    );
    expect(calls.some((c) => c.url.includes('cancelitems'))).toBe(false);
  });
});

describe('vigencia del catálogo (CAMP-32)', () => {
  it('el plazo de emisión no extiende la vida de la oferta más allá de la caché', () => {
    expect(catalogExpiry('2026-12-02T14:00:00', NOW(), 'GDS')).toEqual({
      at: '2026-12-01T12:11:00.000Z',
      source: 'platform-policy',
    });
    expect(catalogExpiry(undefined, NOW(), 'NDC').at).toBe('2026-12-01T12:33:00.000Z');
  });

  it('un vencimiento del proveedor anterior a la caché manda, y sin zona se lee en UTC', () => {
    expect(catalogExpiry('2026-12-01T12:05:00', NOW(), 'GDS')).toEqual({
      at: '2026-12-01T12:05:00.000Z',
      source: 'provider',
    });
  });
});

describe('nombres y documentos para el GDS', () => {
  it.each([
    ['José', 'JOSE'],
    ['José', 'JOSE'],
    ['O’Brien', 'OBRIEN'],
    ['St. John', 'ST JOHN'],
    ['Núñez‐Łukasz', 'NUNEZ-LUKASZ'],
    ['Strauß', 'STRAUSS'],
  ])('%s → %s', (raw, expected) => {
    expect(gdsName(raw, 'travelers.0.surname')).toBe(expected);
  });

  it('rechaza números con la ruta que el vendedor entiende', () => {
    expect(() => gdsName('J0SE', 'travelers.0.givenName')).toThrow(/travelers\.0\.givenName/);
  });

  it('el documento con guiones o espacios se compacta', () => {
    expect(gdsDocumentNumber('ab-123 456', 'travelers.0.documentNumber')).toBe('AB123456');
    expect(() => gdsDocumentNumber('a/1', 'travelers.0.documentNumber')).toThrow();
  });
});

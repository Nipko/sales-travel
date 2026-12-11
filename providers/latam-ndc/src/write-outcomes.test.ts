import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LatamTokenService } from './auth/token.service';
import {
  LatamApiError,
  LatamCancelOutcomeUnknownError,
  LatamOrderCreateOutcomeUnknownError,
  LatamPayOutcomeUnknownError,
} from './errors';
import {
  LATAM_ORDER_CREATE_TIMEOUT_MS,
  LatamHttpClient,
  parseLatamXml,
  timeoutFor,
} from './http/latam-http.client';
import { LatamNdcFlightSearchAdapter } from './latam-flight-search.adapter';
import { mapOrderChangePaymentResponse } from './orderchange/response.mapper';
import { mapOrderCreateResponse } from './ordercreate/response.mapper';
import { mapOrderCancelResponse } from './ordermanage/response.mappers';
import { mapOrderReshopResponse } from './orderreshop/response.mapper';
import { mapServiceListResponse } from './servicelist/response.mapper';

const xml = (body: string): unknown => parseLatamXml(`<?xml version="1.0"?>${body}`);

/** El mismo patrón que `apps/api/src/orders/cancel-retry-policy.ts` (CANCEL_OUTCOME_UNKNOWN_ERROR). */
const CANCEL_OUTCOME_UNKNOWN_ERROR = /Cancel(?:Booking)?(?:Mapping|OutcomeUnknown)Error$/;

const cfg = {
  apiUrl: 'https://sandbox.api.latam.com',
  apiKey: 'k',
  apiSecret: 's',
  agencyId: 'A',
  agencyIata: '12345678',
  agencyName: 'Agencia',
  country: 'CO',
};

const ENGINE_ERROR = (root: string) =>
  `<${root}><Error><Code>500000</Code><DescText>SABRE_UNEXPECTED_EXCEPTION</DescText></Error></${root}>`;

function stubFetch(byPath: Record<string, { status: number; body: string }>): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const path = new URL(url).pathname;
      calls.push(path);
      if (path === '/oauth/cc/token') {
        return Promise.resolve(
          new Response('{"access_token":"t","expires_in":3600}', { status: 200 }),
        );
      }
      const r = byPath[path] ?? { status: 404, body: '<html>not found</html>' };
      return Promise.resolve(new Response(r.body, { status: r.status }));
    }),
  );
  return calls;
}

const createRequest = {
  offer: { provider: { name: 'latam-ndc', offerRef: 'o1', raw: { offerItemIds: ['SEI|A'] } } },
  criteria: { currency: 'COP' },
  passengers: [
    {
      paxId: 'ADT_1',
      paxType: 'ADT',
      givenName: 'Ana',
      surname: 'Paz',
      birthdate: '1990-01-01',
      gender: 'F',
      citizenshipCountryCode: 'CO',
      identityDoc: { type: 'CC', number: '123', issuingCountryCode: 'CO' },
    },
  ],
  contactInfo: { email: 'a@b.co', phone: '3001234567' },
} as never;

describe('OrderCreate: un <Error> es FAILED salvo en un 5xx', () => {
  it('un 5xx con <Error> es desenlace desconocido, no FAILED', () => {
    let thrown: unknown;
    try {
      mapOrderCreateResponse(xml(ENGINE_ERROR('IATA_OrderViewRS')), 500);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(LatamOrderCreateOutcomeUnknownError);
    expect((thrown as Error).name).toMatch(/OutcomeUnknown/);
    // El saga sólo libera la cotización con `sentToProvider: false`; aquí el pedido sí salió.
    expect((thrown as LatamApiError).sentToProvider).toBeUndefined();
    expect((thrown as LatamApiError).status).toBe(500);
  });

  it('un <Error> en un 200 es un rechazo: LATAM contestó que no', () => {
    expect(mapOrderCreateResponse(xml(ENGINE_ERROR('IATA_OrderViewRS')), 200).outcome).toBe(
      'FAILED',
    );
  });

  it.each([
    ['sin raíz', '<Otra/>'],
    ['sin Response', '<IATA_OrderViewRS><Foo/></IATA_OrderViewRS>'],
    ['sin Order', '<IATA_OrderViewRS><Response><Foo/></Response></IATA_OrderViewRS>'],
  ])('200 %s: desenlace desconocido', (_label, body) => {
    expect(() => mapOrderCreateResponse(xml(body), 200)).toThrow(
      LatamOrderCreateOutcomeUnknownError,
    );
  });

  it('el adapter lanza el desconocido ante un 502 con <Error> NDC', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    stubFetch({
      '/ndc/v192/order/create': { status: 502, body: ENGINE_ERROR('IATA_OrderViewRS') },
    });
    await expect(
      new LatamNdcFlightSearchAdapter(cfg).createOrder(createRequest, { tenantId: 't' }),
    ).rejects.toBeInstanceOf(LatamOrderCreateOutcomeUnknownError);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});

describe('OrderCreate: recotización 70K', () => {
  const body = (warning: string) => `<IATA_OrderViewRS><Response>
    <Order><OrderID>LA1</OrderID><StatusCode>OPENED</StatusCode>
      <TotalPrice><TotalAmount CurCode="COP">3650000.00</TotalAmount></TotalPrice></Order>
    ${warning}
  </Response></IATA_OrderViewRS>`;

  it('expone el total recotizado de la orden', () => {
    const r = mapOrderCreateResponse(
      xml(body('<Warning><Code>70K</Code><DescText>A reprice has occurred</DescText></Warning>')),
      200,
    );
    expect(r.repricedTotal).toEqual({ amountMinor: 365_000_000, currency: 'COP' });
  });

  it('sin 70K no hay total recotizado', () => {
    expect(mapOrderCreateResponse(xml(body('')), 200).repricedTotal).toBeUndefined();
  });

  it('70K sin moneda: aviso, pero sin inventar el total', () => {
    const r = mapOrderCreateResponse(
      xml(`<IATA_OrderViewRS><Response>
        <Order><OrderID>LA1</OrderID><TotalPrice><TotalAmount>10</TotalAmount></TotalPrice></Order>
        <Warning><Code>70K</Code></Warning>
      </Response></IATA_OrderViewRS>`),
      200,
    );
    expect(r.repricedTotal).toBeUndefined();
    expect(r.issues).toEqual([expect.objectContaining({ type: 'REPRICE' })]);
  });
});

describe('Pago: desenlace desconocido', () => {
  beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => undefined));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('espera lo mismo que OrderCreate', () => {
    expect(timeoutFor('/ndc/v192/order/change/payment')).toBe(LATAM_ORDER_CREATE_TIMEOUT_MS);
  });

  it('un 5xx con <Error> lanza LatamPayOutcomeUnknownError', () => {
    expect(() => mapOrderChangePaymentResponse(xml(ENGINE_ERROR('IATA_OrderViewRS')), 503)).toThrow(
      LatamPayOutcomeUnknownError,
    );
  });

  it.each([
    ['sin raíz', '<Otra/>'],
    ['sin Order', '<IATA_OrderViewRS><Response/></IATA_OrderViewRS>'],
  ])('200 %s: desconocido', (_label, body) => {
    expect(() => mapOrderChangePaymentResponse(xml(body), 200)).toThrow(
      LatamPayOutcomeUnknownError,
    );
  });

  it('un 4xx con <Error> sigue siendo un rechazo definitivo', () => {
    const r = mapOrderChangePaymentResponse(
      xml(
        '<IATA_OrderViewRS><Error><Code>400</Code><DescText>Card declined</DescText></Error></IATA_OrderViewRS>',
      ),
      400,
    );
    expect(r.success).toBe(false);
  });

  it('el adapter lanza el desconocido ante un 500 con <Error>', async () => {
    stubFetch({
      '/ndc/v192/order/change/payment': { status: 500, body: ENGINE_ERROR('IATA_OrderViewRS') },
    });
    const err = await new LatamNdcFlightSearchAdapter(cfg)
      .payOrder(
        {
          orderId: 'LA1',
          payment: { type: 'Cash', amount: 1, currency: 'COP' },
          contactInfo: { email: 'a@b.co', phone: '1' },
          passengers: [{ paxId: 'ADT_1', paxType: 'ADT' }],
        },
        { tenantId: 't' },
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LatamPayOutcomeUnknownError);
    expect((err as Error).name).toContain('OutcomeUnknown');
  });
});

describe('Cancelación: desenlace desconocido', () => {
  beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => undefined));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const path = '/ndc/v192/order/cancel/bnpl';

  it('un 5xx con <Error> lanza un error que la política de cancelación reconoce', () => {
    let thrown: unknown;
    try {
      mapOrderCancelResponse(xml(ENGINE_ERROR('IATA_OrderCancelRS')), 500, path);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(LatamCancelOutcomeUnknownError);
    expect((thrown as Error).name).toMatch(CANCEL_OUTCOME_UNKNOWN_ERROR);
    expect((thrown as LatamApiError).path).toBe(path);
  });

  it.each([
    ['sin raíz', '<Otra/>'],
    ['sin OrderRefID', '<IATA_OrderCancelRS><Response/></IATA_OrderCancelRS>'],
  ])('200 %s: desconocido', (_label, body) => {
    expect(() => mapOrderCancelResponse(xml(body), 200, path)).toThrow(
      LatamCancelOutcomeUnknownError,
    );
  });

  it('el adapter no reintenta por /order/cancel tras un 500 del BNPL', async () => {
    const calls = stubFetch({
      [path]: { status: 500, body: ENGINE_ERROR('IATA_OrderCancelRS') },
    });
    await expect(
      new LatamNdcFlightSearchAdapter(cfg).cancelOrder('LA1', { tenantId: 't' }),
    ).rejects.toBeInstanceOf(LatamCancelOutcomeUnknownError);
    expect(calls.slice(1)).toEqual([path]);
  });
});

describe('Recotización (OrderReshop): sin USD ni 0 inventados', () => {
  const reshop = (items: string) =>
    xml(`<IATA_OrderReshopRS><Response><ReshopResults><RepricedOffer>
      <OfferRefID>OF1</OfferRefID>${items}
    </RepricedOffer></ReshopResults></Response></IATA_OrderReshopRS>`);
  const item = (amount: string, cur?: string) =>
    `<RepricedOfferItem><TotalPrice><TotalAmount${cur ? ` CurCode="${cur}"` : ''}>${amount}</TotalAmount></TotalPrice></RepricedOfferItem>`;

  it('suma todos los RepricedOfferItem', () => {
    const r = mapOrderReshopResponse(reshop(item('100.50', 'COP') + item('200.25', 'COP')));
    expect(r).toMatchObject({
      success: true,
      offerRefId: 'OF1',
      amountDue: { amount: 300.75, currency: 'COP' },
      isResidualValue: false,
    });
  });

  it('un total negativo es valor residual', () => {
    const r = mapOrderReshopResponse(reshop(item('-50', 'BRL')));
    expect(r).toMatchObject({ success: true, amountDue: { amount: -50, currency: 'BRL' } });
    expect(r.isResidualValue).toBe(true);
  });

  it('sin moneda no hay monto: success false y nunca USD', () => {
    const r = mapOrderReshopResponse(reshop(item('100', 'COP') + item('100')));
    expect(r.success).toBe(false);
    expect(r.amountDue.currency).not.toBe('USD');
  });

  it('monedas distintas: success false', () => {
    expect(mapOrderReshopResponse(reshop(item('1', 'COP') + item('1', 'BRL'))).success).toBe(false);
  });

  it('sin RepricedOfferItem: success false', () => {
    expect(mapOrderReshopResponse(reshop('')).success).toBe(false);
  });

  it('lee todos los <Error>', () => {
    const r = mapOrderReshopResponse(
      xml(
        '<IATA_OrderReshopRS><Error><Code>1</Code><DescText>a</DescText></Error><Error><Code>2</Code><DescText>b</DescText></Error></IATA_OrderReshopRS>',
      ),
    );
    expect(r.success).toBe(false);
    expect(r.error).toContain('1');
    expect(r.error).toContain('2');
  });
});

describe('ServiceList: sin precio inventado', () => {
  const list = (items: string) =>
    xml(
      `<IATA_ServiceListRS><Response><ALaCarteOffer>${items}</ALaCarteOffer></Response></IATA_ServiceListRS>`,
    );
  const svc = (id: string, price: string) =>
    `<ALaCarteOfferItem><OfferItemID>${id}</OfferItemID><Service><ServiceID>S${id}</ServiceID></Service>
      <Eligibility><PaxRefID>ADT_1</PaxRefID><PaxRefID>ADT_2</PaxRefID></Eligibility>
      <UnitPrice>${price}</UnitPrice></ALaCarteOfferItem>`;

  it('lee monto y moneda; omite el servicio sin moneda', () => {
    const r = mapServiceListResponse(
      list(
        svc('1', '<TotalAmount CurCode="COP">150000.00</TotalAmount>') +
          svc('2', '<TotalAmount>9</TotalAmount>'),
      ),
    );
    expect(r.services).toHaveLength(1);
    expect(r.services[0]).toMatchObject({
      offerItemId: '1',
      paxRefIds: ['ADT_1', 'ADT_2'],
      price: { amount: 150000, currency: 'COP' },
    });
    expect(r.warnings).toEqual([expect.stringContaining('2')]);
  });
});

describe('Errores antes de enviar: sentToProvider = false', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('config incompleta en el cliente HTTP', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const partial = { ...cfg, country: undefined };
    const client = new LatamHttpClient(partial, new LatamTokenService(partial));
    const err = await client.postNdc('/ndc/v192/order/create', '<x/>').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LatamApiError);
    expect((err as LatamApiError).sentToProvider).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('token sin credenciales', async () => {
    const err = await new LatamTokenService({ apiUrl: cfg.apiUrl })
      .getToken()
      .catch((e: unknown) => e);
    expect((err as LatamApiError).sentToProvider).toBe(false);
  });

  it('el token rechazado no deja la creación por conciliar', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('{"error":"invalid_client"}', { status: 401 }))),
    );
    const err = await new LatamNdcFlightSearchAdapter(cfg)
      .createOrder(createRequest, { tenantId: 't' })
      .catch((e: unknown) => e);
    expect((err as LatamApiError).sentToProvider).toBe(false);
  });

  it('la red caída al pedir el token tampoco salió a LATAM', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('ECONNRESET'))),
    );
    const err = await new LatamTokenService(cfg).getToken().catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 0, sentToProvider: false });
  });

  it('un 5xx sin cuerpo NDC en la llamada misma NO lleva la marca', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    stubFetch({ '/ndc/v192/order/create': { status: 503, body: '<html>down</html>' } });
    const err = await new LatamNdcFlightSearchAdapter(cfg)
      .createOrder(createRequest, { tenantId: 't' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LatamApiError);
    expect((err as LatamApiError).sentToProvider).toBeUndefined();
  });
});

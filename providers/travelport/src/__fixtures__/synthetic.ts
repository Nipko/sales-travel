/**
 * ⚠️ FIXTURES SINTÉTICOS. No son capturas de Travelport.
 *
 * Están armados a mano con la ESTRUCTURA (claves y anidamiento) leída en la ayuda de Air v11
 * (docs/travelport/02-referencia-api.md). Los valores son inventados. Cuando haya credenciales,
 * cada uno se reemplaza por una captura redactada del sandbox y los tests que fallen son
 * hallazgos, no tests rotos.
 */

const brandLight = {
  '@type': 'Brand',
  id: 'b0',
  name: 'BASIC',
  Identifier: { value: 'BASICAV' },
  BrandAttribute: [
    { '@type': 'BrandAttribute', classification: 'CarryOn', inclusion: 'Included' },
    { '@type': 'BrandAttribute', classification: 'CheckedBag', inclusion: 'NotOffered' },
    { '@type': 'BrandAttribute', classification: 'Refund', inclusion: 'NotOffered' },
    { '@type': 'BrandAttribute', classification: 'Rebooking', inclusion: 'Chargeable' },
  ],
};

const brandFlex = {
  '@type': 'Brand',
  id: 'b1',
  name: 'FLEX',
  Identifier: { value: 'FLEXAV' },
  BrandAttribute: [
    { '@type': 'BrandAttribute', classification: 'CheckedBag', inclusion: 'Included' },
    { '@type': 'BrandAttribute', classification: 'Refund', inclusion: 'Chargeable' },
    { '@type': 'BrandAttribute', classification: 'Rebooking', inclusion: 'Included' },
  ],
};

function price(total: number, base: number, taxes: number, adults = 1): Record<string, unknown> {
  return {
    '@type': 'BestCombinablePriceDetail',
    CurrencyCode: { decimalPlace: 2, value: 'USD' },
    Base: base,
    TotalTaxes: taxes,
    TotalFees: 0,
    TotalPrice: total,
    PriceBreakdown: [
      {
        '@type': 'PriceBreakdownAir',
        quantity: adults,
        requestedPassengerType: 'ADT',
        Amount: {
          CurrencyCode: { decimalPlace: 2, value: 'USD' },
          Base: base / adults,
          Taxes: {
            '@type': 'TaxesDetail',
            TotalTaxes: taxes / adults,
            Tax: [
              { taxCode: 'CO', value: (taxes / adults) * 0.6 },
              { taxCode: 'YS', value: (taxes / adults) * 0.4 },
            ],
          },
          Fees: 0,
          Total: total / adults,
        },
      },
    ],
  };
}

function flight(
  id: string,
  number: string,
  from: string,
  to: string,
  date: string,
  dep: string,
  arrDate: string,
  arr: string,
  duration: string,
): Record<string, unknown> {
  return {
    '@type': 'Flight',
    id,
    carrier: 'AV',
    number,
    equipment: '320',
    duration,
    Departure: { location: from, date, time: dep },
    Arrival: { location: to, date: arrDate, time: arr },
  };
}

function product(
  id: string,
  flightRefs: string[],
  cls: string,
  brandRef: string,
  fareBasis: string,
) {
  return {
    '@type': 'ProductAir',
    id,
    totalDuration: undefined,
    FlightSegment: flightRefs.map((ref, i) => ({
      '@type': 'FlightSegment',
      sequence: i + 1,
      Flight: { '@type': 'FlightID', FlightRef: ref },
    })),
    PassengerFlight: [
      {
        '@type': 'PassengerFlight',
        passengerQuantity: 1,
        passengerTypeCode: 'ADT',
        FlightProduct: [
          {
            '@type': 'FlightProduct',
            segmentSequence: flightRefs.map((_, i) => i + 1),
            classOfService: cls,
            cabin: 'Economy',
            fareBasisCode: fareBasis,
            Brand: { '@type': 'BrandID', BrandRef: brandRef },
          },
        ],
      },
    ],
  };
}

/** BOG → MIA solo ida, 1 adulto, GDS. Dos marcas del mismo vuelo. */
export const SEARCH_ONE_WAY = {
  CatalogProductOfferingsResponse: {
    '@type': 'CatalogProductOfferingsResponse',
    transactionId: 'synthetic-tx',
    traceId: 'synthetic-trace',
    CatalogProductOfferings: {
      '@type': 'CatalogProductOfferings',
      Identifier: { value: 'cat-synthetic-0001' },
      CatalogProductOffering: [
        {
          '@type': 'CatalogProductOffering',
          id: 'o1',
          sequence: 1,
          Departure: 'BOG',
          Arrival: 'MIA',
          ProductBrandOptions: [
            {
              '@type': 'ProductBrandOptions',
              flightRefs: ['s1'],
              ProductBrandOffering: [
                {
                  '@type': 'ProductBrandOffering',
                  Brand: { BrandRef: 'b0' },
                  Product: [{ productRef: 'p0' }],
                  TermsAndConditions: { termsAndConditionsRef: 'T0' },
                  CombinabilityCode: ['j1'],
                  BestCombinablePrice: price(320.5, 250, 70.5),
                  ContentSource: 'GDS',
                },
                {
                  '@type': 'ProductBrandOffering',
                  Brand: { BrandRef: 'b1' },
                  Product: [{ productRef: 'p1' }],
                  TermsAndConditions: { termsAndConditionsRef: 'T0' },
                  CombinabilityCode: ['j1'],
                  BestCombinablePrice: price(510, 420, 90),
                  ContentSource: 'GDS',
                },
              ],
            },
          ],
        },
      ],
    },
    ReferenceList: [
      {
        '@type': 'ReferenceListFlight',
        Flight: [
          flight(
            's1',
            '20',
            'BOG',
            'MIA',
            '2026-12-15',
            '08:15:00',
            '2026-12-15',
            '13:05:00',
            'PT3H50M',
          ),
        ],
      },
      {
        '@type': 'ReferenceListProduct',
        Product: [
          product('p0', ['s1'], 'Q', 'b0', 'QLOWCO'),
          product('p1', ['s1'], 'B', 'b1', 'BFLEXCO'),
        ],
      },
      { '@type': 'ReferenceListBrand', Brand: [brandLight, brandFlex] },
      { '@type': 'ReferenceListTermsAndConditions', TermsAndConditions: [{ id: 'T0' }] },
    ],
    Result: { '@type': 'Result', status: 'Complete' },
  },
};

/** BOG ⇄ LIM ida y vuelta: dos ofertas de ida, dos de vuelta, combinables por `j1`/`j2`. */
export const SEARCH_ROUND_TRIP = {
  CatalogProductOfferingsResponse: {
    '@type': 'CatalogProductOfferingsResponse',
    CatalogProductOfferings: {
      Identifier: { value: 'cat-synthetic-rt' },
      CatalogProductOffering: [
        {
          id: 'o1',
          sequence: 1,
          ProductBrandOptions: [
            {
              ProductBrandOffering: [
                {
                  Brand: { BrandRef: 'b0' },
                  Product: [{ productRef: 'p0' }],
                  CombinabilityCode: ['j1'],
                  BestCombinablePrice: price(400, 300, 100),
                },
              ],
            },
          ],
        },
        {
          id: 'o2',
          sequence: 2,
          ProductBrandOptions: [
            {
              ProductBrandOffering: [
                {
                  Brand: { BrandRef: 'b0' },
                  Product: [{ productRef: 'p2' }],
                  CombinabilityCode: ['j1'],
                  BestCombinablePrice: price(400, 300, 100),
                },
                {
                  Brand: { BrandRef: 'b1' },
                  Product: [{ productRef: 'p3' }],
                  CombinabilityCode: ['j1', 'j2'],
                  BestCombinablePrice: price(470, 360, 110),
                },
              ],
            },
          ],
        },
      ],
    },
    ReferenceList: [
      {
        '@type': 'ReferenceListFlight',
        Flight: [
          flight(
            's1',
            '61',
            'BOG',
            'LIM',
            '2026-12-15',
            '06:00:00',
            '2026-12-15',
            '09:10:00',
            'PT3H10M',
          ),
          flight(
            's2',
            '62',
            'LIM',
            'BOG',
            '2026-12-22',
            '10:30:00',
            '2026-12-22',
            '13:45:00',
            'PT3H15M',
          ),
        ],
      },
      {
        '@type': 'ReferenceListProduct',
        Product: [
          product('p0', ['s1'], 'Q', 'b0', 'QLOW'),
          product('p2', ['s2'], 'Q', 'b0', 'QLOW'),
          product('p3', ['s2'], 'B', 'b1', 'BFLEX'),
        ],
      },
      { '@type': 'ReferenceListBrand', Brand: [brandLight, brandFlex] },
    ],
  },
};

/** AirPrice de la oferta de solo ida: el precio subió 10 USD. */
export const PRICE_RESPONSE = {
  OfferListResponse: {
    '@type': 'OfferListResponse',
    Identifier: { value: 'priced-synthetic-0001_PC' },
    OfferID: [
      {
        '@type': 'Offer',
        id: 'o0',
        ContentSource: 'GDS',
        Price: { ...price(330.5, 260, 70.5), '@type': 'PriceDetail' },
        TermsAndConditionsFull: [
          {
            '@type': 'TermsAndConditionsFullAir',
            ExpiryDate: '2026-12-01T15:00:00Z',
            PaymentTimeLimit: '2026-12-02T14:00:00',
          },
        ],
      },
    ],
    Result: { '@type': 'Result', status: 'Complete' },
  },
};

export const WORKBENCH_CREATED = {
  ReservationResponse: {
    Reservation: {
      '@type': 'Reservation',
      Identifier: { authority: 'Travelport', value: 'wb-synthetic-1' },
    },
  },
};

export function reservation(opts: {
  locator?: string;
  airline?: { source: string; value: string };
  status?: string;
  tickets?: string[];
  cancelled?: boolean;
  contentSource?: string;
}): Record<string, unknown> {
  const receipts: Record<string, unknown>[] = [];
  if (opts.locator !== undefined) {
    receipts.push({
      '@type': 'ReceiptConfirmation',
      Confirmation: {
        '@type': 'ConfirmationHold',
        Locator: { source: '1G', value: opts.locator },
        OfferStatus: {
          '@type': 'OfferStatusAir',
          StatusAir: [{ flightRefs: ['s1'], code: opts.status ?? 'HK', value: 'Confirmed' }],
        },
      },
    });
  }
  if (opts.airline !== undefined) {
    receipts.push({ '@type': 'ReceiptConfirmation', Confirmation: { Locator: opts.airline } });
  }
  if (opts.tickets !== undefined) {
    receipts.push({
      '@type': 'ReceiptPayment',
      Document: opts.tickets.map((n) => ({ '@type': 'DocumentTicket', Number: n })),
    });
  }
  if (opts.cancelled === true) receipts.push({ '@type': 'ReceiptCancellation' });
  return {
    ReservationResponse: {
      '@type': 'ReservationResponse',
      Identifier: { value: 'wb-postcommit-1' },
      Reservation: {
        '@type': 'Reservation',
        Identifier: { authority: 'Travelport', value: 'wb-postcommit-1' },
        Offer:
          opts.cancelled === true
            ? []
            : [
                {
                  '@type': 'Offer',
                  id: 'offer_1',
                  Identifier: { authority: 'Travelport', value: 'OFR-1' },
                  ContentSource: opts.contentSource ?? 'GDS',
                  Price: {
                    '@type': 'PriceDetail',
                    CurrencyCode: { value: 'USD' },
                    Base: 260,
                    TotalTaxes: 70.5,
                    TotalPrice: 330.5,
                  },
                  TermsAndConditionsFull: [
                    {
                      '@type': 'TermsAndConditionsFullAir',
                      PaymentTimeLimit: '2026-12-02T14:00:00',
                    },
                  ],
                },
              ],
        Receipt: receipts,
      },
    },
  };
}

export const SYSTEM_COMMUNICATION_ERROR = {
  CatalogProductOfferingsResponse: {
    '@type': 'CatalogProductOfferingsResponse',
    Result: {
      '@type': 'Result',
      Error: [
        {
          '@type': 'ErrorDetail',
          StatusCode: 200,
          Message: 'COMMUNICATION ERROR',
          SourceID: '1G',
          SourceCode: '2599',
          category: 'UNKNOWN',
        },
      ],
    },
  },
};

import {
  GOVERNANCE_CATALOG,
  type GovernanceVertical,
  type GovernedPaymentMethod,
  type PaymentPciScope,
} from './catalog';

/**
 * Lo que CADA API ofrece para pagar, lo usemos o no: el estudio detrás del tablero de formas de pago
 * del superadmin (docs/platform/23-tablero-formas-de-pago.md).
 *
 * `catalog.ts` dice qué se puede encender; esto dice qué existe. Una forma de pago sólo tiene
 * interruptor si está en el catálogo, porque sólo ahí hay código que la use y la exija. Las demás se
 * muestran con el motivo por el que no se pueden encender: un interruptor que no hace nada es peor que
 * ninguno.
 *
 * Al revisar una API contra su documentación, se actualiza `reviewedAt` y lo que haya cambiado.
 */

/**
 * - `integrated`: la usamos y el gobierno la exige. Tiene interruptor.
 * - `partial`: tiene interruptor, pero le falta una pieza para venderse de punta a punta.
 * - `settlement`: es como se liquida siempre con el proveedor; se controla con el proveedor.
 * - `not-integrated`: la API la documenta y no la tenemos.
 * - `unconfirmed`: aparece nombrada, pero sin lo necesario para integrarla. Hay que preguntar.
 */
export type PaymentIntegration =
  | 'integrated'
  | 'partial'
  | 'settlement'
  | 'not-integrated'
  | 'unconfirmed';

/** Cuándo se paga: al reservar, sobre una reserva ya hecha, al emitir, o al llegar. */
export type PaymentMoment = 'book' | 'after-booking' | 'issue' | 'destination';

/** Alcance PCI; `unknown` cuando la documentación no alcanza para decirlo. */
export type OfferPciScope = PaymentPciScope | 'unknown';

export interface PaymentOffer {
  readonly code: string;
  readonly label: string;
  readonly description: string;
  /** El valor o campo exacto de la API. */
  readonly apiName: string;
  readonly moment: PaymentMoment;
  readonly pci: OfferPciScope;
  readonly integration: PaymentIntegration;
  /** Condiciones, lo que falta o lo que hay que preguntar. */
  readonly note?: string;
}

/**
 * Qué se pudo comprobar de la documentación oficial en la última revisión:
 * - `current`: se leyó y coincide con lo que usamos.
 * - `changed`: se leyó y hay cambios que revisar.
 * - `unverifiable`: no es pública (hay que entrar con la cuenta del proveedor o pedirla).
 */
export type ApiReviewStatus = 'current' | 'changed' | 'unverifiable';

export interface ProviderPaymentStudy {
  readonly provider: string;
  readonly label: string;
  readonly vertical: GovernanceVertical;
  readonly apiVersion: string;
  /** Fecha de la última revisión contra la documentación (AAAA-MM-DD). */
  readonly reviewedAt: string;
  readonly review: ApiReviewStatus;
  readonly reviewNote: string;
  /** Dónde está el detalle, en el repo. */
  readonly docsPath: string;
  readonly methods: readonly PaymentOffer[];
}

/** Lo que el catálogo ya dice de una forma de pago gobernada no se repite. */
type GovernedEntry = Pick<PaymentOffer, 'code' | 'apiName' | 'note'> & {
  readonly integration: 'integrated' | 'partial';
  readonly moment?: PaymentMoment;
};
type UngovernedEntry = PaymentOffer & {
  readonly integration: 'settlement' | 'not-integrated' | 'unconfirmed';
};

interface StudyEntry extends Omit<ProviderPaymentStudy, 'label' | 'vertical' | 'methods'> {
  readonly methods: readonly (GovernedEntry | UngovernedEntry)[];
}

const MOMENT_OF_USE: Readonly<Record<GovernedPaymentMethod['use'], PaymentMoment>> = {
  'order-pay': 'after-booking',
  'order-payment-link': 'after-booking',
  'ticket-issue': 'issue',
  'hotel-book': 'book',
  'car-book': 'book',
  'activity-book': 'book',
};

const REVIEWED_AT = '2027-01-02';

const STUDY: readonly StudyEntry[] = [
  {
    provider: 'latam-ndc',
    apiVersion: 'NDC 19.2 (/ndc/v192, API V2)',
    reviewedAt: REVIEWED_AT,
    review: 'unverifiable',
    reviewNote:
      'El portal de LATAM exige iniciar sesión: el código coincide con la colección que tenemos, pero no se pudo comprobar si LATAM cambió algo después.',
    docsPath: 'docs/latam-ndc/01-estado-y-plan.md',
    methods: [
      {
        code: 'payment_link',
        apiName: 'POST /order/change/send/payment/link',
        integration: 'integrated',
        note: 'En sandbox LATAM respondió vacío o con error 500: falta verlo funcionar en real.',
      },
      {
        code: 'cash',
        apiName: 'PaymentMethod Cash · TypeCode=Cash',
        integration: 'integrated',
        note: 'Sin prueba en vivo. Preguntar a LATAM si en Perú exige el dato fiscal (TrxDataText).',
      },
      {
        code: 'gov',
        apiName: 'PaymentMethod Cash · TypeCode=GOV',
        integration: 'integrated',
        note: 'Sin prueba en vivo. Preguntar a LATAM qué significa y quién liquida.',
      },
      {
        code: 'card',
        apiName: 'PaymentCard · TypeCode=Credit Card',
        integration: 'integrated',
        note: 'Contra la regla de sólo checkout alojado. El camino recomendado es el enlace de pago.',
      },
      {
        code: 'card_installments',
        label: 'Tarjeta en cuotas',
        description: 'LATAM informa las cuotas de una tarjeta para una orden sin pagar.',
        apiName: 'POST /installments/options (PAYLATER)',
        moment: 'after-booking',
        pci: 'out-of-scope',
        integration: 'not-integrated',
        note: 'Pide el número de tarjeta. No está documentado cómo se manda la cuota elegida.',
      },
      {
        code: 'pay_at_booking',
        label: 'Pagar al reservar',
        description: 'Reserva y paga en una sola llamada, en vez de reservar y pagar después.',
        apiName: 'POST /order/create/payment',
        moment: 'book',
        pci: 'unknown',
        integration: 'not-integrated',
        note: 'El alcance PCI depende de la forma que se mande. Falta el detalle de las formas admitidas.',
      },
    ],
  },
  {
    provider: 'sabre',
    apiVersion: 'Booking Management v1 (tenemos 1.33, vigente 1.34)',
    reviewedAt: REVIEWED_AT,
    review: 'changed',
    reviewNote:
      'Las rutas siguen iguales y ninguna API tiene fecha de retiro. Emitir a cuenta ahora exige un código, que se carga en la cuenta, y hay versiones nuevas de Flight Check, Offer Price y ancillaries.',
    docsPath: 'docs/sabre/06-ticketing-void-refund.md',
    methods: [
      { code: 'cash', apiName: 'CASH', integration: 'integrated' },
      {
        code: 'on_account',
        apiName: 'ON_ACCOUNT · customPaymentCode',
        integration: 'partial',
        note: 'Sabre exige un código de pago desde julio de 2026: se carga en la cuenta y sin él no se emite. Falta probarlo en CERT antes de encenderla.',
      },
      { code: 'invoice', apiName: 'INVOICE', integration: 'integrated' },
      {
        code: 'check',
        label: 'Cheque',
        description: 'Cheque entregado a la agencia.',
        apiName: 'CHECK',
        moment: 'issue',
        pci: 'none',
        integration: 'not-integrated',
        note: 'Sin tarjeta y documentada: candidata simple si se necesita.',
      },
      {
        code: 'miscellaneous',
        label: 'Crédito misceláneo',
        description: 'Cargo a un crédito con código propio.',
        apiName: 'MISCELLANEOUS · miscellaneousCreditCode',
        moment: 'issue',
        pci: 'none',
        integration: 'not-integrated',
        note: 'Sabre tiene que activarla en la oficina.',
      },
      {
        code: 'virtual_card',
        label: 'Tarjeta virtual',
        description: 'Tarjeta virtual de la agencia, identificada por un código.',
        apiName: 'VIRTUAL_CARD · virtualCardCode',
        moment: 'issue',
        pci: 'none',
        integration: 'not-integrated',
        note: 'Sólo viaja el código. Hay que contratar el servicio de tarjeta virtual.',
      },
      {
        code: 'stored_wallet',
        label: 'Forma de pago guardada en la reserva',
        description: 'Emite con una forma de pago que ya está en la reserva.',
        apiName: 'formsOfPayment · referenceId',
        moment: 'issue',
        pci: 'unknown',
        integration: 'not-integrated',
        note: 'Falta confirmar cómo se carga sin que la tarjeta pase por nosotros.',
      },
      {
        code: 'installments',
        label: 'Cuotas (parcelado)',
        description: 'Tarjeta en cuotas del BSP de Brasil.',
        apiName: 'INSTALLMENTS',
        moment: 'issue',
        pci: 'out-of-scope',
        integration: 'not-integrated',
        note: 'Sólo BSP Brasil.',
      },
      {
        code: 'card',
        label: 'Tarjeta',
        description: 'Tarjeta mandada con su número; cobra la aerolínea.',
        apiName: 'PAYMENTCARD',
        moment: 'issue',
        pci: 'out-of-scope',
        integration: 'not-integrated',
        note: 'Bloqueada a propósito en el código: nunca tocamos el número ni el CVV.',
      },
      {
        code: 'docket',
        label: 'Docket',
        description: 'Documento interno de la agencia.',
        apiName: 'DOCKET',
        moment: 'book',
        pci: 'none',
        integration: 'not-integrated',
        note: 'Sabre la admite al reservar, no al emitir.',
      },
      {
        code: 'government_travel_request',
        label: 'Solicitud de viaje oficial (GTR)',
        description: 'Paga una entidad pública.',
        apiName: 'GOVERNMENT_TRAVEL_REQUEST',
        moment: 'book',
        pci: 'none',
        integration: 'not-integrated',
        note: 'Sabre la admite al reservar, no al emitir.',
      },
    ],
  },
  {
    provider: 'travelport',
    apiVersion: 'JSON APIs Flights v11',
    reviewedAt: REVIEWED_AT,
    review: 'changed',
    reviewNote:
      'Los endpoints que usamos siguen iguales. En 2026 agregó formas de pago, Unified Checkout y corrigió las fechas límite de pago a UTC.',
    docsPath: 'docs/travelport/02-referencia-api.md',
    methods: [
      { code: 'cash', apiName: 'FormOfPaymentCash', integration: 'integrated' },
      {
        code: 'invoice',
        apiName: 'FormOfPaymentInvoice',
        integration: 'partial',
        note: 'Sólo GDS: una reserva NDC no se emite con factura. Exige el número de factura en la cuenta. Falta probarla antes de encenderla.',
      },
      {
        code: 'cash_non_refundable',
        label: 'Efectivo no reembolsable',
        description: 'Efectivo marcado como no reembolsable por la agencia.',
        apiName: 'FormOfPaymentCash · agentNonRefundableInd',
        moment: 'issue',
        pci: 'none',
        integration: 'not-integrated',
        note: 'Sólo GDS.',
      },
      {
        code: 'check',
        label: 'Cheque',
        description: 'Cheque entregado a la agencia.',
        apiName: 'FormOfPaymentCheck',
        moment: 'issue',
        pci: 'none',
        integration: 'not-integrated',
        note: 'Sólo GDS.',
      },
      {
        code: 'card',
        label: 'Tarjeta',
        description: 'Tarjeta del cliente o de la agencia, mandada con su número.',
        apiName: 'FormOfPaymentPaymentCard',
        moment: 'issue',
        pci: 'out-of-scope',
        integration: 'not-integrated',
        note: 'GDS y NDC. No se encontró un checkout alojado de Travelport.',
      },
      {
        code: 'card_installments',
        label: 'Tarjeta en cuotas',
        description: 'Tarjeta con cuotas, incluidos los Pagos Parcelados de Brasil.',
        apiName: 'FormOfPaymentPaymentCard · ExtendedPayment',
        moment: 'issue',
        pci: 'out-of-scope',
        integration: 'not-integrated',
        note: 'Qué aerolíneas las aceptan no es público.',
      },
      {
        code: 'iata_easypay',
        label: 'IATA EasyPay',
        description: 'Monedero prepago de IATA de la agencia.',
        apiName: 'FormOfPaymentPaymentCard · CardCode=EP',
        moment: 'issue',
        pci: 'out-of-scope',
        integration: 'not-integrated',
        note: 'El número pasa por nuestro servidor: se trata como tarjeta hasta que un asesor PCI diga otra cosa.',
      },
      {
        code: 'flight_pass',
        label: 'Flight Pass de Air Canada',
        description: 'Pase prepago de Air Canada.',
        apiName: 'FormOfPaymentFlightPass',
        moment: 'issue',
        pci: 'none',
        integration: 'not-integrated',
        note: 'Sólo NDC de Air Canada.',
      },
      {
        code: 'agency_account',
        label: 'Cuenta de la agencia',
        description: 'Cuenta preestablecida a la que se factura.',
        apiName: 'FormOfPaymentAgencyAccount',
        moment: 'issue',
        pci: 'unknown',
        integration: 'unconfirmed',
        note: 'El portal la nombra sin decir si vale en GDS o NDC. Preguntar a Travelport.',
      },
      {
        code: 'bsp',
        label: 'Cuenta BSP',
        description: 'Forma de pago BSP con número de cuenta.',
        apiName: 'FormOfPaymentBSP',
        moment: 'issue',
        pci: 'unknown',
        integration: 'unconfirmed',
        note: 'El ejemplo del portal parece un número de tarjeta. Preguntar a Travelport.',
      },
      {
        code: 'document',
        label: 'Documento previo (EMD, MCO o tiquete)',
        description: 'Paga con el valor de un documento ya emitido.',
        apiName: 'FormOfPaymentDocument',
        moment: 'issue',
        pci: 'none',
        integration: 'unconfirmed',
        note: 'Preguntar a Travelport en qué casos vale.',
      },
      {
        code: 'virtual_payment_account',
        label: 'Cuenta de pago virtual',
        description: 'Travelport la nombra sin describirla.',
        apiName: 'FormOfPaymentVirtualPaymentAccount',
        moment: 'issue',
        pci: 'unknown',
        integration: 'unconfirmed',
        note: 'Preguntar a Travelport.',
      },
    ],
  },
  {
    provider: 'despegar-hotels',
    apiVersion: 'v3',
    reviewedAt: REVIEWED_AT,
    review: 'changed',
    reviewNote:
      'Las formas de pago siguen iguales. Desde diciembre la cancelación sólo confirma que recibió la solicitud: la reserva se da por cancelada cuando Despegar la muestra así.',
    docsPath: 'docs/despegar/01-api-v3-referencia.md',
    methods: [
      {
        code: 'current_account',
        apiName: 'CURRENT_ACCOUNT',
        integration: 'integrated',
        note: 'Es la que se usa por defecto. Necesita saldo en la cuenta de Despegar.',
      },
      {
        code: 'deferred',
        apiName: 'DEFERRED (REMOTE)',
        integration: 'partial',
        note: 'Se elige en la cuenta de Despegar. Falta la pantalla para completar el pago de la reserva en espera.',
      },
      {
        code: 'card_token',
        apiName: 'ONE_CARD · secure_token',
        integration: 'partial',
        note: 'Falta el tokenizador: Koin pide número y CVV en el servidor salvo que su SDK sirva para Despegar. Confirmar antes de usarla.',
      },
      {
        code: 'points',
        label: 'Puntos',
        description: 'Canje de puntos del programa de lealtad.',
        apiName: 'input_points · loyalty_data',
        moment: 'book',
        pci: 'none',
        integration: 'not-integrated',
        note: 'La documentación sólo la muestra combinada con tarjeta.',
      },
      {
        code: 'cash',
        label: 'Efectivo',
        description: 'Apareció en la cuenta de sandbox.',
        apiName: 'CASH',
        moment: 'book',
        pci: 'none',
        integration: 'unconfirmed',
        note: 'No está en la documentación oficial. Preguntar a Despegar.',
      },
    ],
  },
  {
    provider: 'tbo-hotels',
    apiVersion: 'Hotel API V2.1',
    reviewedAt: REVIEWED_AT,
    review: 'unverifiable',
    reviewNote:
      'TBO no publica su documentación: el código coincide con el PDF que tenemos. Hay que pedirles el vigente y compararlo.',
    docsPath: 'docs/tbo/03-prebook-y-book.md',
    methods: [
      {
        code: 'agency_limit',
        label: 'Cupo de la agencia',
        description: 'TBO descuenta la reserva del cupo de la cuenta.',
        apiName: 'PaymentMode=Limit',
        moment: 'book',
        pci: 'none',
        integration: 'settlement',
        note: 'Es la única que usamos: se controla encendiendo o apagando TBO.',
      },
      {
        code: 'new_card',
        label: 'Tarjeta nueva',
        description: 'TBO cobra a una tarjeta mandada con número y CVV.',
        apiName: 'PaymentMode=NewCard',
        moment: 'book',
        pci: 'out-of-scope',
        integration: 'not-integrated',
        note: 'Bloqueada a propósito en el código: nunca tocamos el número ni el CVV.',
      },
      {
        code: 'saved_card',
        label: 'Tarjeta guardada en TBO',
        description: 'TBO cobra a una tarjeta que ya tiene guardada, pero pide el CVV.',
        apiName: 'PaymentMode=SavedCard',
        moment: 'book',
        pci: 'out-of-scope',
        integration: 'not-integrated',
        note: 'Bloqueada a propósito en el código: el CVV pasaría por nuestro servidor.',
      },
    ],
  },
  {
    provider: 'agent-cars',
    apiVersion: 'v2',
    reviewedAt: REVIEWED_AT,
    review: 'unverifiable',
    reviewNote:
      'La guía exige iniciar sesión en el portal de AgentCars; la última lectura es del 2026-09-30. El cambio de errores de octubre ya está en el código.',
    docsPath: 'docs/cars/agentcars-api-reference.md',
    methods: [
      {
        code: 'prepaid',
        apiName: 'paymentType=ppd',
        integration: 'integrated',
        note: 'Preguntar a AgentCars cómo le cobra a la agencia: crédito, depósito o factura.',
      },
      {
        code: 'pay_at_destination',
        apiName: 'paymentType=pod',
        integration: 'integrated',
        moment: 'destination',
        note: 'El cliente le paga todo a la arrendadora en el mostrador: la cartera de la agencia no retiene nada.',
      },
    ],
  },
  {
    provider: 'despegar-activities',
    apiVersion: 'v3',
    reviewedAt: REVIEWED_AT,
    review: 'changed',
    reviewNote:
      'Las rutas siguen iguales; Despegar editó la guía y las compras de Orlando en diciembre. Nunca se probó contra la API: la clave de sandbox no tiene acceso.',
    docsPath: 'docs/despegar/03-actividades-api.md',
    methods: [
      {
        code: 'current_account',
        apiName: 'CURRENT_ACCOUNT',
        integration: 'partial',
        note: 'Falta que Despegar dé acceso a la API de actividades y probarla.',
      },
      {
        code: 'card_token',
        label: 'Tarjeta tokenizada',
        description: 'Tarjeta que llega como token, con cuotas según el plan.',
        apiName: 'ONE_CARD · secure_token',
        moment: 'book',
        pci: 'unknown',
        integration: 'not-integrated',
        note: 'El alcance PCI depende de dónde se genere el token, igual que en hoteles.',
      },
      {
        code: 'points',
        label: 'Puntos',
        description: 'Canje de puntos del programa de lealtad.',
        apiName: 'Points',
        moment: 'book',
        pci: 'none',
        integration: 'not-integrated',
        note: 'No está documentado cómo reservar sólo con puntos.',
      },
    ],
  },
];

function complete(study: StudyEntry): ProviderPaymentStudy {
  const governed = GOVERNANCE_CATALOG.find((p) => p.code === study.provider);
  if (governed === undefined) throw new Error(`«${study.provider}» no está en el catálogo`);
  return {
    ...study,
    label: governed.label,
    vertical: governed.vertical,
    methods: study.methods.map((m): PaymentOffer => {
      if ('label' in m) return m;
      const method = governed.paymentMethods.find((g) => g.code === m.code);
      if (method === undefined) {
        throw new Error(`«${study.provider} / ${m.code}» no está en el catálogo`);
      }
      return {
        ...m,
        label: method.label,
        description: method.description,
        pci: method.pci,
        moment: m.moment ?? MOMENT_OF_USE[method.use],
      };
    }),
  };
}

/** Un estudio por proveedor del catálogo, en su orden. */
export const PROVIDER_PAYMENT_STUDIES: readonly ProviderPaymentStudy[] = STUDY.map(complete);

/** ¿Tiene interruptor? Sólo lo que el catálogo gobierna. */
export function isSwitchable(offer: Pick<PaymentOffer, 'integration'>): boolean {
  return offer.integration === 'integrated' || offer.integration === 'partial';
}

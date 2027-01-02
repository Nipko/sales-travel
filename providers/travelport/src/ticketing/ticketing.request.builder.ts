import type { ReservationOfferSummary } from '../booking/reservation.mapper';

export const formOfPaymentPath = (workbenchId: string): string =>
  `air/payment/reservationworkbench/${encodeURIComponent(workbenchId)}/formofpayment`;
/** `paymentoffer`, no `payment`: así lo publica Travelport (`APIRef_AddPayment`). */
export const paymentPath = (workbenchId: string): string =>
  `air/paymentoffer/reservationworkbench/${encodeURIComponent(workbenchId)}/payments`;
/** Anulación en lote, sin `/air`. Sirve en BSP; la anulación de un solo tiquete es sólo ARC. */
export const BATCH_VOID_PATH = 'documents/void';

/**
 * Formas de pago de emisión que este ACL sabe armar. Ninguna lleva tarjeta (PCI SAQ-A).
 * `CHECK` existe en Travelport (sólo GDS) pero no en el puerto de dominio, que conoce
 * `CASH | ON_ACCOUNT | INVOICE`; `ON_ACCOUNT` no tiene equivalente documentado y no se ofrece.
 */
export const TRAVELPORT_TICKETING_FOPS = ['CASH', 'INVOICE'] as const;
export type TravelportTicketingFop = (typeof TRAVELPORT_TICKETING_FOPS)[number];

const FOP_ID = 'formOfPayment_1';

/**
 * Forma del DevKit v26.11.1: `@type` en la raíz (`FormOfPaymentCash` / `FormOfPaymentInvoice`).
 * La factura exige `InvoiceNumber`: el adapter no llega aquí sin él.
 */
export function buildFormOfPaymentRequest(
  fop: TravelportTicketingFop,
  invoiceNumber?: string,
): Record<string, unknown> {
  if (fop === 'INVOICE') {
    return {
      '@type': 'FormOfPaymentInvoice',
      id: FOP_ID,
      FormOfPaymentRef: FOP_ID,
      ...(invoiceNumber === undefined ? {} : { InvoiceNumber: invoiceNumber }),
    };
  }
  return { '@type': 'FormOfPaymentCash', id: FOP_ID, FormOfPaymentRef: FOP_ID };
}

/**
 * Un pago por el total de las ofertas de la reserva, con la forma de pago recién agregada. Una
 * FOP por pedido (regla de Travelport). Cada oferta va con su `id` local (`offer_1`) y su
 * identificador, como en el DevKit.
 */
export function buildPaymentRequest(
  formOfPaymentId: string,
  offers: readonly ReservationOfferSummary[],
): Record<string, unknown> {
  const currency = offers[0]!.currency;
  const totalMinor = offers.reduce((s, o) => s + Math.round(o.totalMajor * 100), 0);
  return {
    '@type': 'Payment',
    id: 'payment_1',
    Amount: { code: currency, minorUnit: 2, currencySource: 'Charged', value: totalMinor / 100 },
    FormOfPaymentIdentifier: {
      id: FOP_ID,
      FormOfPaymentRef: FOP_ID,
      Identifier: { authority: 'Travelport', value: formOfPaymentId },
    },
    OfferIdentifier: offers.map((o, i) => {
      const localId = o.localId ?? `offer_${i + 1}`;
      return {
        id: localId,
        offerRef: localId,
        Identifier: { authority: 'Travelport', value: o.id },
      };
    }),
  };
}

/**
 * Sólo los tipos de documento que la reserva tiene: pedir `EMD` en una reserva sin EMD hace que
 * Travelport rechace el lote entero con 2999 «VOID NOT SUPPORTED FOR REQUESTED DOCUMENT TYPE» y no
 * anule ni el tiquete (pp, 2026-12-10).
 */
export function buildBatchVoidRequest(
  locator: string,
  opts: { readonly withEmd?: boolean } = {},
): Record<string, unknown> {
  return {
    locator: { value: locator },
    documentVoid: [
      { documentType: 'Ticket' },
      ...(opts.withEmd === true ? [{ documentType: 'EMD' }] : []),
    ],
  };
}

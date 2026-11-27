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

export function buildFormOfPaymentRequest(
  fop: TravelportTicketingFop,
  invoiceNumber?: string,
): Record<string, unknown> {
  if (fop === 'INVOICE') {
    return {
      FormOfPaymentInvoice: {
        '@type': 'FormOfPaymentInvoice',
        id: 'fop_1',
        ...(invoiceNumber === undefined ? {} : { InvoiceNumber: invoiceNumber }),
      },
    };
  }
  return { FormOfPaymentCash: { '@type': 'FormOfPaymentCash', id: 'fop_1' } };
}

/**
 * Un pago por el total de las ofertas de la reserva, con la forma de pago recién agregada. Una
 * FOP por pedido (regla de Travelport).
 */
export function buildPaymentRequest(
  formOfPaymentId: string,
  offers: readonly ReservationOfferSummary[],
): Record<string, unknown> {
  const currency = offers[0]!.currency;
  const totalMinor = offers.reduce((s, o) => s + Math.round(o.totalMajor * 100), 0);
  return {
    Payment: {
      '@type': 'Payment',
      id: 'pay_1',
      Amount: { code: currency, value: totalMinor / 100 },
      FormOfPaymentIdentifier: { Identifier: { value: formOfPaymentId } },
      OfferIdentifier: offers.map((o, i) => ({ id: `off_${i + 1}`, Identifier: { value: o.id } })),
    },
  };
}

export function buildBatchVoidRequest(locator: string): Record<string, unknown> {
  return {
    locator: { value: locator },
    documentVoid: [{ documentType: 'Ticket' }, { documentType: 'EMD' }],
  };
}

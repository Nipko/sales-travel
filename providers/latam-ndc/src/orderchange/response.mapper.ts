import type { OrderPayResult } from '@sales-travel/domain';
import { LatamPayOutcomeUnknownError } from '../errors';
import { mapOrderView } from '../ordermanage/response.mappers';
import { latamErrors, pick, text } from '../xml';

export const ORDER_PAYMENT_PATH = '/ndc/v192/order/change/payment';

/**
 * `OrderViewRS` del pago (`/order/change/payment`, `[portal:/ndc/order-change-pay-later]`).
 *
 * El estado se traduce al de la plataforma (ver `normalizeLatamOrderStatus`):
 * - `CLOSED` → pagada y emitida → `ticketed`.
 * - `FROZEN` → LATAM rechazó el pago: NO es éxito, aunque la orden siga viva para reintentar.
 * - `OPENED` → pago todavía en proceso → `confirmed`, con aviso para releer.
 *
 * Antes `status` llevaba `CLOSED` tal cual y `orders.service` lo guardaba en `orders.status`.
 *
 * `success: false` sólo cuando LATAM dijo que no (`<Error>` en un 2xx/4xx, o `FROZEN`). Un 5xx con
 * `<Error>`, un cuerpo sin raíz o sin `Order` LANZAN {@link LatamPayOutcomeUnknownError}: el cobro
 * pudo haberse aplicado, y un «rechazado» invitaba a pagar de nuevo.
 */
export function mapOrderChangePaymentResponse(raw: unknown, httpStatus: number): OrderPayResult {
  const root = pick(raw, 'IATA_OrderViewRS', 'OrderViewRS', 'IATA_OrderChangeRS');
  if (!root) throw unknown(httpStatus, 'respuesta sin raíz OrderViewRS');

  const errors = latamErrors(root);
  if (errors.length > 0) {
    const msg = errors.map((e) => `LATAM error ${e.code}: ${e.desc}`).join(' | ');
    if (httpStatus >= 500) throw unknown(httpStatus, msg);
    return { success: false, warnings: [msg], error: msg };
  }

  const response = pick(root, 'Response');
  const order = pick(response, 'Order') as Record<string, unknown> | undefined;
  if (!order) throw unknown(httpStatus, 'OrderViewRS sin Order');

  const view = mapOrderView(response, order, 'payment');
  const rawStatus = text(order.StatusCode)?.toUpperCase();

  if (rawStatus === 'FROZEN') {
    return {
      success: false,
      ...(view.orderId ? { orderId: view.orderId } : {}),
      status: 'confirmed',
      warnings: view.warnings,
      error:
        'LATAM rechazó el pago. La reserva sigue activa: puedes intentar con otro medio de pago.',
    };
  }

  const warnings = [...view.warnings];
  if (rawStatus === 'OPENED') {
    warnings.push('El pago sigue en proceso en LATAM. Consulta el estado en unos minutos.');
  }

  return {
    success: true,
    ...(view.orderId ? { orderId: view.orderId } : {}),
    ...(view.status ? { status: view.status } : {}),
    warnings,
  };
}

function unknown(httpStatus: number, detail: string): LatamPayOutcomeUnknownError {
  return new LatamPayOutcomeUnknownError(httpStatus, detail, ORDER_PAYMENT_PATH);
}

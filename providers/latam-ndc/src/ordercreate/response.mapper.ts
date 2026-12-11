import type { OrderCreateResult, ProviderIssue } from '@sales-travel/domain';
import { LatamOrderCreateOutcomeUnknownError } from '../errors';
import { latamErrors, latamWarnings, money, pick, text } from '../xml';

/** Categoría con la que se etiquetan las incidencias que nacen de este ACL, no del proveedor. */
const ADAPTER = 'LATAM_NDC_ADAPTER';
/** Categoría de las incidencias que sí vienen del cuerpo de LATAM. */
const PROVIDER = 'LATAM_NDC';

/** «A reprice has occurred. The confirmation time ends in 15 minutes» (`[portal:/ndc/bnpl]`). */
export const LATAM_REPRICE_WARNING = '70K';

export const ORDER_CREATE_PATH = '/ndc/v192/order/create';

/**
 * LATAM NDC no expone nada equivalente a `errorHandlingPolicy`: su `OrderCreate` confirma la
 * orden entera o no la crea. Por eso este mapper sólo produce `CONFIRMED` y `FAILED`, y nunca
 * `PARTIAL`. No es una limitación del puerto; es lo que este proveedor sabe decir.
 *
 * `FAILED` se reserva para un `<Error>` con 2xx o 4xx: LATAM recibió el pedido y dijo que no.
 * Todo lo demás que no trae una orden —un 5xx con `<Error>`, un cuerpo sin raíz, sin `Response` o
 * sin `Order`— LANZA {@link LatamOrderCreateOutcomeUnknownError}. Con `FAILED`
 * el saga cerraba sin leer (`planVerification` → `skip`) y el vendedor podía volver a reservar
 * sobre un PNR que sí se había creado.
 *
 * `pnr` lleva el `OrderID` (`LA0455440NHBO`) a propósito: es la llave con que la postventa
 * (retrieve, cancel, pay) vuelve a LATAM. El localizador de 6 letras (`BookingRef/BookingID`) sale
 * en la lectura como `airlineLocators`.
 */
export function mapOrderCreateResponse(raw: unknown, httpStatus: number): OrderCreateResult {
  const root = pick(raw, 'IATA_OrderViewRS', 'OrderViewRS', 'IATA_OrderCreateRS', 'OrderCreateRS');

  if (!root) throw unknown(httpStatus, 'respuesta sin raíz OrderViewRS');

  const errors = latamErrors(root);
  if (errors.length > 0) {
    // Un `<Error>` con 2xx o 4xx es LATAM diciendo que no (tarifa agotada, datos inválidos): es
    // la forma normal de rechazar y no puede mandar cada rechazo a conciliación. Sólo el 5xx no
    // dice si la orden llegó a crearse.
    if (httpStatus < 500) {
      return failed(errors.map((e) => issue(PROVIDER, e.code, e.desc)));
    }
    throw unknown(httpStatus, errors.map((e) => `${e.code}: ${e.desc}`).join(' | '));
  }

  const response = pick(root, 'Response');
  if (!response) throw unknown(httpStatus, 'OrderViewRS sin Response');

  const order = pick(response, 'Order') as Record<string, unknown> | undefined;
  if (!order) throw unknown(httpStatus, 'OrderViewRS sin Order');

  const orderId = text(order.OrderID);
  const warnings = latamWarnings(response);
  const issues: ProviderIssue[] = warnings.map((w) => ({
    severity: 'WARNING',
    category: PROVIDER,
    type: w.code === LATAM_REPRICE_WARNING ? 'REPRICE' : w.code,
    ...(w.desc ? { message: w.desc } : {}),
  }));
  if (!orderId) {
    // Sin OrderID hay reserva pero no tenemos con qué volver a pedirla: se reporta como
    // incidencia visible, no como éxito limpio.
    issues.push({
      severity: 'WARNING',
      category: ADAPTER,
      type: 'MISSING_ORDER_ID',
      message: 'OrderID not found in response',
    });
  }

  // Con la 70K el precio de la orden ya no es el cotizado: el total nuevo viaja en el resultado
  // para que la API pueda frenar o pedir confirmación en vez de sólo registrar un aviso. Se lee
  // del `TotalPrice` de la orden, nunca de la frase del aviso.
  const repriced = warnings.some((w) => w.code === LATAM_REPRICE_WARNING);
  const repricedTotal = repriced ? money(pick(pick(order, 'TotalPrice'), 'TotalAmount')) : null;

  return {
    outcome: 'CONFIRMED',
    orderId: orderId ?? undefined,
    pnr: orderId ?? undefined,
    items: [{ kind: 'flight', status: 'CONFIRMED' }],
    issues,
    ...(repricedTotal ? { repricedTotal } : {}),
  };
}

function unknown(httpStatus: number, detail: string): LatamOrderCreateOutcomeUnknownError {
  return new LatamOrderCreateOutcomeUnknownError(httpStatus, detail, ORDER_CREATE_PATH);
}

function failed(errs: ProviderIssue[]): OrderCreateResult {
  return { outcome: 'FAILED', items: [], issues: errs };
}

function issue(category: string, type: string, message?: string): ProviderIssue {
  return { severity: 'ERROR', category, type, ...(message ? { message } : {}) };
}

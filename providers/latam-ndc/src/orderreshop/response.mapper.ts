import type { OrderReshopResult } from '@sales-travel/domain';
import { arr, attr, latamErrors, pick, text } from '../xml';

/**
 * Relleno de `amountDue` cuando no hay monto: el puerto lo exige siempre, pero con
 * `success: false` no significa nada. Sin moneda a propósito: antes era `0 USD`, y un `0 USD` se
 * lee como «no se debe nada» en una cuenta que ni siquiera opera en dólares.
 */
const NO_AMOUNT = { amount: 0, currency: '' } as const;

function failure(message: string): OrderReshopResult {
  return {
    success: false,
    amountDue: { ...NO_AMOUNT },
    isResidualValue: false,
    warnings: [message],
    error: message,
  };
}

/**
 * Monto CON signo: en la recotización un negativo es valor residual a favor del pasajero, así que
 * no sirve `xml.money` (que descarta negativos). Sin `CurCode` o sin número no hay monto.
 */
function signedMinor(node: unknown): { minor: number; currency: string } | null {
  const raw = text(node);
  if (raw === undefined || raw.trim() === '') return null;
  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  const currency = attr(node, 'CurCode') ?? attr(node, 'Code');
  if (!currency || !/^[A-Z]{3}$/i.test(currency)) return null;
  return { minor: Math.round(value * 100), currency: currency.toUpperCase() };
}

/**
 * `OrderReshopRS` (`/order/requote`). El monto a cobrar es la SUMA de todos los
 * `RepricedOfferItem`: leer sólo el primero (lo que se hacía) subestimaba el cobro en cuanto había
 * más de un pasajero o tramo. Si algún ítem no trae monto o moneda, o las monedas no coinciden, no
 * hay monto confiable y el resultado es `success: false`; nunca se inventa `0` ni `USD`.
 */
export function mapOrderReshopResponse(raw: unknown): OrderReshopResult {
  const root = pick(raw, 'IATA_OrderReshopRS', 'OrderReshopRS');
  if (!root) return failure('Respuesta inválida de LATAM: sin OrderReshopRS.');

  const errors = latamErrors(root);
  if (errors.length > 0) {
    return failure(errors.map((e) => `LATAM error ${e.code}: ${e.desc}`).join(' | '));
  }

  const response = pick(root, 'Response');
  if (!response) return failure('Respuesta vacía de LATAM: sin Response.');

  const repricedOffer = arr(pick(pick(response, 'ReshopResults'), 'RepricedOffer'))[0];
  if (!repricedOffer) return failure('LATAM no devolvió una oferta recotizada.');

  const items = arr(pick(repricedOffer, 'RepricedOfferItem'));
  if (items.length === 0) return failure('LATAM no devolvió el monto de la recotización.');

  const amounts = items.map((item) => signedMinor(pick(pick(item, 'TotalPrice'), 'TotalAmount')));
  const valid = amounts.filter((a): a is NonNullable<typeof a> => a !== null);
  if (valid.length !== amounts.length) {
    return failure('LATAM no devolvió el monto o la moneda de la recotización.');
  }
  const currency = valid[0]?.currency;
  if (!currency || valid.some((a) => a.currency !== currency)) {
    return failure('LATAM devolvió la recotización en monedas distintas.');
  }

  const totalMinor = valid.reduce((sum, a) => sum + a.minor, 0);
  const offerRefId = text(pick(repricedOffer, 'OfferRefID'));

  return {
    success: true,
    ...(offerRefId ? { offerRefId } : {}),
    amountDue: { amount: totalMinor / 100, currency },
    isResidualValue: totalMinor < 0,
    warnings: [],
  };
}

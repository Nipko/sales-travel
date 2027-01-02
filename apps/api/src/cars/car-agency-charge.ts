import type { Money } from '@sales-travel/canonical';

/** La parte de la tarifa que AgentCars le cobra a la agencia al reservar. */
export interface CarAgencyCharge {
  /** Lo que el cliente paga aparte en el mostrador, en unidades menores: no se retiene. */
  readonly atCounterMinor: number;
}

/**
 * Qué le cobra AgentCars a la agencia por esta tarifa, o `undefined` si nada (decisión del founder
 * del 2027-01-02, CAMP-166): con pago en destino el cliente le paga todo a la arrendadora, y una
 * tarifa prepagada entera en el mostrador es lo mismo.
 *
 * `tax` es lo que el checkout muestra como «en el mostrador». En otra moneda no se puede restar: se
 * toma todo como prepagado, que retiene de más y no de menos.
 */
export function carAgencyCharge(
  paymentType: string,
  total: Money,
  tax: Money,
): CarAgencyCharge | undefined {
  if (paymentType === 'pod') return undefined;
  const atCounterMinor = tax.currency === total.currency ? Math.max(0, tax.amountMinor) : 0;
  return atCounterMinor < total.amountMinor ? { atCounterMinor } : undefined;
}

/** ¿La oferta guardada en la orden es de un auto con pago en destino? */
export function isPayAtDestinationCar(selectedOffer: unknown): boolean {
  return (
    typeof selectedOffer === 'object' &&
    selectedOffer !== null &&
    (selectedOffer as { paymentType?: unknown }).paymentType === 'pod'
  );
}

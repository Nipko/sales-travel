import type { ServiceItem, ServiceListResult } from '@sales-travel/domain';
import { arr, latamErrors, money, pick, text } from '../xml';

/**
 * `ServiceListRS`. Un servicio sin monto o sin moneda legibles NO se lista: el puerto exige
 * precio, y el relleno de antes (`0 USD`) mostraba como gratis —y en dólares— un equipaje que
 * LATAM cobra en la moneda de la cuenta.
 */
export function mapServiceListResponse(raw: unknown): ServiceListResult {
  const root = pick(raw, 'IATA_ServiceListRS', 'ServiceListRS');

  if (!root) {
    return { services: [], warnings: ['No root element in ServiceList response.'] };
  }

  const errors = latamErrors(root);
  if (errors.length > 0) {
    return {
      services: [],
      warnings: errors.map((e) => `LATAM error ${e.code}: ${e.desc}`),
    };
  }

  const response = pick(root, 'Response') as Record<string, unknown> | undefined;
  if (!response) {
    return { services: [], warnings: ['No Response element.'] };
  }

  const aLaCarte = pick(response, 'ALaCarteOffer') as Record<string, unknown> | undefined;
  if (!aLaCarte) {
    return { services: [], warnings: ['No ALaCarteOffer in response.'] };
  }

  const items = arr(pick(aLaCarte, 'ALaCarteOfferItem'));
  const services: ServiceItem[] = [];
  const warnings: string[] = [];

  for (const item of items) {
    const node = item as Record<string, unknown>;
    const offerItemId = text(node.OfferItemID) ?? '';
    const service = node.Service as Record<string, unknown> | undefined;
    const serviceId = service ? (text(service.ServiceID) ?? '') : '';
    const serviceDefinitionId = service ? (text(service.ServiceDefinitionRefID) ?? '') : '';

    const taxonomy = node.ServiceTaxonomy as Record<string, unknown> | undefined;
    const description = taxonomy
      ? (text(taxonomy.DescText) ?? serviceDefinitionId)
      : serviceDefinitionId;

    const eligibility = node.Eligibility as Record<string, unknown> | undefined;
    const paxRefIds: string[] = [];
    if (eligibility) {
      const refs = arr(eligibility.PaxRefID);
      for (const ref of refs) {
        const id = text(ref);
        if (id) paxRefIds.push(id);
      }
    }

    const journeyRefId = eligibility
      ? text((eligibility.FlightAssociations as Record<string, unknown>)?.PaxJourneyRefID)
      : undefined;

    const price = money(pick(node.UnitPrice, 'TotalAmount'));
    if (!price) {
      warnings.push(`Servicio ${offerItemId || serviceDefinitionId} sin precio legible: omitido.`);
      continue;
    }

    const cancelRestrictions = node.CancelRestrictions as Record<string, unknown> | undefined;
    const cancellable = cancelRestrictions
      ? String(cancelRestrictions.AllowedModificationInd).toLowerCase() === 'true'
      : false;

    services.push({
      offerItemId,
      serviceId,
      serviceDefinitionId,
      description,
      journeyRefId,
      paxRefIds,
      price: { amount: price.amountMinor / 100, currency: price.currency },
      cancellable,
    });
  }

  return { services, warnings };
}

import { TravelportBusinessError } from '@sales-travel/travelport';
import { describe, expect, it } from 'vitest';
import { humanizeTravelportError } from './travelport-errors';

const error = (path: string, sourceCode: string) =>
  new TravelportBusinessError(path, [{ severity: 'ERROR', sourceId: '1G', sourceCode }]);

describe('humanizeTravelportError', () => {
  it('cotizar con un catálogo de búsqueda vencido dice qué hacer (CAMP-31)', () => {
    expect(
      humanizeTravelportError(error('air/price/offers/buildfromcatalogproductofferings', '9016')),
    ).toBe(
      'Esta tarifa de Travelport ya no se puede cotizar: la búsqueda que la trajo venció. Vuelve a buscar para ver el precio vigente.',
    );
  });

  it('otro rechazo sigue diciendo sus códigos', () => {
    expect(humanizeTravelportError(error('air/book/reservation/reservations/X', '4001'))).toBe(
      'Travelport rechazó la operación (código 1G/4001).',
    );
  });
});

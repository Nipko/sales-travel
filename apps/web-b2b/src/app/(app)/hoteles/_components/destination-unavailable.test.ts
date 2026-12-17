import { describe, expect, it } from 'vitest';

import {
  destinationUnavailableReason,
  destinationUnavailableView,
} from './destination-unavailable';

describe('destinationUnavailableReason', () => {
  it('reconoce sólo los motivos del API', () => {
    expect(destinationUnavailableReason('CATALOG_NOT_SYNCED')).toBe('CATALOG_NOT_SYNCED');
    expect(destinationUnavailableReason('CITY_LOAD_FAILED')).toBe('CITY_LOAD_FAILED');
    expect(destinationUnavailableReason('OFFER_UNAVAILABLE')).toBeUndefined();
    expect(destinationUnavailableReason(undefined)).toBeUndefined();
  });
});

describe('destinationUnavailableView', () => {
  it('catálogo sin sincronizar: nombra el lugar y ofrece cambiar de destino, no reintentar', () => {
    const view = destinationUnavailableView(
      'CATALOG_NOT_SYNCED',
      'Miches, El Seibo, República Dominicana',
    );
    expect(view.title).toBe('Todavía no tenemos los hoteles de Miches');
    expect(view.primary).toBe('change-destination');
    expect(view.tips.length).toBeGreaterThan(0);
  });

  it('sin destino legible: un título genérico', () => {
    expect(destinationUnavailableView('CITY_WITHOUT_HOTELS', ' ').title).toBe(
      'Este destino no tiene hoteles disponibles por ahora',
    );
  });

  it('una carga que falló invita a reintentar', () => {
    const view = destinationUnavailableView('CITY_LOAD_FAILED', 'Cancún, Quintana Roo, México');
    expect(view.title).toBe('No pudimos traer los hoteles de Cancún');
    expect(view.primary).toBe('retry');
  });
});

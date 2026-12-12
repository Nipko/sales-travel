import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { CarsService } from './cars.service.js';

/*
 * Con AgentCars apagado para la agencia (gobierno / kill-switch), nada que venda o active llega al
 * proveedor: ni las tarifas, ni el detalle de una tarifa, ni las oficinas, ni activar una reserva en
 * espera. Consultar una reserva hecha y el reporte diario siguen: la agencia tiene que poder ver lo
 * que ya vendió y atender al cliente.
 */

const TENANT = '11111111-1111-4111-8111-111111111111';

function setup(enabled: boolean) {
  const adapter = {
    findOffices: vi.fn(() => Promise.resolve([])),
    getRates: vi.fn(() => Promise.resolve([])),
    getRateDetail: vi.fn(() => Promise.resolve({})),
    release: vi.fn(() => Promise.resolve({ confirmationCode: 'ABC123', status: 'confirmed' })),
    myReservation: vi.fn(() => Promise.resolve({ confirmationCode: 'ABC123' })),
    getDailyReport: vi.fn(() => Promise.resolve([])),
  };
  const factory = {
    forTenant: vi.fn(() => Promise.resolve(adapter)),
    ownsAccount: vi.fn(() => Promise.resolve(true)),
  };
  const orders = {
    findByProviderOrderId: vi.fn(() =>
      Promise.resolve({ id: 'order-1', provider_order_id: 'ABC123' }),
    ),
  };
  const governance = { isEnabled: vi.fn(() => Promise.resolve(enabled)) };
  const service = new CarsService(
    factory as never,
    {} as never,
    {} as never,
    orders as never,
    {} as never,
    {} as never,
    governance as never,
  );
  vi.spyOn(
    service as unknown as { resolveSource: () => Promise<string> },
    'resolveSource',
  ).mockResolvedValue('CO');
  return { service, adapter };
}

describe('CarsService: el gobierno de AgentCars en las operaciones de venta', () => {
  it('apagado: tarifas, detalle, oficinas y activación son 403 y no llegan al proveedor', async () => {
    const { service, adapter } = setup(false);
    const calls: Promise<unknown>[] = [
      service.getRates(TENANT, { country: 'US' }),
      service.getRateDetail(TENANT, { uniqid: 'u', paymentType: 'ppd', rateType: '7' }),
      service.findOffices(TENANT, { distance: 10, cityCode: 'MIA' }),
      service.release(TENANT, { lastName: 'García', referenceCode: 'ABC123' }),
    ];
    for (const call of calls) await expect(call).rejects.toBeInstanceOf(ForbiddenException);
    expect(adapter.getRates).not.toHaveBeenCalled();
    expect(adapter.getRateDetail).not.toHaveBeenCalled();
    expect(adapter.findOffices).not.toHaveBeenCalled();
    expect(adapter.release).not.toHaveBeenCalled();
  });

  it('apagado: consultar una reserva propia y el reporte diario siguen', async () => {
    const { service, adapter } = setup(false);
    await service.myReservation(TENANT, { lastName: 'García', confirmationCode: 'ABC123' });
    await service.getDailyReport(TENANT, {});
    expect(adapter.myReservation).toHaveBeenCalledTimes(1);
    expect(adapter.getDailyReport).toHaveBeenCalledTimes(1);
  });

  it('encendido: las de venta llegan al proveedor', async () => {
    const { service, adapter } = setup(true);
    await service.getRates(TENANT, { country: 'US' });
    await service.getRateDetail(TENANT, { uniqid: 'u', paymentType: 'ppd', rateType: '7' });
    await service.release(TENANT, { lastName: 'García', referenceCode: 'ABC123' });
    expect(adapter.getRates).toHaveBeenCalledTimes(1);
    expect(adapter.getRateDetail).toHaveBeenCalledTimes(1);
    expect(adapter.release).toHaveBeenCalledTimes(1);
  });
});

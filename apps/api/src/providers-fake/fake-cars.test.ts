import { AgentCarsApiError, type CarSearchQuery } from '@sales-travel/agent-cars';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentCarsProviderFactory } from '../providers-agent-cars/agent-cars.factory.js';
import type { ProviderCredentialsService } from '../provider-credentials/provider-credentials.service.js';
import { FakeCarsAdapter } from './fake-cars.js';

const busqueda = (extra: Partial<CarSearchQuery> = {}): CarSearchQuery => ({
  pickUpLocation: 'BOG',
  dropOffLocation: 'BOG',
  pickUpDate: '2027-03-10',
  dropOffDate: '2027-03-13',
  pickUpHour: '10:00',
  dropOffHour: '10:00',
  rateType: 'best',
  country: 'CO',
  ...extra,
});

async function reservar(adapter: FakeCarsAdapter, lastName: string, onHold?: boolean) {
  const sel = await adapter.getSelection({ ...busqueda(), companyCode: 'FK', sippCode: 'ECMN' });
  return adapter.confirm({
    uniqid: sel.uniqid,
    paymentType: 'ppd',
    rateType: 'best',
    companyCode: 'FK',
    sippCode: 'ECMN',
    pickUpLocation: 'BOG',
    dropOffLocation: 'BOG',
    pickUpDate: '2027-03-10',
    dropOffDate: '2027-03-13',
    pickUpHour: '10:00',
    dropOffHour: '10:00',
    pickUpAddress: '',
    dropOffAddress: '',
    firstName: 'Ana',
    lastName,
    age: 30,
    email: 'a@b.co',
    realBase: sel.base,
    realTax: sel.tax,
    total: sel.rateAmount,
    ...(onHold === undefined ? {} : { onHold }),
  });
}

describe('FakeCarsAdapter (INF-4)', () => {
  it('sugiere sin tildes ni mayúsculas', async () => {
    const a = new FakeCarsAdapter();
    expect((await a.suggest({ query: 'medellin' })).map((l) => l.iata)).toEqual(['MDE']);
    expect(await a.suggest({ query: 'x' })).toEqual([]);
  });

  it('tres autos por días con impuesto; en Santa Marta ninguno; filtra por forma de pago', async () => {
    const a = new FakeCarsAdapter();
    const autos = await a.getMatrix(busqueda());
    expect(autos.map((o) => o.sippCode)).toEqual(['ECMN', 'CDMR', 'IFAR']);
    const eco = autos[0]!;
    expect(eco.base.amountMinor).toBe(3 * 3_500);
    expect(eco.rateAmount.amountMinor).toBe(eco.base.amountMinor + eco.tax.amountMinor);
    expect(await a.getMatrix(busqueda({ pickUpLocation: 'SMR' }))).toEqual([]);
    expect((await a.getMatrix(busqueda({ paymentType: 'pod' }))).map((o) => o.sippCode)).toEqual([
      'CDMR',
    ]);
  });

  it('el SUV cambia de precio al elegirlo; el económico no', async () => {
    const a = new FakeCarsAdapter();
    const [eco, , suv] = await a.getMatrix(busqueda());
    const q = { ...busqueda(), companyCode: 'FK' };
    const eSel = await a.getSelection({ ...q, sippCode: 'ECMN' });
    const sSel = await a.getSelection({ ...q, sippCode: 'IFAR' });
    expect(eSel.rateAmount).toEqual(eco!.rateAmount);
    expect(sSel.rateAmount.amountMinor).toBeGreaterThan(suv!.rateAmount.amountMinor);
    expect(eSel.uniqid).not.toBe(sSel.uniqid);
  });

  it('la reserva según el apellido: confirmada, en espera, on request, rechazo e incierto', async () => {
    const a = new FakeCarsAdapter();
    expect((await reservar(a, 'Ruiz')).status).toBe('confirmed');
    expect((await reservar(a, 'Ruiz', true)).status).toBe('on_hold');
    expect((await reservar(a, 'Espera')).status).toBe('on_request');
    const rechazo = await reservar(a, 'Rechazo').catch((e: unknown) => e);
    expect(rechazo).toBeInstanceOf(AgentCarsApiError);
    expect((rechazo as AgentCarsApiError).status).toBe(422);
    const incierto = await reservar(a, 'Incierto').catch((e: unknown) => e);
    expect((incierto as AgentCarsApiError).status).toBe(503);
  });

  it('consultar, activar y cancelar por apellido y código; otro apellido no la encuentra', async () => {
    const a = new FakeCarsAdapter();
    const { confirmationCode } = await reservar(a, 'Pérez', true);
    const leida = await a.myReservation({ lastName: 'perez', confirmationCode });
    expect(leida.status).toBe('On Hold');
    await expect(a.myReservation({ lastName: 'Otro', confirmationCode })).rejects.toMatchObject({
      status: 404,
    });
    expect((await a.release({ lastName: 'Pérez', referenceCode: confirmationCode })).status).toBe(
      'Confirmed',
    );
    await expect(
      a.release({ lastName: 'Pérez', referenceCode: confirmationCode }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await a.cancel({ lastName: 'Pérez', confirmationCode })).success).toBe(true);
    expect((await a.cancel({ lastName: 'Pérez', confirmationCode })).success).toBe(false);
    const reporte = await a.getDailyReport({ date: '2027-03-10' });
    expect(reporte.find((r) => r.confirmationCode === confirmationCode)?.status).toBe('Cancelled');
  });
});

describe('AgentCarsProviderFactory con el falso', () => {
  afterEach(() => vi.unstubAllEnvs());

  const resolve = vi.fn();
  const creds = { resolve } as unknown as ProviderCredentialsService;

  it('en el stack E2E entrega siempre el mismo falso, sin leer la bóveda', async () => {
    vi.stubEnv('FAKE_PROVIDERS', '1');
    vi.stubEnv('APP_VERSION', 'e2e');
    const factory = new AgentCarsProviderFactory(creds);
    const a = await factory.forTenant('t1');
    expect(a).toBeInstanceOf(FakeCarsAdapter);
    expect(await factory.forTenant('t2')).toBe(a);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('sin la variable, el real; pedido fuera del stack E2E, el arranque falla', async () => {
    vi.stubEnv('FAKE_PROVIDERS', '');
    const real = new AgentCarsProviderFactory({
      resolve: () => Promise.reject(new Error('sin bóveda en la prueba')),
    } as unknown as ProviderCredentialsService);
    await expect(real.forTenant('t1')).rejects.toThrow('sin bóveda');
    vi.stubEnv('FAKE_PROVIDERS', '1');
    vi.stubEnv('APP_VERSION', 'abc1234');
    expect(() => new AgentCarsProviderFactory(creds)).toThrow(/sólo vale en el stack E2E/);
  });
});

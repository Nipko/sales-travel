import type { OrderView } from '@sales-travel/domain';
import type { Transaction } from 'kysely';
import { describe, expect, it, vi } from 'vitest';
import type { AuditEvent, AuditService } from '../audit/audit.service.js';
import type { DB } from '../database/database.types.js';
import type { BookingHoldLedger } from '../portfolios/booking-hold.ledger.js';
import type { FlightProviderRegistry } from '../providers/flight-provider.registry.js';
import {
  CREATE_ABANDONED_MARKER,
  LIFECYCLE_READ_BATCH,
  PENDING_ABANDON_AFTER_MS,
  PENDING_READ_AFTER_MS,
} from './flight-order-lifecycle.plan.js';
import { FlightOrderLifecycleService } from './flight-order-lifecycle.service.js';
import type {
  FlightOrderLifecycleStore,
  LifecycleCandidate,
  LifecycleTransitionHook,
} from './flight-order-lifecycle.store.js';
import type { OrdersService } from './orders.service.js';

/**
 * La conciliación de reservas de vuelo vencidas o atascadas (CAMP-08), sin base ni proveedor: qué
 * se lee, qué se mueve y qué no. Lo que la base garantiza (los CAS, la RLS, qué filas elige la
 * consulta) está en `flight-order-lifecycle.integration.test.ts`.
 */

const T = '11111111-1111-4111-8111-111111111111';
const VENDEDOR = '22222222-2222-4222-8222-222222222222';
const HORA = 60 * 60_000;
const DIA = 24 * HORA;
const AHORA = Date.parse('2026-12-10T15:00:00.000Z');
const TRX = { soy: 'trx' } as unknown as Transaction<DB>;

let siguiente = 0;
function orden(extra: Partial<LifecycleCandidate> = {}): LifecycleCandidate {
  siguiente += 1;
  return {
    orderId: `00000000-0000-4000-8000-${String(siguiente).padStart(12, '0')}`,
    provider: 'sabre',
    providerAccountId: null,
    providerOrderId: `PNR${siguiente}`,
    userId: VENDEDOR,
    selectedOffer: {
      itineraries: [{ segments: [{ departureAt: '2026-11-27T07:00:00-05:00' }] }],
      provider: { environment: 'live' },
    },
    searchCriteria: { departureDate: '2026-11-27' },
    createdAt: new Date(AHORA - 20 * DIA),
    deadlineAt: null,
    ...extra,
  };
}

function vista(extra: Partial<OrderView> = {}): OrderView {
  return { found: true, airlineLocators: [], warnings: [], ...extra };
}

class SinPausa extends FlightOrderLifecycleService {
  readonly pausas: number[] = [];
  protected override pause(ms: number): Promise<void> {
    this.pausas.push(ms);
    return Promise.resolve();
  }
}

function banco(
  opts: {
    confirmadas?: LifecycleCandidate[];
    pendientes?: LifecycleCandidate[];
    lectura?: (o: { provider_order_id: string | null }) => Promise<OrderView>;
    holds?: boolean;
  } = {},
) {
  const listConfirmed = vi.fn<FlightOrderLifecycleStore['listConfirmed']>(() =>
    Promise.resolve(opts.confirmadas ?? []),
  );
  const listPending = vi.fn<FlightOrderLifecycleStore['listPending']>(() =>
    Promise.resolve(opts.pendientes ?? []),
  );
  const claim = vi.fn<FlightOrderLifecycleStore['claim']>(() => Promise.resolve(true));
  const markCancelled = vi.fn(
    async (
      _t: string,
      _o: string,
      _from: 'confirmed' | 'pending',
      hook: LifecycleTransitionHook,
    ) => {
      await hook(TRX);
      return true;
    },
  );
  const markAbandoned = vi.fn(
    async (_t: string, _o: string, _antes: Date, hook: LifecycleTransitionHook) => {
      await hook(TRX);
      return true;
    },
  );
  const store = {
    listConfirmed,
    listPending,
    claim,
    markCancelled,
    markAbandoned,
  } as unknown as FlightOrderLifecycleStore;

  const retrieveFlightOrder = vi.fn<OrdersService['retrieveFlightOrder']>((_t, row) =>
    opts.lectura ? opts.lectura(row) : Promise.resolve(vista({ status: 'CONFIRMED' })),
  );
  const orders = { retrieveFlightOrder } as unknown as OrdersService;

  const registry = {
    registeredProviders: () => [{ code: 'sabre' }, { code: 'latam' }, { code: 'sin-lectura' }],
    capabilitiesOf: (code: string) => ({ retrieve: code !== 'sin-lectura' }),
  } as unknown as FlightProviderRegistry;

  const emitWithin = vi.fn<(trx: Transaction<DB>, e: AuditEvent) => Promise<void>>(() =>
    Promise.resolve(),
  );
  const emit = vi.fn<(e: AuditEvent) => Promise<void>>(() => Promise.resolve());
  const audit = { emitWithin, emit } as unknown as AuditService;

  const settle = vi.fn<BookingHoldLedger['settle']>(() => Promise.resolve('no-hold'));
  const holds = { settle } as unknown as BookingHoldLedger;

  const service = new SinPausa(
    store,
    orders,
    registry,
    audit,
    opts.holds === false ? undefined : holds,
  );
  return {
    service,
    listConfirmed,
    listPending,
    claim,
    markCancelled,
    markAbandoned,
    retrieveFlightOrder,
    emitWithin,
    emit,
    settle,
  };
}

describe('FlightOrderLifecycleService — confirmadas sin emitir', () => {
  it('sólo busca confirmadas de proveedores que saben leer; las pendientes, de todos', async () => {
    const b = banco();
    await b.service.sweepTenant(T, AHORA);
    expect(b.listConfirmed).toHaveBeenCalledWith(
      T,
      ['sabre', 'latam'],
      new Date(AHORA),
      LIFECYCLE_READ_BATCH,
    );
    expect(b.listPending.mock.calls[0]?.[1]).toEqual(['sabre', 'latam', 'sin-lectura']);
  });

  it('salida pasada y el proveedor la da por cancelada: pasa a cancelled con su evento y libera la retención', async () => {
    const o = orden();
    const b = banco({
      confirmadas: [o],
      lectura: () => Promise.resolve(vista({ status: 'cancelled' })),
    });

    const report = await b.service.sweepTenant(T, AHORA);

    expect(b.claim).toHaveBeenCalledWith(T, o.orderId, new Date(AHORA));
    expect(b.retrieveFlightOrder).toHaveBeenCalledWith(T, {
      id: o.orderId,
      provider: 'sabre',
      provider_account_id: null,
      provider_order_id: o.providerOrderId,
    });
    expect(b.markCancelled.mock.calls[0]?.slice(0, 3)).toEqual([T, o.orderId, 'confirmed']);
    expect(b.emitWithin).toHaveBeenCalledWith(TRX, {
      eventType: 'OrderLifecycleReconciled',
      tenantId: T,
      actorUserId: null,
      aggregateType: 'order',
      aggregateId: o.orderId,
      payload: {
        provider: 'sabre',
        source: 'lifecycle-sweep',
        previous: 'confirmed',
        current: 'cancelled',
        reason: 'provider-cancelled',
        trigger: 'departed',
        providerStatus: 'CANCELLED',
        testContent: false,
      },
    });
    // Ni el localizador ni datos del pasajero en el evento.
    expect(JSON.stringify(b.emitWithin.mock.calls)).not.toContain(o.providerOrderId);
    expect(b.settle).toHaveBeenCalledWith(T, o.orderId, VENDEDOR);
    expect(report).toMatchObject({ examined: 1, read: 1, cancelled: 1, unchanged: 0 });
  });

  it('plazo vencido con la salida por delante: el disparador es el plazo', async () => {
    const o = orden({
      selectedOffer: {
        itineraries: [{ segments: [{ departureAt: '2027-01-15T07:00:00-05:00' }] }],
      },
      deadlineAt: new Date(AHORA - 3 * HORA),
    });
    const b = banco({
      confirmadas: [o],
      lectura: () => Promise.resolve(vista({ status: 'VOID' })),
    });
    await b.service.sweepTenant(T, AHORA);
    expect(b.emitWithin.mock.calls[0]?.[1].payload).toMatchObject({ trigger: 'deadline-passed' });
  });

  it.each([
    ['viva', vista({ status: 'CONFIRMED' })],
    ['inexistente', vista({ found: false })],
    ['con tiquetes', vista({ status: 'CANCELLED', ticketNumbers: ['1234567890123'] })],
  ])('si el proveedor la ve %s no se inventa estado', async (_caso, lectura) => {
    const b = banco({ confirmadas: [orden()], lectura: () => Promise.resolve(lectura) });
    const report = await b.service.sweepTenant(T, AHORA);
    expect(b.markCancelled).not.toHaveBeenCalled();
    expect(b.emitWithin).not.toHaveBeenCalled();
    expect(b.settle).not.toHaveBeenCalled();
    expect(report).toMatchObject({ examined: 1, read: 1, unchanged: 1, cancelled: 0 });
  });

  it('si el proveedor no contesta no cambia nada y se reintenta en el próximo intervalo', async () => {
    const b = banco({
      confirmadas: [orden()],
      lectura: () => Promise.reject(new Error('timeout leyendo PNR ABC123 de Ana Ríos')),
    });
    const warn = vi.spyOn(
      (b.service as unknown as { logger: { warn: (m: string) => void } }).logger,
      'warn',
    );
    const report = await b.service.sweepTenant(T, AHORA);
    expect(b.markCancelled).not.toHaveBeenCalled();
    expect(report).toMatchObject({ examined: 1, read: 0, unavailable: 1 });
    // El log lleva la clase del error, nunca su mensaje.
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/ABC123|Ana/);
  });

  it('si otra corrida tomó la relectura no se lee', async () => {
    const b = banco({ confirmadas: [orden()] });
    b.claim.mockResolvedValue(false);
    const report = await b.service.sweepTenant(T, AHORA);
    expect(b.retrieveFlightOrder).not.toHaveBeenCalled();
    expect(report).toMatchObject({ examined: 1, skipped: 1, read: 0 });
  });

  it('si el candado falla por la base se cuenta y sigue con la siguiente', async () => {
    const b = banco({ confirmadas: [orden(), orden()] });
    b.claim.mockRejectedValueOnce(new Error('pool'));
    const report = await b.service.sweepTenant(T, AHORA);
    expect(b.retrieveFlightOrder).toHaveBeenCalledTimes(1);
    expect(report).toMatchObject({ examined: 2, failed: 1, read: 1 });
  });

  it('elegida por la fecha pero todavía no vencida: toma el turno sin leer', async () => {
    const o = orden({
      selectedOffer: {
        itineraries: [{ segments: [{ departureAt: '2026-12-10T23:00:00-05:00' }] }],
      },
    });
    const b = banco({ confirmadas: [o] });
    const report = await b.service.sweepTenant(T, AHORA);
    expect(b.claim).toHaveBeenCalledWith(T, o.orderId, new Date(AHORA));
    expect(b.retrieveFlightOrder).not.toHaveBeenCalled();
    expect(report).toMatchObject({ examined: 1, skipped: 1 });
  });

  it('si alguien la movió entre la lectura y el cierre, no hay evento ni retención', async () => {
    const b = banco({
      confirmadas: [orden()],
      lectura: () => Promise.resolve(vista({ status: 'CANCELLED' })),
    });
    b.markCancelled.mockResolvedValue(false);
    const report = await b.service.sweepTenant(T, AHORA);
    expect(b.settle).not.toHaveBeenCalled();
    expect(report).toMatchObject({ cancelled: 0, skipped: 1 });
  });

  it('si la transición falla por la base se cuenta como fallida', async () => {
    const b = banco({
      confirmadas: [orden()],
      lectura: () => Promise.resolve(vista({ status: 'CANCELLED' })),
    });
    b.markCancelled.mockRejectedValue(new Error('deadlock'));
    const report = await b.service.sweepTenant(T, AHORA);
    expect(report).toMatchObject({ cancelled: 0, failed: 1 });
  });

  it('una lectura a la vez, con pausa entre ellas', async () => {
    const b = banco({ confirmadas: [orden(), orden(), orden()] });
    await b.service.sweepTenant(T, AHORA);
    expect(b.retrieveFlightOrder).toHaveBeenCalledTimes(3);
    expect(b.service.pausas).toEqual([500, 500]);
  });

  it('una retención en conflicto se escala, sin tumbar la conciliación', async () => {
    const o = orden();
    const b = banco({
      confirmadas: [o],
      lectura: () => Promise.resolve(vista({ status: 'CANCELLED' })),
    });
    b.settle.mockResolvedValue('conflict');
    const report = await b.service.sweepTenant(T, AHORA);
    expect(report.cancelled).toBe(1);
    expect(b.emit).toHaveBeenCalledWith({
      eventType: 'OrderEscalated',
      tenantId: T,
      actorUserId: null,
      aggregateType: 'order',
      aggregateId: o.orderId,
      payload: {
        provider: 'sabre',
        reason: 'portfolio-hold-state-conflict',
        source: 'lifecycle-sweep',
        queued: false,
      },
    });
  });

  it('una retención que no se pudo cerrar se escala con la clase del error', async () => {
    const b = banco({
      confirmadas: [orden()],
      lectura: () => Promise.resolve(vista({ status: 'CANCELLED' })),
    });
    b.settle.mockRejectedValue(new TypeError('x'));
    await b.service.sweepTenant(T, AHORA);
    expect(b.emit.mock.calls[0]?.[0].payload).toMatchObject({
      reason: 'portfolio-hold-release-failed',
      errorName: 'TypeError',
    });
  });

  it('sin el libro de retenciones (dobles) concilia igual', async () => {
    const b = banco({
      confirmadas: [orden()],
      lectura: () => Promise.resolve(vista({ status: 'CANCELLED' })),
      holds: false,
    });
    expect((await b.service.sweepTenant(T, AHORA)).cancelled).toBe(1);
  });
});

describe('FlightOrderLifecycleService — pendientes en creación', () => {
  it('sin localizador y vieja: se cierra failed sin llamar al proveedor, con evento y motivo', async () => {
    const o = orden({
      providerOrderId: null,
      createdAt: new Date(Date.parse('2026-11-04T14:00:00Z')),
      selectedOffer: {
        itineraries: [{ segments: [{ departureAt: '2026-12-20T07:00:00-05:00' }] }],
        provider: { environment: 'test' },
      },
    });
    const b = banco({ pendientes: [o] });

    const report = await b.service.sweepTenant(T, AHORA);

    expect(b.retrieveFlightOrder).not.toHaveBeenCalled();
    expect(b.claim).not.toHaveBeenCalled();
    expect(b.markAbandoned.mock.calls[0]?.slice(0, 3)).toEqual([
      T,
      o.orderId,
      new Date(AHORA - PENDING_ABANDON_AFTER_MS),
    ]);
    expect(b.emitWithin).toHaveBeenCalledWith(TRX, {
      eventType: 'OrderLifecycleReconciled',
      tenantId: T,
      actorUserId: null,
      aggregateType: 'order',
      aggregateId: o.orderId,
      payload: {
        provider: 'sabre',
        source: 'lifecycle-sweep',
        previous: 'pending',
        current: 'failed',
        reason: 'create-unresolved',
        trigger: 'stuck',
        pendingMinutes: Math.floor((AHORA - o.createdAt.getTime()) / 60_000),
        reconciliationRequired: true,
        testContent: true,
      },
    });
    expect(b.settle).toHaveBeenCalledWith(T, o.orderId, VENDEDOR);
    expect(report).toMatchObject({ examined: 1, abandoned: 1, read: 0 });
    expect(CREATE_ABANDONED_MARKER).not.toMatch(/\{|\}/);
  });

  it('sin localizador y con el vuelo salido: el CAS usa el umbral de atascada', async () => {
    const o = orden({ providerOrderId: null, createdAt: new Date(AHORA - 5 * HORA) });
    const b = banco({ pendientes: [o] });
    await b.service.sweepTenant(T, AHORA);
    expect(b.markAbandoned.mock.calls[0]?.[2]).toEqual(new Date(AHORA - PENDING_READ_AFTER_MS));
    expect(b.emitWithin.mock.calls[0]?.[1].payload).toMatchObject({ trigger: 'departed' });
  });

  it('sin localizador y todavía en duda: espera', async () => {
    const o = orden({
      providerOrderId: null,
      createdAt: new Date(AHORA - 5 * HORA),
      selectedOffer: { itineraries: [{ segments: [{ departureAt: '2027-02-01T07:00:00Z' }] }] },
    });
    const b = banco({ pendientes: [o] });
    const report = await b.service.sweepTenant(T, AHORA);
    expect(b.markAbandoned).not.toHaveBeenCalled();
    expect(report).toMatchObject({ examined: 1, skipped: 1 });
  });

  it('si otro camino la cerró primero no hay evento', async () => {
    const b = banco({ pendientes: [orden({ providerOrderId: null })] });
    b.markAbandoned.mockResolvedValue(false);
    const report = await b.service.sweepTenant(T, AHORA);
    expect(b.settle).not.toHaveBeenCalled();
    expect(report).toMatchObject({ abandoned: 0, skipped: 1 });
  });

  it('si el cierre falla por la base se cuenta como fallida', async () => {
    const b = banco({ pendientes: [orden({ providerOrderId: null })] });
    b.markAbandoned.mockRejectedValue(new Error('pool'));
    expect((await b.service.sweepTenant(T, AHORA)).failed).toBe(1);
  });

  it('con localizador se relee, y sólo una cancelación del proveedor la mueve', async () => {
    const viva = orden({ createdAt: new Date(AHORA - 2 * HORA) });
    const cancelada = orden({ createdAt: new Date(AHORA - 2 * HORA) });
    const b = banco({
      pendientes: [viva, cancelada],
      lectura: (row) =>
        Promise.resolve(
          vista({
            status: row.provider_order_id === cancelada.providerOrderId ? 'CANCELLED' : 'HK',
          }),
        ),
    });

    const report = await b.service.sweepTenant(T, AHORA);

    expect(b.markCancelled).toHaveBeenCalledTimes(1);
    expect(b.markCancelled.mock.calls[0]?.slice(0, 3)).toEqual([T, cancelada.orderId, 'pending']);
    expect(b.emitWithin.mock.calls[0]?.[1].payload).toMatchObject({
      previous: 'pending',
      current: 'cancelled',
      trigger: 'stuck',
    });
    expect(report).toMatchObject({ examined: 2, read: 2, cancelled: 1, unchanged: 1 });
  });

  it('con localizador de un proveedor que no sabe leer: no se toca', async () => {
    const b = banco({
      pendientes: [orden({ provider: 'sin-lectura', createdAt: new Date(AHORA - 2 * HORA) })],
    });
    const report = await b.service.sweepTenant(T, AHORA);
    expect(b.claim).not.toHaveBeenCalled();
    expect(b.retrieveFlightOrder).not.toHaveBeenCalled();
    expect(report).toMatchObject({ examined: 1, skipped: 1 });
  });

  it('las lecturas de las confirmadas y las pendientes comparten el tope por corrida', async () => {
    const confirmadas = Array.from({ length: LIFECYCLE_READ_BATCH }, () => orden());
    const pendiente = orden({ createdAt: new Date(AHORA - 2 * HORA) });
    const b = banco({ confirmadas, pendientes: [pendiente] });
    const report = await b.service.sweepTenant(T, AHORA);
    expect(b.retrieveFlightOrder).toHaveBeenCalledTimes(LIFECYCLE_READ_BATCH);
    expect(b.claim).not.toHaveBeenCalledWith(T, pendiente.orderId, expect.anything());
    expect(report.skipped).toBe(1);
  });
});

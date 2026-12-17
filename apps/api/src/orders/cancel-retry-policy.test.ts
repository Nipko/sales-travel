import { Logger } from '@nestjs/common';
import {
  DespegarCancelNotAllowedError,
  DespegarReservationNotFoundError,
} from '@sales-travel/despegar-hotels';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BreakerRejectionError, CircuitBreakerService } from '../search/circuit-breaker.service.js';
import {
  classifyCancelThrownFailure,
  persistedCancelRetryPolicy,
  persistedPriorOrderStatus,
} from './cancel-retry-policy.js';

function typedError(
  name: string,
  fields: Readonly<Record<string, unknown>> = {},
): Error & Record<string, unknown> {
  const error = new Error(name) as Error & Record<string, unknown>;
  error.name = name;
  return Object.assign(error, fields);
}

describe('classifyCancelThrownFailure', () => {
  it('un build determinista no es reintentable ni entra a conciliación', () => {
    expect(classifyCancelThrownFailure(typedError('SabreCancelBookingBuildError'))).toEqual({
      outcome: 'FAILED',
      retryable: false,
      reconciliationRequired: false,
      reason: 'deterministic',
    });
  });

  it('un rechazo de negocio no se reintenta', () => {
    expect(
      classifyCancelThrownFailure(
        typedError('SabreApiError', {
          path: '/v1/trip/orders/cancelBooking',
          status: 200,
          retryable: false,
          failure: { kind: 'BUSINESS', retry: 'NO_RETRY' },
        }),
      ),
    ).toEqual({
      outcome: 'FAILED',
      retryable: false,
      reconciliationRequired: false,
      reason: 'provider-rejected',
    });
  });

  it('un timeout del write queda UNVERIFIED aunque la política HTTP diga retryable', () => {
    expect(
      classifyCancelThrownFailure(
        typedError('SabreApiError', {
          path: '/v1/trip/orders/cancelBooking',
          status: 0,
          retryable: true,
          failure: { kind: 'TRANSPORT', retry: 'RETRY_BACKOFF' },
        }),
      ),
    ).toEqual({
      outcome: 'UNVERIFIED',
      retryable: false,
      reconciliationRequired: true,
      reason: 'write-unverified',
    });
  });

  it('un fallo transitorio del get/check anterior al write sí se puede reintentar', () => {
    expect(
      classifyCancelThrownFailure(
        typedError('SabreApiError', {
          path: '/v1/trip/orders/getBooking',
          status: 503,
          retryable: true,
          failure: { kind: 'UPSTREAM', retry: 'RETRY_BACKOFF' },
        }),
      ),
    ).toEqual({
      outcome: 'FAILED',
      retryable: true,
      reconciliationRequired: false,
      reason: 'pre-write-transient',
    });
  });

  it('HARD-1: un desenlace que el contrato no define para el write es UNVERIFIED aunque diga NO_RETRY', () => {
    // Sin el nombre, un código de otra operación con naturaleza NO_RETRY cerraría como fallida una
    // cancelación que el proveedor pudo aplicar.
    const fields = {
      path: '/Cancel',
      status: 200,
      retryable: false,
      failure: { kind: 'BOOKING_FAILED', retry: 'NO_RETRY' },
    };
    expect(classifyCancelThrownFailure(typedError('XCancelError', fields))).toMatchObject({
      outcome: 'FAILED',
    });
    expect(classifyCancelThrownFailure(typedError('XCancelOutcomeUnknownError', fields))).toEqual({
      outcome: 'UNVERIFIED',
      retryable: false,
      reconciliationRequired: true,
      reason: 'write-unverified',
    });
    expect(
      classifyCancelThrownFailure(typedError('XCancelBookingOutcomeUnknownError', fields)).outcome,
    ).toBe('UNVERIFIED');
  });

  it('Travelport: un timeout en la anulación en lote o el commit no autoriza otro intento', () => {
    // `documents/void` no coincide con la ruta de cancelación: sin el error tipado del ACL un
    // timeout caía en `pre-write-transient` y el vendedor leía «No se anuló nada».
    const policy = classifyCancelThrownFailure(
      typedError('TravelportCancelOutcomeUnknownError', { path: 'documents/void' }),
    );
    expect(policy).toMatchObject({ outcome: 'UNVERIFIED', retryable: false });
  });

  it('Despegar: un 5xx o timeout del POST /reservations/{id}/cancels queda UNVERIFIED', () => {
    // Con `cancel(?:booking)?` el plural no coincidía: el 5xx pasaba por `pre-write-transient` y la
    // orden volvía a confirmada aunque Despegar pudo haber cancelado.
    for (const status of [0, 502, 504]) {
      expect(
        classifyCancelThrownFailure(
          typedError('DespegarApiError', { path: '/reservations/PRD-123/cancels', status }),
        ),
      ).toEqual({
        outcome: 'UNVERIFIED',
        retryable: false,
        reconciliationRequired: true,
        reason: 'write-unverified',
      });
    }
    expect(
      classifyCancelThrownFailure(
        typedError('DespegarApiError', { path: '/reservations/PRD-123/cancels?x=1', status: 503 }),
      ).outcome,
    ).toBe('UNVERIFIED');
  });

  it('Despegar: los pasos 1 y 2 (allowance, quote) son lecturas previas y sí se reintentan', () => {
    for (const path of ['/reservations/PRD-123/cancels/allowance', '/reservations/cancels/quote']) {
      expect(
        classifyCancelThrownFailure(typedError('DespegarApiError', { path, status: 503 })),
      ).toEqual({
        outcome: 'FAILED',
        retryable: true,
        reconciliationRequired: false,
        reason: 'pre-write-transient',
      });
    }
  });

  it('Despegar: un 424 de la cotización (falla interna de su servicio) se reintenta', () => {
    expect(
      classifyCancelThrownFailure(
        typedError('DespegarApiError', { path: '/reservations/cancels/quote', status: 424 }),
      ),
    ).toEqual({
      outcome: 'FAILED',
      retryable: true,
      reconciliationRequired: false,
      reason: 'pre-write-transient',
    });
  });

  it('las rutas de write de los demás proveedores siguen coincidiendo', () => {
    for (const path of [
      '/v1/trip/orders/cancelBooking',
      '/Cancel',
      '/cancel',
      'cancel',
      '/booking/cancel/bnpl',
      '/cancel?id=1',
    ]) {
      expect(
        classifyCancelThrownFailure(typedError('ProvApiError', { path, status: 503 })).outcome,
      ).toBe('UNVERIFIED');
    }
  });

  it('Despegar: el «no se puede cancelar» del paso 1 y la reserva sin producto no se concilian', () => {
    // Fallan antes del write: antes caían al final (UNVERIFIED) y escalaban una cancelación que
    // nunca salió.
    expect(
      classifyCancelThrownFailure(
        new DespegarCancelNotAllowedError({
          productId: 'p-1',
          allowance: 'DISALLOWED',
          disallowedReason: 'INVALID_MINIMUM_HOURS',
        }),
      ),
    ).toEqual({
      outcome: 'FAILED',
      retryable: false,
      reconciliationRequired: false,
      reason: 'provider-rejected',
    });
    expect(classifyCancelThrownFailure(new DespegarReservationNotFoundError())).toEqual({
      outcome: 'FAILED',
      retryable: false,
      reconciliationRequired: false,
      reason: 'deterministic',
    });
  });

  it('no adivina con un error desconocido: exige conciliación', () => {
    expect(classifyCancelThrownFailure(new Error('falló'))).toMatchObject({
      outcome: 'UNVERIFIED',
      retryable: false,
      reconciliationRequired: true,
    });
  });
});

describe('classifyCancelThrownFailure — rechazo local del breaker (PR-0.6)', () => {
  const PRE_WRITE = {
    outcome: 'FAILED',
    retryable: true,
    reconciliationRequired: false,
    reason: 'pre-write-transient',
  };

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** Lo que recibe el runner cuando la cancelación pasa por el breaker y éste la frena. */
  async function rechazoDelBreaker(breaker: CircuitBreakerService): Promise<unknown> {
    const cancelar = vi.fn(() => Promise.resolve({ success: true }));
    const err = await breaker
      .execute('prov-a', cancelar, { scope: 'post-sale' })
      .catch((e: unknown) => e);
    expect(cancelar).not.toHaveBeenCalled();
    return err;
  }

  it('kill-switch en Cancel → previo al write, reintentable, sin conciliar', async () => {
    // Antes era un 503 sin `path`: caía en el caso por defecto y quedaba UNVERIFIED, con
    // conciliación y escalado, aunque la cancelación nunca salió.
    vi.stubEnv('PROVIDERS_DISABLED', 'prov-a');
    const err = await rechazoDelBreaker(new CircuitBreakerService());

    expect(err).toBeInstanceOf(BreakerRejectionError);
    expect(classifyCancelThrownFailure(err)).toEqual(PRE_WRITE);
  });

  it('circuito abierto en Cancel → previo al write', async () => {
    const breaker = new CircuitBreakerService();
    for (let i = 0; i < 5; i++) {
      await breaker
        .execute('prov-a', () => Promise.reject(new Error('caído')))
        .catch(() => undefined);
    }

    expect(classifyCancelThrownFailure(await rechazoDelBreaker(breaker))).toEqual(PRE_WRITE);
  });

  it('cuenta suspendida en Cancel → previo al write', async () => {
    const breaker = new CircuitBreakerService();
    await breaker
      .execute(
        'prov-a',
        () =>
          Promise.reject(
            typedError('ProvApiError', {
              failure: { kind: 'CREDENTIALS_INVALID', circuit: 'OPEN_ACCOUNT' },
            }),
          ),
        { accountRef: 'acct-1', scope: 'post-sale' },
      )
      .catch(() => undefined);

    const cancelar = vi.fn(() => Promise.resolve({ success: true }));
    const err = await breaker
      .execute('prov-a', cancelar, { accountRef: 'acct-1', scope: 'post-sale' })
      .catch((e: unknown) => e);
    expect(cancelar).not.toHaveBeenCalled();
    expect(classifyCancelThrownFailure(err)).toEqual(PRE_WRITE);
  });

  it('un timeout del write que cruzó el breaker sigue UNVERIFIED: la marca es sólo del rechazo local', async () => {
    const timeout = typedError('ProvApiError', {
      path: '/cancel',
      status: 0,
      retryable: true,
      failure: { kind: 'TRANSPORT', retry: 'RETRY_BACKOFF', circuit: 'COUNT' },
    });
    const err = await new CircuitBreakerService()
      .execute('prov-a', () => Promise.reject(timeout), { scope: 'post-sale' })
      .catch((e: unknown) => e);

    expect(err).toBe(timeout);
    expect(classifyCancelThrownFailure(err)).toEqual({
      outcome: 'UNVERIFIED',
      retryable: false,
      reconciliationRequired: true,
      reason: 'write-unverified',
    });
  });

  it('`sentToProvider` distinto de `false` no dice nada', () => {
    expect(
      classifyCancelThrownFailure(typedError('ProvApiError', { sentToProvider: 'no' })),
    ).toMatchObject({ outcome: 'UNVERIFIED', reconciliationRequired: true });
  });
});

describe('persistedPriorOrderStatus', () => {
  it('lee el estado previo del claim, como objeto o como texto; si no está, undefined', () => {
    expect(persistedPriorOrderStatus({ priorOrderStatus: 'confirmed' })).toBe('confirmed');
    expect(persistedPriorOrderStatus(JSON.stringify({ priorOrderStatus: 'pending' }))).toBe(
      'pending',
    );
    expect(persistedPriorOrderStatus({ priorOrderStatus: 3 })).toBeUndefined();
    expect(persistedPriorOrderStatus('{no es json')).toBeUndefined();
    expect(persistedPriorOrderStatus(null)).toBeUndefined();
  });
});

describe('persistedCancelRetryPolicy', () => {
  it('lee JSONB tanto como objeto como texto serializado', () => {
    const value = {
      outcome: 'FAILED',
      retryable: true,
      reconciliationRequired: false,
      reason: 'pre-write-transient',
    };
    expect(persistedCancelRetryPolicy(value)).toEqual(value);
    expect(persistedCancelRetryPolicy(JSON.stringify(value))).toEqual(value);
  });

  it('una fila legacy sin política queda bloqueada, nunca retryable por defecto', () => {
    expect(persistedCancelRetryPolicy({ status: 'failed' })).toEqual({
      outcome: 'UNVERIFIED',
      retryable: false,
      reconciliationRequired: true,
      reason: 'legacy-unknown',
    });
  });
});

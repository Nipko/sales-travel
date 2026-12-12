import { AgentCarsApiError } from '@sales-travel/agent-cars';
import { describe, expect, it, vi } from 'vitest';
import { UNCERTAIN_CONFIRMATION, UNCERTAIN_CONFIRMATION_REASON } from './agent-cars-errors.js';
import { AgentCarsExceptionFilter } from './agent-cars-exception.filter.js';

/*
 * Una confirmación cortada o con 5xx pudo reservar: el 502 lleva un motivo máquina para que el
 * panel no ofrezca «Renovar tarifa» + «Confirmar», que con otra clave era una segunda reserva.
 */

function send(err: AgentCarsApiError): Record<string, unknown> {
  const json = vi.fn();
  const res = { status: vi.fn(() => ({ json })) };
  const host = { switchToHttp: () => ({ getResponse: () => res }) };
  new AgentCarsExceptionFilter().catch(err, host as never);
  expect(res.status).toHaveBeenCalledWith(502);
  return json.mock.calls[0]?.[0] as Record<string, unknown>;
}

describe('AgentCarsExceptionFilter', () => {
  it('una confirmación con 5xx o sin respuesta sale con CAR_CONFIRMATION_UNCERTAIN', () => {
    for (const status of [0, 500, 504]) {
      const body = send(new AgentCarsApiError(status, '', '/confirmation'));
      expect(body['message']).toBe(UNCERTAIN_CONFIRMATION);
      expect(body['reason']).toBe(UNCERTAIN_CONFIRMATION_REASON);
    }
  });

  it('un 200 sin código o con cuerpo de error también: el Book dejó la orden pendiente', () => {
    const sinCodigo = send(
      new AgentCarsApiError(200, 'respuesta sin código de confirmación', '/confirmation'),
    );
    expect(sinCodigo['reason']).toBe(UNCERTAIN_CONFIRMATION_REASON);
    expect(sinCodigo['message']).toContain('no devolvió el código de confirmación');
    const conError = send(new AgentCarsApiError(200, '{"error":"Timeout"}', '/confirmation'));
    expect(conError['reason']).toBe(UNCERTAIN_CONFIRMATION_REASON);
    expect(send(new AgentCarsApiError(408, '', '/confirmation'))['reason']).toBe(
      UNCERTAIN_CONFIRMATION_REASON,
    );
  });

  it('un rechazo de la confirmación o un 5xx de otra ruta no lleva ese motivo', () => {
    expect(send(new AgentCarsApiError(422, '{}', '/confirmation'))['reason']).toBeUndefined();
    expect(send(new AgentCarsApiError(500, '', '/get-matrix'))['reason']).toBeUndefined();
  });
});

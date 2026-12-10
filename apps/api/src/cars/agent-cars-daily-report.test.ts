import { AgentCarsAdapter } from '@sales-travel/agent-cars';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * CAMP-18: un día sin recogidas ni devoluciones llegaba al vendedor como «AgentCars rechazó la
 * operación: NO_DATA». Es un reporte vacío, no una falla.
 */
const adapter = () =>
  new AgentCarsAdapter({
    accessToken: 'token-de-prueba',
    baseUrl: 'https://agentcars.example.test/v2/sites',
    suggestUrl: 'https://agentcars.example.test/suggest',
    sourceCountry: 'CO',
  });

const responder = (status: number, body: unknown) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status }))),
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AgentCars · reporte diario', () => {
  it('NO_DATA es un día sin movimientos: lista vacía', async () => {
    responder(400, { error: 'NO_DATA' });
    await expect(adapter().getDailyReport({ date: '2026-12-10' })).resolves.toEqual([]);
  });

  it('otro error sigue siendo error', async () => {
    responder(401, { error: 'INVALID_TOKEN' });
    await expect(adapter().getDailyReport({})).rejects.toThrow(/INVALID_TOKEN/);
  });
});

import { describe, expect, it } from 'vitest';
import { NETWORK_ERROR_MESSAGE, sendClientesRequest } from './clientes-api';

const fetchReturning = (res: Response) => (() => Promise.resolve(res)) as unknown as typeof fetch;

describe('sendClientesRequest — nunca lanza', () => {
  it('sin red, el mensaje de conexión en español', async () => {
    const failing = (() =>
      Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof fetch;
    expect(await sendClientesRequest('/api/customers', {}, failing)).toEqual({
      ok: false,
      error: NETWORK_ERROR_MESSAGE,
    });
  });

  it('respuesta correcta con JSON: los datos', async () => {
    const res = new Response(JSON.stringify({ customer: { id: 'c1' } }), { status: 200 });
    expect(await sendClientesRequest('/api/customers', {}, fetchReturning(res))).toEqual({
      ok: true,
      data: { customer: { id: 'c1' } },
    });
  });

  it('respuesta correcta sin cuerpo (DELETE 204): ok sin datos', async () => {
    const res = new Response(null, { status: 204 });
    expect(await sendClientesRequest('/api/customers/c1', {}, fetchReturning(res))).toEqual({
      ok: true,
      data: null,
    });
  });

  it('error con JSON: el mensaje del API; sin mensaje, null', async () => {
    const withError = new Response(JSON.stringify({ error: 'Documento duplicado' }), {
      status: 409,
    });
    expect(await sendClientesRequest('/x', {}, fetchReturning(withError))).toEqual({
      ok: false,
      error: 'Documento duplicado',
    });
    const without = new Response(JSON.stringify({ statusCode: 400 }), { status: 400 });
    expect(await sendClientesRequest('/x', {}, fetchReturning(without))).toEqual({
      ok: false,
      error: null,
    });
  });

  it('error con una página HTML: un texto legible, no el del parser', async () => {
    const res = new Response('<!DOCTYPE html><p>Bad gateway</p>', { status: 502 });
    const out = await sendClientesRequest('/x', {}, fetchReturning(res));
    expect(out.ok).toBe(false);
    expect(out.ok ? '' : out.error).toMatch(/servidor no está respondiendo/);
  });
});

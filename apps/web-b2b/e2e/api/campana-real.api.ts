import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { como, type Api } from './support/cliente';
import type { PersonaKey } from './support/personas';

/**
 * Campaña de venta de punta a punta con los sandboxes (docs/qa/02-campana-2026-12.md), por HTTP.
 *
 * Por cada proveedor aéreo: buscar (ida, ida y vuelta, familia), cotizar, reservar, leer, emitir
 * (si la cuenta lo permite), revisar condiciones, anular, o cancelar si no se emitió. Cada paso se
 * anota en `test-results/campana.jsonl` con su resultado y su error, para corregir en bloque: un
 * paso que falla corta SÓLO su escenario. Lo que quede reservado se cancela al final.
 *
 * Sólo en la Mac (`E2E_REAL=1`), con las credenciales de Infisical `/sandbox` en el entorno
 * (`infisical run --path /sandbox -- ./pruebas.sh e2e`). Nunca contra producción.
 */

test.skip(process.env['E2E_REAL'] !== '1', 'campaña sólo en el ambiente de pruebas de la Mac');

const LOG = path.resolve(__dirname, '..', '..', 'test-results', 'campana.jsonl');
const corrida = new Date().toISOString();

function anotar(r: Record<string, unknown>): void {
  mkdirSync(path.dirname(LOG), { recursive: true });
  appendFileSync(LOG, `${JSON.stringify({ corrida, ...r })}\n`);
}

const dia = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

interface Oferta {
  id: string;
  provider: { name: string; offerRef: string; environment?: string };
  total: { amount: number | string; currency: string };
}
interface Busqueda {
  offers: Oferta[];
  providers: { code: string; status: string; count: number; reason?: string }[];
}
interface Orden {
  id: string;
  pnr?: string;
  status: string;
  totalAmount: number;
  currency: string;
  capabilities?: Record<string, boolean>;
}

interface Escenario {
  proveedor: 'sabre' | 'travelport' | 'latam-ndc';
  persona: PersonaKey;
  origen: string;
  destino: string;
  moneda: string;
  internacional: boolean;
}

const ESCENARIOS: Escenario[] = [
  {
    proveedor: 'sabre',
    persona: 'vendedorA',
    origen: 'BOG',
    destino: 'MDE',
    moneda: 'COP',
    internacional: false,
  },
  {
    proveedor: 'travelport',
    persona: 'vendedorA',
    origen: 'BOG',
    destino: 'MIA',
    moneda: 'COP',
    internacional: true,
  },
  {
    proveedor: 'latam-ndc',
    persona: 'vendedorB',
    origen: 'GRU',
    destino: 'GIG',
    moneda: 'BRL',
    internacional: false,
  },
];

const vivas = new Map<string, PersonaKey>();

test.afterAll(async () => {
  for (const [id, persona] of vivas) {
    const api = await como(persona);
    const r = await api.get<{ order: Orden | null }>(`/orders/${id}`);
    const estado = r.body.order?.status;
    if (estado === 'ticketed') await api.post(`/orders/${id}/void`, {});
    else if (estado && !['cancelled', 'voided', 'failed'].includes(estado)) {
      await api.post(`/orders/${id}/cancel`, {});
    }
  }
});

/** Corre un paso, lo anota y devuelve su valor; si falla, lo anota y corta el escenario. */
async function paso<T>(
  esc: string,
  nombre: string,
  fn: () => Promise<{ ok: boolean; status?: number; detalle?: string; valor?: T }>,
): Promise<T> {
  const inicio = Date.now();
  let res: { ok: boolean; status?: number; detalle?: string; valor?: T };
  try {
    res = await fn();
  } catch (e) {
    res = { ok: false, detalle: e instanceof Error ? e.message : String(e) };
  }
  anotar({
    escenario: esc,
    paso: nombre,
    ok: res.ok,
    status: res.status,
    ms: Date.now() - inicio,
    detalle: res.detalle?.slice(0, 600),
  });
  return test.step(`${nombre}${res.ok ? '' : ' ✗'}`, () => {
    expect(res.ok, `${esc} · ${nombre}: ${res.detalle ?? ''}`).toBe(true);
    return res.valor as T;
  });
}

const criterio = (e: Escenario, extra: Record<string, unknown> = {}) => ({
  origin: e.origen,
  destination: e.destino,
  departureDate: dia(e.proveedor === 'sabre' ? 50 : 45),
  paxCount: { adults: 1, children: 0, infants: 0 },
  currency: e.moneda,
  ...extra,
});

async function buscar(api: Api, e: Escenario, c: Record<string, unknown>) {
  const r = await api.post<Busqueda>('/search/flights', c);
  const estado = r.body.providers?.find((p) => p.code === e.proveedor);
  const mias = (r.body.offers ?? []).filter((o) => o.provider.name === e.proveedor);
  return {
    ok: r.status < 300 && mias.length > 0,
    status: r.status,
    detalle:
      r.status >= 300
        ? r.text.slice(0, 400)
        : `${mias.length} tarifas · ${e.proveedor}=${estado?.status ?? 'ausente'}${estado?.reason ? ` (${estado.reason})` : ''} · otros: ${(
            r.body.providers ?? []
          )
            .filter((p) => p.code !== e.proveedor)
            .map((p) => `${p.code}=${p.status}`)
            .join(', ')}`,
    valor: mias,
  };
}

for (const e of ESCENARIOS) {
  test.describe(`campaña · ${e.proveedor}`, () => {
    test.describe.configure({ mode: 'serial' });
    test.setTimeout(300_000);

    test(`${e.proveedor} · búsquedas: ida y vuelta y familia con niño e infante`, async () => {
      const api = await como(e.persona);
      const esc = `${e.proveedor}/busquedas`;
      await paso(esc, 'ida y vuelta', () =>
        buscar(api, e, criterio(e, { returnDate: dia(e.proveedor === 'sabre' ? 57 : 52) })),
      );
      await paso(esc, '2 ADT + 1 CHD (8) + 1 INF', () =>
        buscar(
          api,
          e,
          criterio(e, { paxCount: { adults: 2, children: 1, infants: 1, childAges: [8] } }),
        ),
      );
    });

    test(`${e.proveedor} · venta: buscar, cotizar, reservar, leer, emitir, anular`, async () => {
      const api = await como(e.persona);
      const esc = `${e.proveedor}/venta`;
      const c = criterio(e);
      const ofertas = await paso(esc, 'buscar solo ida', () => buscar(api, e, c));
      const oferta = ofertas[0]!;

      const cotizada = await paso(esc, 'cotizar (offer-price)', async () => {
        const r = await api.post<{ offer: Oferta; priceChanged?: boolean }>('/search/offer-price', {
          offer: oferta,
          searchCriteria: c,
        });
        return {
          ok: r.status < 300,
          status: r.status,
          detalle:
            r.status < 300
              ? `${JSON.stringify(oferta.total)} → ${JSON.stringify(r.body.offer.total)}${r.body.priceChanged ? ' · cambió' : ''}`
              : r.text,
          valor: r.status < 300 ? r.body.offer : oferta,
        };
      });

      const inicio = Date.now();
      const orden = await paso(esc, 'reservar', async () => {
        const r = await api.pedir<{ order: Orden }>('POST', '/orders', {
          headers: { 'idempotency-key': randomUUID() },
          body: {
            offer: cotizada,
            searchCriteria: c,
            passengers: [
              {
                paxId: 'ADT_1',
                paxType: 'ADT',
                givenName: 'Campana',
                surname: 'Prueba',
                birthdate: '1987-06-21',
                gender: 'F',
                citizenshipCountryCode: e.moneda === 'BRL' ? 'BR' : 'CO',
                identityDoc: e.internacional
                  ? {
                      type: 'P',
                      number: 'CP7654321',
                      issuingCountryCode: 'CO',
                      expiryDate: dia(1500),
                    }
                  : e.moneda === 'BRL'
                    ? {
                        type: 'P',
                        number: 'BR1234567',
                        issuingCountryCode: 'BR',
                        expiryDate: dia(1500),
                      }
                    : { type: 'CC', number: '1023456789', issuingCountryCode: 'CO' },
              },
            ],
            contactInfo: { email: `campana-${e.proveedor}@e2e.test`, phone: '3001234567' },
          },
        });
        if (r.status < 300) vivas.set(r.body.order.id, e.persona);
        return {
          ok: r.status < 300 && Boolean(r.body.order?.pnr),
          status: r.status,
          detalle:
            r.status < 300
              ? `PNR ${r.body.order.pnr} · ${r.body.order.status} · ${Math.round((Date.now() - inicio) / 1000)} s`
              : r.text,
          valor: r.body.order,
        };
      });

      const leida = await paso(esc, 'leer en el proveedor (retrieve)', async () => {
        const r = await api.post<{ order?: Orden }>(`/orders/${orden.id}/retrieve`, {});
        const g = await api.get<{ order: Orden }>(`/orders/${orden.id}`);
        return {
          ok: r.status < 300 && g.body.order?.status === 'confirmed',
          status: r.status,
          detalle: `retrieve ${r.status} · estado ${g.body.order?.status} · capacidades ${JSON.stringify(g.body.order?.capabilities)}${r.status >= 300 ? ` · ${r.text}` : ''}`,
          valor: g.body.order,
        };
      });

      if (!leida.capabilities?.['issue']) {
        anotar({
          escenario: esc,
          paso: 'emitir',
          ok: true,
          detalle: 'omitido: la cuenta no tiene emisión encendida',
        });
        await paso(esc, 'cancelar sin emitir', async () => {
          const r = await api.post(`/orders/${orden.id}/cancel`, {});
          const g = await api.get<{ order: Orden }>(`/orders/${orden.id}`);
          if (g.body.order?.status === 'cancelled') vivas.delete(orden.id);
          return {
            ok: r.status < 300 && g.body.order?.status === 'cancelled',
            status: r.status,
            detalle: `estado ${g.body.order?.status}${r.status >= 300 ? ` · ${r.text}` : ''}`,
          };
        });
        return;
      }

      await paso(esc, 'emitir', async () => {
        const r = await api.post<{ operationId: string }>(`/orders/${orden.id}/issue`, {
          expectedTotalMinor: leida.totalAmount,
          currency: leida.currency,
        });
        if (r.status >= 300) return { ok: false, status: r.status, detalle: r.text };
        let estado = '';
        for (let i = 0; i < 40; i++) {
          await new Promise((res) => setTimeout(res, 3_000));
          estado =
            (await api.get<{ order: Orden }>(`/orders/${orden.id}`)).body.order?.status ?? '';
          if (estado === 'ticketed' || estado === 'failed' || estado === 'cancelled') break;
        }
        return { ok: estado === 'ticketed', status: r.status, detalle: `estado final ${estado}` };
      });

      await paso(esc, 'condiciones de los tiquetes', async () => {
        const r = await api.get(`/orders/${orden.id}/ticket-check`);
        return { ok: r.status < 300, status: r.status, detalle: r.text.slice(0, 300) };
      });

      await paso(esc, 'anular (void)', async () => {
        const r = await api.post(`/orders/${orden.id}/void`, {});
        const g = await api.get<{ order: Orden }>(`/orders/${orden.id}`);
        if (r.status < 300) vivas.delete(orden.id);
        return {
          ok: r.status < 300,
          status: r.status,
          detalle: `estado ${g.body.order?.status} · ${r.text.slice(0, 300)}`,
        };
      });
    });
  });
}

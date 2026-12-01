#!/usr/bin/env node
// LAT-08 / INF-7 (docs/qa/01): graba respuestas REALES del sandbox de LATAM NDC como fixtures, para
// que las pruebas de mapeo dejen de depender de un único XML sintético.
//
// Corre la venta completa sin pago (BNPL): AirShopping → OfferPrice → OrderCreate → OrderRetrieve →
// cancelación BNPL, con pasajeros inventados. Guarda cada respuesta XML redactada en
// providers/latam-ndc/src/__fixtures__/real/ (o en el directorio de --out).
//
// SÓLO contra el sandbox: con un LATAM_API_URL que no sea de sandbox, no hace nada y sale con 2.
// Las credenciales salen del entorno (las del ambiente de pruebas de la Mac); nunca se imprimen.
//
// Uso, en el contenedor del api de la Mac:
//   docker compose ... run --rm -v "$PWD/tools/latam:/tools" -v /tmp/latam:/out api \
//     node /tools/capture.mjs --out /out --origin GRU --destination GIG
//
// Opciones (INF-7):
//   --pax 2ADT1CHD1INF   pasajeros (default 1ADT)
//   --return-days 7      ida y vuelta, con la vuelta N días después de la ida
//   --services           ServiceList de la oferta y de la orden
//   --payment-link       pide el enlace de pago (llega a un correo .test que no existe)
//   --cancel-retries 3   repite la cancelación ante un 409 (H-10 de LATAM) y anota cuánto tarda
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(path.join(process.cwd(), 'package.json'));
const { LatamNdcFlightSearchAdapter } = require('@sales-travel/latam-ndc');

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .join(' ')
    .split('--')
    .filter(Boolean)
    .map((a) => {
      const [k, ...v] = a.trim().split(/\s+/);
      return [k, v.join(' ')];
    }),
);

const apiUrl = process.env.LATAM_API_URL ?? '';
if (!/sandbox/i.test(apiUrl)) {
  console.error('LATAM_API_URL no es de sandbox: no se graba nada.');
  process.exit(2);
}

const OUT = args.out || 'providers/latam-ndc/src/__fixtures__/real';
mkdirSync(OUT, { recursive: true });

// Lo que mandamos y no debe quedar en un archivo del repo, aunque sea inventado.
const PASAJERO = {
  givenName: 'PRUEBA',
  surname: 'SANDBOX',
  email: 'pasajero-sandbox@example.test',
  phone: '3001234567',
  doc: 'AB1234567',
};
const ORDINAL = ['UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE'];
const secretos = [
  process.env.LATAM_API_KEY,
  process.env.LATAM_API_SECRET,
  process.env.LATAM_AGENCY_ID,
  process.env.LATAM_AGENCY_IATA,
  process.env.LATAM_TRAVEL_AGENT_ID,
  process.env.LATAM_AGENCY_NAME,
].filter((s) => typeof s === 'string' && s.length >= 3);

function redactar(xml) {
  let out = xml;
  for (const s of secretos) out = out.split(s).join('REDACTADO');
  for (const v of [
    ...ORDINAL.map((o) => `${PASAJERO.givenName}${o}`),
    ...ORDINAL.map((_, i) => `${PASAJERO.doc}${i}`),
    PASAJERO.givenName,
    PASAJERO.surname,
    PASAJERO.email,
    PASAJERO.phone,
    PASAJERO.doc,
  ]) {
    out = out.split(v).join(`PAX-${v.length}`);
  }
  return out
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, 'correo@redactado.test')
    .replace(/(<(?:PhoneNumber|PhoneNumberText|ContactNumber)[^>]*>)[^<]*/gi, '$1REDACTADO');
}

function paxCountDe(texto) {
  const cuenta = { adults: 0, children: 0, infants: 0 };
  const campo = { ADT: 'adults', CHD: 'children', INF: 'infants' };
  for (const [, n, tipo] of (texto || '1ADT').matchAll(/(\d+)(ADT|CHD|INF)/g)) {
    cuenta[campo[tipo]] += Number(n);
  }
  if (cuenta.adults < 1) throw new Error('--pax necesita al menos un adulto');
  return cuenta;
}

function pasajerosDe(cuenta, salida) {
  const out = [];
  const nacInfante = new Date(Date.parse(salida) - 300 * 86_400_000).toISOString().slice(0, 10);
  const tipos = [
    ['ADT', cuenta.adults, (i) => `199${i}-05-14`],
    ['CHD', cuenta.children, (i) => `201${8 - i}-03-02`],
    ['INF', cuenta.infants, () => nacInfante],
  ];
  let n = 0;
  for (const [tipo, cantidad, nacimiento] of tipos) {
    for (let i = 1; i <= cantidad; i++) {
      out.push({
        paxId: `${tipo}_${i}`,
        paxType: tipo,
        ...(tipo === 'ADT' ? { title: i % 2 ? 'Mr' : 'Mrs' } : {}),
        givenName: `${PASAJERO.givenName}${ORDINAL[n]}`,
        surname: PASAJERO.surname,
        birthdate: nacimiento(i),
        gender: i % 2 ? 'M' : 'F',
        citizenshipCountryCode: 'BR',
        identityDoc: {
          type: 'P',
          number: `${PASAJERO.doc}${n}`,
          issuingCountryCode: 'BR',
          expiryDate: '2032-01-01',
        },
      });
      n += 1;
    }
  }
  return out;
}

// Se graba lo que contesta LATAM, no el token.
const grabados = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const res = await originalFetch(url, init);
  const u = String(url);
  if (!u.includes('/ndc/')) return res;
  const text = await res.clone().text();
  const op = u.replace(/^.*\/ndc\/(v\d+\/)?/, '').replace(/[^a-z0-9]+/gi, '-');
  grabados.push({ op, status: res.status, text });
  return res;
};

const cfg = {
  apiUrl,
  apiKey: process.env.LATAM_API_KEY,
  apiSecret: process.env.LATAM_API_SECRET,
  agencyId: process.env.LATAM_AGENCY_ID,
  agencyIata: process.env.LATAM_AGENCY_IATA,
  agencyName: process.env.LATAM_AGENCY_NAME,
  travelAgentId: process.env.LATAM_TRAVEL_AGENT_ID,
  country: process.env.LATAM_COUNTRY,
  applicationName: process.env.LATAM_APPLICATION_NAME,
  posCity: process.env.LATAM_POS_CITY,
};
const latam = new LatamNdcFlightSearchAdapter(cfg);
const ctx = { tenantId: '00000000-0000-4000-8000-000000000000', requestId: 'lat08-capture' };
const salida = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
const dias = Number(args['return-days'] || 0);
const vuelta =
  dias > 0
    ? new Date(Date.parse(salida) + dias * 86_400_000).toISOString().slice(0, 10)
    : undefined;
const criteria = {
  origin: args.origin || 'GRU',
  destination: args.destination || 'GIG',
  departureDate: salida,
  ...(vuelta ? { returnDate: vuelta } : {}),
  paxCount: paxCountDe(args.pax),
  currency: args.currency || 'BRL',
};
const pasajeros = pasajerosDe(criteria.paxCount, salida);
const paxRefs = pasajeros.map((p) => ({ paxId: p.paxId, paxType: p.paxType }));

const resumen = {
  criteria: {
    ...criteria,
    departureDate: '(+40 días)',
    ...(vuelta ? { returnDate: `(+${dias} días después)` } : {}),
  },
  pasos: [],
};
const paso = (nombre, dato) => resumen.pasos.push({ nombre, ...dato });
const fallo = (err) => ({ error: err?.name, status: err?.status });

try {
  const offers = await latam.search(criteria, ctx);
  paso('search', { offers: offers.length });
  const offer = offers[0];
  if (offer) {
    const priced = await latam.priceOffer(offer, criteria, ctx);
    paso('price', {
      priceChanged: priced.priceChanged,
      total: priced.offer.total,
      itinerarios: priced.offer.itineraries?.length ?? null,
    });
    if (args.services !== undefined) {
      const svc = await latam
        .listServices(
          { offerId: priced.offer.provider.offerRef, passengers: paxRefs, itemType: 'BAGGAGE' },
          ctx,
        )
        .catch(fallo);
      paso('services-offer', { services: svc.services?.length ?? null, ...fallo(svc) });
    }
    const created = await latam.createOrder(
      {
        offer: priced.offer,
        criteria,
        passengers: pasajeros,
        contactInfo: { email: PASAJERO.email, phone: PASAJERO.phone, countryDialingCode: '55' },
      },
      ctx,
    );
    paso('create', {
      outcome: created.outcome,
      conOrden: Boolean(created.orderId),
      issues: (created.issues ?? []).map((i) => i.type),
    });
    if (created.orderId) {
      const view = await latam.retrieveForDisplay(created.orderId, ctx);
      paso('retrieve', { found: view.found, status: view.status });
      if (args.services !== undefined) {
        const svc = await latam
          .listServices({ orderId: created.orderId, passengers: paxRefs }, ctx)
          .catch(fallo);
        paso('services-order', { services: svc.services?.length ?? null, ...fallo(svc) });
      }
      if (args['payment-link'] !== undefined) {
        const link = await latam
          .sendPaymentLink({ orderId: created.orderId, email: PASAJERO.email }, ctx)
          .catch((err) => ({ success: false, ...fallo(err) }));
        paso('payment-link', { success: link.success, ...fallo(link) });
        const despues = await latam.retrieveForDisplay(created.orderId, ctx).catch(fallo);
        paso('retrieve-after-link', { status: despues.status, ...fallo(despues) });
      }
      const intentos = Math.max(1, Number(args['cancel-retries'] || 1));
      for (let intento = 1; intento <= intentos; intento++) {
        const t0 = Date.now();
        try {
          const cancel = await latam.cancelBnplOrder(created.orderId, ctx);
          paso('cancel', { intento, success: cancel.success, ms: Date.now() - t0 });
          break;
        } catch (err) {
          paso('cancel', { intento, ...fallo(err), ms: Date.now() - t0 });
          if (err?.status !== 409 || intento === intentos) break;
          await new Promise((r) => setTimeout(r, 2000 * intento));
        }
      }
      const final = await latam.retrieveForDisplay(created.orderId, ctx).catch(fallo);
      paso('retrieve-final', { status: final.status, ...fallo(final) });
    }
  }
} catch (err) {
  paso('error', {
    name: err?.name,
    status: err?.status,
    body: redactar(String(err?.body ?? '')).slice(0, 600),
  });
} finally {
  grabados.forEach((g, i) => {
    const file = path.join(OUT, `${String(i + 1).padStart(2, '0')}-${g.op}-${g.status}.xml`);
    writeFileSync(file, redactar(g.text));
  });
  writeFileSync(path.join(OUT, 'resumen.json'), JSON.stringify(resumen, null, 2));
  console.log(JSON.stringify(resumen));
}

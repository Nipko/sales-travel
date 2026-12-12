import { describe, expect, it } from 'vitest';
import type { CarRateDetail, CarSelection } from '../actions';
import {
  CAR_SELECTION_EXPIRED,
  SESSION_TTL_MS,
  bookErrorText,
  bookOutcomeOf,
  checkoutAction,
  expiredSelectedAt,
  bookingStatusView,
  canHold,
  carFundingNotice,
  checkDriver,
  countdownLabel,
  holdDeadlineLabel,
  isStaleOpen,
  priceBreakdown,
  priceChangeOf,
  sessionRemainingMs,
  sessionTone,
  youngDriver,
} from './car-checkout-model';

const usd = (major: number) => ({ amountMinor: Math.round(major * 100), currency: 'USD' });

describe('la sesión de la tarifa (15 min)', () => {
  it('cuenta hacia atrás y avisa en los últimos dos minutos', () => {
    const t0 = 1_000_000;
    expect(sessionRemainingMs(t0, t0)).toBe(SESSION_TTL_MS);
    expect(sessionTone(sessionRemainingMs(t0, t0 + 60_000))).toBe('ok');
    expect(sessionTone(sessionRemainingMs(t0, t0 + 13.5 * 60_000))).toBe('warning');
    expect(sessionTone(sessionRemainingMs(t0, t0 + 16 * 60_000))).toBe('expired');
    expect(sessionRemainingMs(t0, t0 + 20 * 60_000)).toBe(0);
  });

  it('"m:ss", redondeando hacia arriba', () => {
    expect(countdownLabel(SESSION_TTL_MS)).toBe('15:00');
    expect(countdownLabel(61_500)).toBe('1:02');
    expect(countdownLabel(400)).toBe('0:01');
    expect(countdownLabel(0)).toBe('0:00');
  });
});

describe('checkDriver', () => {
  const ok = { firstName: 'Ana', lastName: 'García', email: 'ana@example.com', age: '30' };

  it('completo, sin observaciones', () => {
    expect(checkDriver(ok)).toEqual({});
  });

  it('cada campo con su motivo, en "tú"', () => {
    const issues = checkDriver({ firstName: ' ', lastName: '', email: 'ana@', age: '17' });
    expect(Object.keys(issues).sort()).toEqual(['age', 'email', 'firstName', 'lastName']);
    expect(issues.lastName).toContain('se consulta y se cancela');
    for (const msg of Object.values(issues)) expect(msg).not.toMatch(/Escribí|Ingresá/);
  });

  it('el correo con la misma regla que el API (zod): lo que rechaza no pasa acá', () => {
    for (const email of [
      'josé@correo.com',
      'ana@correo.c',
      'ana.@correo.com',
      'ana@correo..com',
      '.ana@correo.com',
      'ana..b@correo.com',
    ]) {
      expect(checkDriver({ ...ok, email }).email, email).toBeDefined();
    }
    for (const email of ['ana@correo.com', ' ana.b+viajes@sub.correo.co ', "o'neil@correo.com"]) {
      expect(checkDriver({ ...ok, email }).email, email).toBeUndefined();
    }
  });

  it('edad fuera de rango o no numérica', () => {
    expect(checkDriver({ ...ok, age: '100' }).age).toBeDefined();
    expect(checkDriver({ ...ok, age: '3a' }).age).toBeDefined();
    expect(checkDriver({ ...ok, age: '18' }).age).toBeUndefined();
  });

  it('conductor joven: aviso de recargo', () => {
    expect(youngDriver('22')).toBe(true);
    expect(youngDriver('25')).toBe(false);
    expect(youngDriver('')).toBe(false);
  });
});

describe('priceBreakdown', () => {
  const selection: Pick<CarSelection, 'pricing' | 'rateAmount' | 'tax'> = {
    rateAmount: usd(131.92),
    tax: usd(11.92),
    pricing: {
      costMinor: usd(131.92).amountMinor,
      finalMinor: usd(151.92).amountMinor,
      ownMarkupMinor: usd(20).amountMinor,
      currency: 'USD',
    },
  };
  const detail: CarRateDetail = {
    base: usd(120),
    tax: usd(11.92),
    charges: [
      { code: '1', name: 'CRF - CONCESSION RECOUP FEE', amount: usd(2.3) },
      { code: '2', name: ' ', amount: usd(1) },
    ],
  };

  it('prepago: el mostrador pasa tal cual y el markup va en lo que se cobra al reservar', () => {
    const b = priceBreakdown(selection, detail, 'ppd');
    expect(b.sale).toEqual(usd(151.92));
    expect(b.atCounter).toEqual(usd(11.92));
    expect(b.payNow).toEqual(usd(140));
    expect(b.ownMargin).toEqual(usd(20));
    expect(b.cost).toEqual(usd(131.92));
    expect(b.counterCharges).toEqual([{ name: 'CRF - CONCESSION RECOUP FEE', amount: usd(2.3) }]);
  });

  it('nunca muestra el neto del proveedor', () => {
    const b = priceBreakdown(selection, detail, 'ppd');
    expect(Object.values(b)).not.toContainEqual(usd(120));
  });

  it('pago en destino: todo en el mostrador, sin reparto', () => {
    const b = priceBreakdown(selection, detail, 'pod');
    expect(b.payNow).toBeUndefined();
    expect(b.atCounter).toBeUndefined();
    expect(b.sale).toEqual(usd(151.92));
  });

  it('sin reglas de precio: venta = neto, sin costo ni margen', () => {
    const b = priceBreakdown({ rateAmount: usd(100), tax: usd(0) }, null, 'ppd');
    expect(b).toEqual({ sale: usd(100), counterCharges: [] });
  });
});

describe('reserva en espera', () => {
  const now = new Date(Date.UTC(2026, 8, 30, 13, 0, 0)); // 08:00 en Bogotá

  it('sólo con más de 48 h al retiro', () => {
    expect(canHold({ pickUpDate: '2026-10-02', pickUpHour: '09:00' }, now, 'America/Bogota')).toBe(
      true,
    );
    expect(canHold({ pickUpDate: '2026-10-02', pickUpHour: '07:30' }, now, 'America/Bogota')).toBe(
      false,
    );
  });

  it('el plazo para activarla es 48 h antes del retiro', () => {
    expect(holdDeadlineLabel({ pickUpDate: '2026-10-22', pickUpHour: '1000' })).toBe(
      'mar 20 oct · 10:00',
    );
  });
});

describe('bookingStatusView', () => {
  it('confirmada: el voucher en prepago, el mostrador en destino', () => {
    expect(bookingStatusView('confirmed', 'ppd', 'x').note).toContain('voucher');
    expect(bookingStatusView('confirmed', 'pod', 'x').note).toContain('mostrador');
    expect(bookingStatusView('confirmed', 'ppd', 'x').tone).toBe('success');
  });

  it('en espera: con el plazo para activarla', () => {
    const view = bookingStatusView('on_hold', 'ppd', 'mar 20 oct · 10:00');
    expect(view.tone).toBe('warning');
    expect(view.note).toContain('mar 20 oct · 10:00');
  });

  it('a confirmar: que no se le avise al cliente todavía', () => {
    expect(bookingStatusView('on_request', 'ppd', 'x').note).toContain('antes de avisarle');
  });
});

describe('priceChangeOf', () => {
  it('sin precio anterior, o igual, no hay aviso', () => {
    expect(priceChangeOf(undefined, usd(130))).toBeNull();
    expect(priceChangeOf(usd(130), usd(130))).toBeNull();
  });

  it('una subida se avisa con la diferencia y pide aceptarla', () => {
    expect(priceChangeOf(usd(120), usd(130.5))).toEqual({
      previous: usd(120),
      current: usd(130.5),
      direction: 'up',
      delta: usd(10.5),
      needsAcceptance: true,
    });
  });

  it('una bajada se avisa pero no frena la confirmación', () => {
    expect(priceChangeOf(usd(130), usd(125))).toMatchObject({
      direction: 'down',
      delta: usd(5),
      needsAcceptance: false,
    });
  });

  it('otra moneda: sin diferencia y con aceptación', () => {
    const change = priceChangeOf(usd(130), { amountMinor: 50_000_000, currency: 'COP' });
    expect(change?.delta).toBeUndefined();
    expect(change?.needsAcceptance).toBe(true);
  });
});

describe('la cartera en el checkout de autos (CAMP-30)', () => {
  it('sin cartera en la moneda avisa con el texto del API y lleva a Cartera B2B', () => {
    const notice = carFundingNotice({
      funding: {
        status: 'blocked',
        currency: 'USD',
        reason: 'PORTFOLIO_CURRENCY_NOT_ENABLED',
        message: 'La agencia no tiene cartera en USD: pídele a quien te financia que la habilite.',
      },
    });
    expect(notice).toEqual({
      title: 'No se puede reservar en esta moneda.',
      detail: 'La agencia no tiene cartera en USD: pídele a quien te financia que la habilite.',
      action: 'portfolios',
    });
  });

  it('un nivel de la red que no cubre no lleva a Cartera B2B: lo resuelve quien financia', () => {
    const notice = carFundingNotice({
      funding: {
        status: 'blocked',
        reason: 'PORTFOLIO_NETWORK_FUNDS_UNAVAILABLE',
        message: 'Tu red no tiene cupo disponible en USD para esta reserva.',
      },
    });
    expect(notice?.action).toBe('financier');
  });

  it('con cartera que cubre, con la cuenta propia o sin saberlo, no avisa', () => {
    expect(carFundingNotice({ funding: { status: 'ok', currency: 'USD' } })).toBeUndefined();
    expect(carFundingNotice({ funding: { status: 'own-account' } })).toBeUndefined();
    expect(carFundingNotice({})).toBeUndefined();
  });

  it('el 409 de la reserva lleva el título de su motivo; otro error, tal cual', () => {
    expect(
      bookErrorText(
        'La cartera en USD de la agencia no tiene saldo ni cupo suficiente para esta reserva.',
        'PORTFOLIO_FUNDS_INSUFFICIENT',
      ),
    ).toBe(
      'Falta saldo para esta reserva. La cartera en USD de la agencia no tiene saldo ni cupo suficiente para esta reserva.',
    );
    expect(bookErrorText('AgentCars no respondió.', undefined)).toBe('AgentCars no respondió.');
    expect(bookErrorText('Otro.', 'CAR_PRICE_MISMATCH')).toBe('Otro.');
  });
});

describe('el desenlace de la confirmación', () => {
  it('reservada', () => {
    expect(bookOutcomeOf({ ok: true, result: { confirmationCode: 'ABC123' } })).toEqual({
      kind: 'booked',
    });
  });

  it('en duda (se cortó o AgentCars no contestó): bloquea, no se reintenta', () => {
    const outcome = bookOutcomeOf({ ok: false, error: 'No pudimos saber…', uncertain: true });
    expect(outcome.kind).toBe('uncertain');
    expect(checkoutAction({ blocked: true, expired: false })).toBe('blocked');
    // Aunque la tarifa venza mientras tanto, no aparece «Renovar tarifa».
    expect(checkoutAction({ blocked: true, expired: true })).toBe('blocked');
  });

  it('CAR_SELECTION_EXPIRED del API es la tarifa vencida, aunque el reloj no haya llegado a cero', () => {
    const outcome = bookOutcomeOf({
      ok: false,
      error: 'La selección del auto venció.',
      reason: CAR_SELECTION_EXPIRED,
    });
    expect(outcome.kind).toBe('expired');
    const t0 = 1_000_000;
    const now = t0 + 60_000;
    expect(sessionTone(sessionRemainingMs(expiredSelectedAt(t0, now), now))).toBe('expired');
    expect(checkoutAction({ blocked: false, expired: true })).toBe('renew');
  });

  it('cualquier otro error deja confirmar de nuevo, con el título de cartera si lo hay', () => {
    const outcome = bookOutcomeOf({ ok: false, error: 'Sin cupo.', reason: 'X_UNKNOWN' });
    expect(outcome).toEqual({ kind: 'failed', error: 'Sin cupo.' });
    expect(checkoutAction({ blocked: false, expired: false })).toBe('confirm');
  });
});

describe('una tarifa que vuelve después de otra búsqueda', () => {
  it('se descarta si se buscó de nuevo mientras se abría', () => {
    expect(isStaleOpen(3, 3)).toBe(false);
    expect(isStaleOpen(3, 4)).toBe(true);
  });
});

import type { OrderView } from '@sales-travel/domain';
import { describe, expect, it } from 'vitest';
import {
  LIFECYCLE_GRACE_MS,
  LIFECYCLE_WINDOW_MS,
  PENDING_ABANDON_AFTER_MS,
  PENDING_READ_AFTER_MS,
  cancelledProviderStatus,
  confirmedLifecycleTrigger,
  firstDepartureAt,
  lifecycleReadVerdict,
  pendingLifecyclePlan,
  utcDateOf,
} from './flight-order-lifecycle.plan.js';

/**
 * Las decisiones de la conciliación de reservas de vuelo vencidas o atascadas (CAMP-08): cuándo una
 * reserva entra, qué se hace con una pendiente y qué lectura mueve el estado. Lo único que mueve una
 * orden leída es una cancelación explícita del proveedor; lo demás no inventa estado.
 */

const HORA = 60 * 60_000;
const DIA = 24 * HORA;
const AHORA = Date.parse('2026-12-10T15:00:00.000Z');

function oferta(...salidas: string[]) {
  return {
    itineraries: salidas.map((departureAt) => ({ segments: [{ departureAt }] })),
  };
}

function vista(extra: Partial<OrderView> = {}): OrderView {
  return { found: true, airlineLocators: [], warnings: [], ...extra };
}

describe('firstDepartureAt', () => {
  it('toma la salida más temprana de los segmentos de la oferta, con su offset', () => {
    const at = firstDepartureAt(oferta('2026-11-27T08:00:00-05:00', '2026-11-20T06:30:00-05:00'), {
      departureDate: '2026-12-31',
    });
    expect(at).toBe(Date.parse('2026-11-20T11:30:00.000Z'));
  });

  it('acepta la oferta guardada como texto JSON', () => {
    expect(firstDepartureAt(JSON.stringify(oferta('2026-11-18T10:00:00Z')), null)).toBe(
      Date.parse('2026-11-18T10:00:00Z'),
    );
  });

  it('sin segmentos legibles cae a la fecha de ida, al final del día en la zona más atrasada', () => {
    const at = firstDepartureAt(
      { itineraries: [{ segments: [{ departureAt: 'mañana' }] }] },
      {
        departureDate: '2026-11-27',
      },
    );
    expect(at).toBe(Date.parse('2026-11-28T12:00:00.000Z'));
  });

  it('sin oferta ni fecha válida no inventa una salida', () => {
    expect(firstDepartureAt(null, null)).toBeUndefined();
    expect(firstDepartureAt('{no es json', { departureDate: '27/11/2026' })).toBeUndefined();
  });
});

describe('confirmedLifecycleTrigger', () => {
  it('la salida pasada (con margen) manda sobre el plazo', () => {
    expect(
      confirmedLifecycleTrigger(
        { departureAt: AHORA - 2 * DIA, deadlineAt: AHORA - 5 * DIA },
        AHORA,
      ),
    ).toBe('departed');
  });

  it('el plazo de emisión vencido con la salida por delante', () => {
    expect(
      confirmedLifecycleTrigger(
        { departureAt: AHORA + 10 * DIA, deadlineAt: AHORA - 2 * HORA },
        AHORA,
      ),
    ).toBe('deadline-passed');
  });

  it('dentro del margen todavía no: la aerolínea no cancela en el segundo exacto', () => {
    expect(
      confirmedLifecycleTrigger(
        { departureAt: AHORA + DIA, deadlineAt: AHORA - LIFECYCLE_GRACE_MS + 1 },
        AHORA,
      ),
    ).toBeNull();
  });

  it('sin plazo ni salida, o con los dos por delante, nada', () => {
    expect(
      confirmedLifecycleTrigger({ departureAt: undefined, deadlineAt: undefined }, AHORA),
    ).toBe(null);
    expect(
      confirmedLifecycleTrigger({ departureAt: AHORA + DIA, deadlineAt: AHORA + HORA }, AHORA),
    ).toBeNull();
  });

  it('fuera de la ventana de lectura ya no se lee: queda «Vencida» en la lista', () => {
    expect(
      confirmedLifecycleTrigger(
        { departureAt: AHORA - LIFECYCLE_WINDOW_MS - HORA, deadlineAt: undefined },
        AHORA,
      ),
    ).toBeNull();
    // La ventana cuenta desde lo más reciente que pasó.
    expect(
      confirmedLifecycleTrigger(
        { departureAt: AHORA - 2 * DIA, deadlineAt: AHORA - LIFECYCLE_WINDOW_MS - DIA },
        AHORA,
      ),
    ).toBe('departed');
  });

  it('los casos de la campaña: salía el 27 y el 18 de noviembre', () => {
    for (const salida of ['2026-11-27T07:00:00-05:00', '2026-11-18T13:15:00-05:00']) {
      expect(
        confirmedLifecycleTrigger(
          { departureAt: firstDepartureAt(oferta(salida), null), deadlineAt: undefined },
          AHORA,
        ),
      ).toBe('departed');
    }
  });
});

describe('pendingLifecyclePlan', () => {
  it('antes de 30 minutos no se toca: puede estar creándose', () => {
    expect(
      pendingLifecyclePlan(
        { createdAt: AHORA - PENDING_READ_AFTER_MS + 1, locator: 'ABC123', departureAt: undefined },
        AHORA,
      ),
    ).toEqual({ kind: 'wait' });
  });

  it('con localizador se relee al proveedor', () => {
    expect(
      pendingLifecyclePlan(
        { createdAt: AHORA - PENDING_READ_AFTER_MS, locator: 'ABC123', departureAt: undefined },
        AHORA,
      ),
    ).toEqual({ kind: 'read' });
  });

  it('con localizador, pasada la ventana, ya no se lee', () => {
    expect(
      pendingLifecyclePlan(
        {
          createdAt: AHORA - LIFECYCLE_WINDOW_MS - 1,
          locator: 'ABC123',
          departureAt: undefined,
        },
        AHORA,
      ),
    ).toEqual({ kind: 'wait' });
  });

  it('sin localizador espera el umbral de la creación en duda', () => {
    expect(
      pendingLifecyclePlan(
        { createdAt: AHORA - PENDING_ABANDON_AFTER_MS + 1, locator: null, departureAt: undefined },
        AHORA,
      ),
    ).toEqual({ kind: 'wait' });
    expect(
      pendingLifecyclePlan(
        { createdAt: AHORA - PENDING_ABANDON_AFTER_MS, locator: '  ', departureAt: undefined },
        AHORA,
      ),
    ).toEqual({ kind: 'abandon', trigger: 'stuck' });
  });

  it('sin localizador y con el vuelo ya salido se cierra antes del umbral', () => {
    expect(
      pendingLifecyclePlan(
        { createdAt: AHORA - 2 * HORA, locator: null, departureAt: AHORA - 2 * HORA },
        AHORA,
      ),
    ).toEqual({ kind: 'abandon', trigger: 'departed' });
  });

  it('la pendiente desde el 4 de noviembre se cierra', () => {
    expect(
      pendingLifecyclePlan(
        {
          createdAt: Date.parse('2026-11-04T14:00:00Z'),
          locator: null,
          departureAt: Date.parse('2026-12-20T10:00:00Z'),
        },
        AHORA,
      ),
    ).toEqual({ kind: 'abandon', trigger: 'stuck' });
  });
});

describe('lifecycleReadVerdict', () => {
  it('sin lectura no se sabe nada', () => {
    expect(lifecycleReadVerdict(null)).toBe('unavailable');
  });

  it('«no existe» no cancela: puede ser una lectura degradada o un PNR purgado', () => {
    expect(lifecycleReadVerdict(vista({ found: false }))).toBe('not-found');
  });

  it('sólo un estado de cancelación reconocido cancela, sin importar mayúsculas', () => {
    for (const status of ['CANCELLED', 'canceled', ' Void ', 'VOIDED']) {
      expect(lifecycleReadVerdict(vista({ status }))).toBe('cancelled');
    }
    for (const status of ['CONFIRMED', 'HK', 'UNKNOWN', undefined]) {
      expect(lifecycleReadVerdict(vista(status === undefined ? {} : { status }))).toBe('alive');
    }
  });

  it('con tiquetes emitidos nunca se cancela, aunque figure cancelada', () => {
    expect(
      lifecycleReadVerdict(
        vista({
          status: 'CANCELLED',
          documents: [{ number: '1234567890123', kind: 'TICKET', status: 'ISSUED' }],
        }),
      ),
    ).toBe('ticketed-elsewhere');
    expect(lifecycleReadVerdict(vista({ ticketNumbers: ['1234567890123'] }))).toBe(
      'ticketed-elsewhere',
    );
  });

  it('con documentos presentes, un tiquete anulado no cuenta como emitido', () => {
    expect(
      lifecycleReadVerdict(
        vista({
          status: 'CANCELLED',
          ticketNumbers: ['1234567890123'],
          documents: [{ number: '1234567890123', kind: 'TICKET', status: 'VOIDED' }],
        }),
      ),
    ).toBe('cancelled');
  });
});

describe('cancelledProviderStatus', () => {
  it('sólo copia al evento un estado de cancelación reconocido, nunca texto libre', () => {
    expect(cancelledProviderStatus(vista({ status: 'canceled' }))).toBe('CANCELED');
    expect(cancelledProviderStatus(vista({ status: 'Reserva de Ana Ríos' }))).toBeUndefined();
    expect(cancelledProviderStatus(null)).toBeUndefined();
  });
});

describe('utcDateOf', () => {
  it('la fecha UTC del instante', () => {
    expect(utcDateOf(Date.parse('2026-12-10T23:59:59-05:00'))).toBe('2026-12-11');
  });
});

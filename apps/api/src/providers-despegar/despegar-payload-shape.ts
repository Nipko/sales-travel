/**
 * La FORMA de una respuesta de Despegar: las rutas de sus campos, sin un solo valor
 * (`roompacks[].rooms[].choice_id`). Sirve para ver dónde manda Despegar un campo que la
 * documentación ubica en otro lado sin abrir la bóveda: los nombres de campo son el esquema de su
 * API, no datos de nadie. Una clave que no parece un nombre de campo (un id usado como clave) sale
 * como `*`.
 */

const FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const MAX_PATHS = 150;
const MAX_DEPTH = 8;

export function payloadShape(body: string | undefined): string[] {
  if (body === undefined) return [];
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return [];
  }
  const paths = new Set<string>();
  const walk = (v: unknown, path: string, depth: number): void => {
    if (paths.size >= MAX_PATHS || depth > MAX_DEPTH) return;
    if (Array.isArray(v)) {
      for (const item of v.slice(0, 20)) walk(item, `${path}[]`, depth + 1);
      return;
    }
    if (v !== null && typeof v === 'object') {
      for (const [k, child] of Object.entries(v)) {
        const p = `${path}${path === '' ? '' : '.'}${FIELD.test(k) ? k : '*'}`;
        paths.add(p);
        walk(child, p, depth + 1);
      }
    }
  };
  walk(json, '', 0);
  return [...paths].sort();
}

/**
 * Una respuesta de disponibilidad sin una sola tarifa: ninguna ruta entra en un `roompacks`
 * (`roompacks: []` deja la ruta `roompacks`, pero no `roompacks[]…`).
 */
export function isEmptyAvailability(shape: readonly string[]): boolean {
  return !shape.some((p) => p.includes('roompacks[]'));
}

const MAX_HINT_CHARS = 6000;

/**
 * Lo que los `hints` del prebook dicen del pago: modalidad, forma de pago y el esquema de
 * `form.payment` (tipos, opciones, regex). Es la especificación del formulario que pide Despegar,
 * no datos de nadie. Un Book con `INVALID_FIELD` en `payment.paymentUnits` no decía qué forma de
 * pago aceptaba la cuenta (2026-12-17). `undefined` si la respuesta no trae hints.
 */
export function despegarPaymentHints(body: string | undefined): string | undefined {
  if (body === undefined) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return undefined;
  }
  const hints = (json as { extended_info?: { hints?: unknown } } | null)?.extended_info?.hints;
  if (!Array.isArray(hints) || hints.length === 0) return undefined;
  const summary = hints.slice(0, 5).map((h: unknown) => {
    const hint = (h ?? {}) as {
      modality?: unknown;
      payment_option?: unknown;
      hint?: { form?: { payment?: unknown; travelers?: unknown }; context_information?: unknown };
    };
    return {
      modality: hint.modality,
      payment_option: hint.payment_option,
      payment: hint.hint?.form?.payment,
    };
  });
  // Viajeros y contexto son iguales en todos los hints: se muestran una vez, del primero.
  const first = (hints[0] ?? {}) as {
    hint?: { form?: { travelers?: unknown }; context_information?: unknown };
  };
  const text = JSON.stringify({
    pagos: summary,
    travelers: first.hint?.form?.travelers,
    context_information: first.hint?.context_information,
  });
  return text.length > MAX_HINT_CHARS ? `${text.slice(0, MAX_HINT_CHARS)}…` : text;
}

/**
 * Lo que mandó un Book que falló, sin datos de nadie: las rutas del cuerpo y sólo los valores
 * enumerados (forma de pago, modalidad, `fiscal_status`, tipos de documento, país emisor,
 * `traveler_reference_id`, tipo de teléfono). Un 500 «Could not start checkout» no decía qué de lo
 * enviado no le gustó (2026-12-17).
 */
export function despegarBookSummary(body: string | undefined): string | undefined {
  if (body === undefined) return undefined;
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(body) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const str = (v: unknown): string =>
    typeof v === 'string' || typeof v === 'number' ? String(v) : '-';
  const arr = (v: unknown): Record<string, unknown>[] =>
    Array.isArray(v) ? (v as Record<string, unknown>[]) : [];
  const obj = (v: unknown): Record<string, unknown> =>
    v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const payment = obj(json['payment']);
  const contact = obj(json['contact_data']);
  const parts = [
    `modality=${str(json['modality'])}`,
    `option_type=${str(payment['option_type'])}`,
    `units=${arr(payment['payment_units']).length}`,
    `invoices=${arr(payment['invoices'])
      .map((i) => {
        const id = obj(i['fiscal_identification']);
        return `${str(i['fiscal_status'])}/${str(id['type'])}/${str(id['issue_country'])}/dir:${i['fiscal_address'] === undefined ? 'no' : 'si'}`;
      })
      .join('|')}`,
    `travelers=${arr(json['travelers'])
      .map((t) => {
        const id = obj(t['identification']);
        return `${str(t['traveler_reference_id'])}:${str(id['type'])}`;
      })
      .join('|')}`,
    `phones=${arr(contact['phones'])
      .map(
        (p) =>
          `${str(p['type'])}/area:${typeof p['area_code'] === 'string' ? p['area_code'].length : 0}`,
      )
      .join('|')}`,
    `context=${json['context_information'] === undefined ? 'no' : 'si'}`,
    `paths=${payloadShape(body).join(',')}`,
  ];
  return parts.join(' ');
}

/**
 * Lo que respondió un Book con HTTP 2xx, sin datos de nadie: estado, sub-estado, si trajo número de
 * reserva y qué productos (tipo y si traen `platform_id` y `pnr`), más las rutas. Un Book con
 * `200` dejaba la orden «pendiente de conciliación» sin decir por qué (2026-12-17).
 */
export function despegarBookResponseSummary(body: string | undefined): string | undefined {
  if (body === undefined) return undefined;
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(body) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const word = (v: unknown): string =>
    typeof v === 'string' && /^[A-Z_]{1,40}$/.test(v) ? v : v === undefined ? '-' : '?';
  const has = (v: unknown): string => (v === undefined || v === null || v === '' ? 'no' : 'si');
  const products = Array.isArray(json['products'])
    ? (json['products'] as Record<string, unknown>[])
        .map(
          (p) =>
            `${word(p['type'])}/platform:${has(p['platform_id'] ?? p['plataform_id'])}/pnr:${has(p['pnr'])}`,
        )
        .join('|')
    : '-';
  return [
    `status=${word(json['status'])}`,
    `sub_status=${word(json['sub_status'])}`,
    `reserva=${has(json['reservationId'] ?? json['reservation_id'])}`,
    `products=${products}`,
    `paths=${payloadShape(body).join(',')}`,
  ].join(' ');
}

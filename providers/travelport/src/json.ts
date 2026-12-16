/**
 * Lectura defensiva del JSON de Travelport.
 *
 * Las respuestas no se validan con un esquema Zod completo a propósito: el contrato publicado es
 * parcial (no tenemos el OAS, docs/travelport/01 §0) y la ayuda declara que algunos campos cambian
 * de objeto a arreglo según el caso. Un esquema estricto rechazaría respuestas buenas; uno laxo no
 * aportaría nada. Se lee con estos helpers y cada mapper decide qué es obligatorio.
 */

export type Json = unknown;
export type JsonObject = Readonly<Record<string, unknown>>;

export function isObject(v: unknown): v is JsonObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function obj(v: unknown): JsonObject | undefined {
  return isObject(v) ? v : undefined;
}

/** Travelport a veces manda un objeto donde el esquema dice arreglo: se normaliza a arreglo. */
export function arr(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  return v === undefined || v === null ? [] : [v];
}

export function objs(v: unknown): JsonObject[] {
  return arr(v).filter(isObject);
}

export function str(v: unknown): string | undefined {
  if (typeof v === 'string') return v.length > 0 ? v : undefined;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return undefined;
}

export function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

export function bool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (v === 'true') return true;
  if (v === 'false') return false;
  return undefined;
}

/** `{ value: "X" }` o `"X"`: Travelport envuelve muchos escalares en `{value}`. */
export function valueOf(v: unknown): string | undefined {
  const o = obj(v);
  return o === undefined ? str(v) : str(o['value']);
}

/** `Identifier.value` de un objeto. */
export function identifierOf(v: unknown): string | undefined {
  return valueOf(obj(v)?.['Identifier']);
}

/**
 * La raíz de una respuesta: Travelport envuelve el cuerpo en una clave con el nombre del tipo
 * (`CatalogProductOfferingsResponse`, `ReservationResponse`…). Si no viene envuelto, se usa tal cual.
 */
export function unwrap(body: unknown, key: string): JsonObject | undefined {
  const root = obj(body);
  if (root === undefined) return undefined;
  return obj(root[key]) ?? root;
}

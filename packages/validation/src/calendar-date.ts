import { z } from 'zod';

/**
 * Una sola definición de «fecha» para todos los módulos (QA-M-03). Antes cada uno tenía la suya:
 * hoteles y autos aceptaban «2027-02-31», paquetes y órdenes no, y clientes cualquier cosa que
 * `Date.parse` entendiera.
 */

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` que existe en el calendario («2034-02-30» no). */
export function isCalendarDate(value: string): boolean {
  if (!ISO_DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Día de calendario: `YYYY-MM-DD` que existe. Es lo que llevan viajes, nacimientos y documentos. */
export const CalendarDateSchema = z
  .string()
  .regex(ISO_DAY, 'fecha esperada YYYY-MM-DD')
  .refine(isCalendarDate, { message: 'esa fecha no existe' });

/**
 * Fecha o fecha y hora que `Date.parse` entiende (`YYYY-MM-DD` o ISO completo), como string. Para
 * los campos que ya aceptaban las dos formas; lo nuevo usa {@link CalendarDateSchema}. Un día con
 * forma `YYYY-MM-DD` tiene que existir también acá.
 */
export const DateInputSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .refine((s) => !Number.isNaN(Date.parse(s)), { message: 'no es una fecha válida' })
  .refine((s) => !ISO_DAY.test(s) || isCalendarDate(s), { message: 'esa fecha no existe' });

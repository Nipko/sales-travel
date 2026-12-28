/**
 * Días hábiles de Colombia, para el plazo legal de una PQR. Fechas `AAAA-MM-DD` de calendario, sin
 * hora: la aritmética va en UTC sólo para no depender de la zona del servidor.
 *
 * Los festivos salen de la Ley 51 de 1983: seis de fecha fija, siete que pasan al lunes siguiente y
 * cinco que dependen de la Pascua.
 */

const DAY_MS = 86_400_000;

function utc(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month - 1, day));
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Domingo de Pascua (algoritmo gregoriano anónimo). */
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(year, month, day);
}

function followingMonday(date: Date): Date {
  return addDays(date, (8 - date.getUTCDay()) % 7);
}

const FIXED: readonly (readonly [number, number])[] = [
  [1, 1],
  [5, 1],
  [7, 20],
  [8, 7],
  [12, 8],
  [12, 25],
];

const MOVED_TO_MONDAY: readonly (readonly [number, number])[] = [
  [1, 6],
  [3, 19],
  [6, 29],
  [8, 15],
  [10, 12],
  [11, 1],
  [11, 11],
];

/** Días desde la Pascua: Jueves y Viernes Santo, y los lunes de Ascensión, Corpus y Sagrado Corazón. */
const FROM_EASTER: readonly number[] = [-3, -2, 43, 64, 71];

export function colombianHolidays(year: number): ReadonlySet<string> {
  const easter = easterSunday(year);
  return new Set(
    [
      ...FIXED.map(([m, d]) => utc(year, m, d)),
      ...MOVED_TO_MONDAY.map(([m, d]) => followingMonday(utc(year, m, d))),
      ...FROM_EASTER.map((n) => addDays(easter, n)),
    ].map(iso),
  );
}

function isBusinessDay(date: Date): boolean {
  const weekday = date.getUTCDay();
  return weekday !== 0 && weekday !== 6 && !colombianHolidays(date.getUTCFullYear()).has(iso(date));
}

/** El día en que se cumplen `days` días hábiles contados desde el siguiente a `from`. */
export function addBusinessDays(from: string, days: number): string {
  let date = new Date(`${from}T00:00:00Z`);
  for (let left = days; left > 0; ) {
    date = addDays(date, 1);
    if (isBusinessDay(date)) left -= 1;
  }
  return iso(date);
}

/** El día de calendario en Colombia de un instante. */
export function colombianDate(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(at);
}

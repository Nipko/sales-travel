/**
 * Hora local de Travelport → ISO 8601 con offset.
 *
 * `Departure`/`Arrival` traen `date` y `time` locales del aeropuerto. Los ejemplos publicados no
 * muestran offset (docs/travelport/01 §4.1), y el canónico exige uno. Orden de preferencia:
 *
 * 1. El offset que traiga la propia hora (`08:15:00-05:00`), si Travelport lo manda.
 * 2. La zona IANA del aeropuerto, de la tabla de abajo.
 * 3. El otro extremo del vuelo + su duración: si sabemos cuándo salió en UTC y cuánto duró, el
 *    offset de llegada es la diferencia con la hora local de llegada (y al revés).
 *
 * Si nada de eso alcanza, el segmento se descarta con aviso: un horario sin offset mal adivinado
 * es una conexión imposible que el vendedor no puede detectar.
 */

const BOGOTA = 'America/Bogota';
const LIMA = 'America/Lima';
const SAO_PAULO = 'America/Sao_Paulo';
const BUENOS_AIRES = 'America/Argentina/Buenos_Aires';
const NEW_YORK = 'America/New_York';
const CHICAGO = 'America/Chicago';
const DENVER = 'America/Denver';
const LOS_ANGELES = 'America/Los_Angeles';
const MEXICO = 'America/Mexico_City';

function zone(tz: string, codes: string): [string, string][] {
  return codes.split(' ').map((c) => [c, tz]);
}

const AIRPORT_TIME_ZONES: ReadonlyMap<string, string> = new Map([
  ...zone(
    BOGOTA,
    'BOG MDE EOH CLO CTG BAQ SMR BGA PEI ADZ CUC MTR PSO LET VUP AXM IBE NVA PPN RCH EYP UIB VVC MZL APO FLA',
  ),
  ...zone(LIMA, 'LIM CUZ AQP PIU TRU IQT JUL TCQ CIX TPP PCL AYP TBP JAU HUU PEM CJA'),
  ...zone(
    SAO_PAULO,
    'GRU CGH VCP GIG SDU BSB CNF PLU SSA REC FOR POA CWB FLN BEL NAT MCZ AJU JPA THE SLZ VIX GYN IGU NVT JOI UDI LDB RAO SJP BPS IOS FEN CAC CXJ MGF PMW XAP',
  ),
  ...zone('America/Manaus', 'MAO'),
  ...zone('America/Cuiaba', 'CGB'),
  ...zone('America/Campo_Grande', 'CGR'),
  ...zone('America/Porto_Velho', 'PVH'),
  ...zone('America/Rio_Branco', 'RBR'),
  ...zone('America/Boa_Vista', 'BVB'),
  ...zone('America/Belem', 'MCP STM'),
  ...zone('America/Guayaquil', 'UIO GYE CUE MEC LOH'),
  ...zone('Pacific/Galapagos', 'GPS SCY'),
  ...zone('America/Santiago', 'SCL ANF CJC IQQ ARI CCP PMC ZCO LSC ZAL'),
  ...zone('America/Punta_Arenas', 'PUQ'),
  ...zone('Pacific/Easter', 'IPC'),
  ...zone(BUENOS_AIRES, 'EZE AEP COR MDZ BRC IGR USH ROS SLA TUC NQN FTE REL CRD MDQ BHI'),
  ...zone('America/Montevideo', 'MVD PDP'),
  ...zone('America/Asuncion', 'ASU'),
  ...zone('America/La_Paz', 'VVI LPB CBB SRE TJA'),
  ...zone('America/Caracas', 'CCS MAR VLN PMV'),
  ...zone('America/Panama', 'PTY'),
  ...zone('America/Costa_Rica', 'SJO LIR'),
  ...zone('America/El_Salvador', 'SAL'),
  ...zone('America/Guatemala', 'GUA FRS'),
  ...zone('America/Tegucigalpa', 'SAP TGU RTB XPL'),
  ...zone('America/Managua', 'MGA'),
  ...zone(MEXICO, 'MEX NLU GDL MTY OAX BJX VER MID QRO SLP AGU TRC'),
  ...zone('America/Cancun', 'CUN CZM'),
  ...zone('America/Tijuana', 'TIJ'),
  ...zone('America/Mazatlan', 'SJD MZT CUL'),
  ...zone('America/Bahia_Banderas', 'PVR'),
  ...zone('America/Santo_Domingo', 'SDQ PUJ STI LRM POP'),
  ...zone('America/Havana', 'HAV VRA'),
  ...zone('America/Puerto_Rico', 'SJU BQN'),
  ...zone('America/Jamaica', 'MBJ KIN'),
  ...zone('America/Aruba', 'AUA'),
  ...zone('America/Curacao', 'CUR'),
  ...zone('America/Port_of_Spain', 'POS'),
  ...zone('America/Barbados', 'BGI'),
  ...zone(
    NEW_YORK,
    'MIA FLL MCO TPA ATL JFK EWR LGA BOS IAD DCA BWI PHL CLT DTW RDU PBI RSW JAX CLE PIT CVG CMH BNA',
  ),
  ...zone(CHICAGO, 'ORD MDW DFW DAL IAH HOU MSP MSY STL AUS SAT MCI MEM MKE'),
  ...zone(DENVER, 'DEN SLC ABQ'),
  ...zone('America/Phoenix', 'PHX'),
  ...zone(LOS_ANGELES, 'LAX SFO SEA LAS SAN SJC OAK PDX SMF SNA'),
  ...zone('America/Toronto', 'YYZ YOW YUL'),
  ...zone('America/Vancouver', 'YVR'),
  ...zone('Europe/Madrid', 'MAD BCN AGP PMI VLC SVQ BIO'),
  ...zone('Atlantic/Canary', 'LPA TFN TFS'),
  ...zone('Europe/Lisbon', 'LIS OPO FAO'),
  ...zone('Europe/Paris', 'CDG ORY NCE LYS'),
  ...zone('Europe/Amsterdam', 'AMS'),
  ...zone('Europe/Berlin', 'FRA MUC BER DUS HAM'),
  ...zone('Europe/London', 'LHR LGW MAN STN'),
  ...zone('Europe/Rome', 'FCO MXP VCE'),
  ...zone('Europe/Zurich', 'ZRH GVA'),
  ...zone('Europe/Brussels', 'BRU'),
  ...zone('Europe/Vienna', 'VIE'),
  ...zone('Europe/Istanbul', 'IST'),
  ...zone('Asia/Dubai', 'DXB'),
  ...zone('Asia/Qatar', 'DOH'),
  ...zone('Asia/Jerusalem', 'TLV'),
  ...zone('Asia/Tokyo', 'NRT HND'),
  ...zone('Asia/Seoul', 'ICN'),
  ...zone('Australia/Sydney', 'SYD'),
  ...zone('Pacific/Auckland', 'AKL'),
]);

export function airportTimeZone(code: string): string | undefined {
  return AIRPORT_TIME_ZONES.get(code.toUpperCase());
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

interface LocalParts {
  readonly date: string;
  readonly hh: number;
  readonly mm: number;
  readonly ss: number;
  readonly offset?: string;
}

function parseLocal(date: string | undefined, time: string | undefined): LocalParts | undefined {
  if (date === undefined || time === undefined || !DATE.test(date)) return undefined;
  const m = TIME.exec(time.trim());
  if (m === null) return undefined;
  const offset = m[4] === undefined ? undefined : normalizeOffset(m[4]);
  return {
    date,
    hh: Number(m[1]),
    mm: Number(m[2]),
    ss: Number(m[3] ?? '0'),
    ...(offset === undefined ? {} : { offset }),
  };
}

function normalizeOffset(raw: string): string {
  if (raw === 'Z') return '+00:00';
  const digits = raw.replace(':', '');
  return `${digits.slice(0, 3)}:${digits.slice(3, 5)}`;
}

/** Minutos de offset (UTC+x) de una zona IANA en un instante. */
function zoneOffsetMinutes(tz: string, utcMs: number): number | undefined {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(utcMs));
    const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
    const asUtc = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour'),
      get('minute'),
      get('second'),
    );
    return Math.round((asUtc - utcMs) / 60_000);
  } catch {
    return undefined;
  }
}

function localAsUtcMs(p: LocalParts): number {
  const [y, mo, d] = p.date.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, mo - 1, d, p.hh, p.mm, p.ss);
}

function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

function offsetMinutesOf(offset: string): number {
  const sign = offset.startsWith('-') ? -1 : 1;
  const [h, m] = offset.slice(1).split(':').map(Number) as [number, number];
  return sign * (h * 60 + m);
}

function iso(p: LocalParts, offsetMinutes: number): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${p.date}T${pad(p.hh)}:${pad(p.mm)}:${pad(p.ss)}${formatOffset(offsetMinutes)}`;
}

/** Offset por zona del aeropuerto para una hora local (dos pasadas por si cruza un cambio DST). */
function offsetByAirport(airport: string, p: LocalParts): number | undefined {
  if (p.offset !== undefined) return offsetMinutesOf(p.offset);
  const tz = airportTimeZone(airport);
  if (tz === undefined) return undefined;
  const naive = localAsUtcMs(p);
  const first = zoneOffsetMinutes(tz, naive);
  if (first === undefined) return undefined;
  return zoneOffsetMinutes(tz, naive - first * 60_000) ?? first;
}

export interface FlightTimesInput {
  readonly origin: string;
  readonly destination: string;
  readonly departureDate?: string;
  readonly departureTime?: string;
  readonly arrivalDate?: string;
  readonly arrivalTime?: string;
  /** Duración declarada del vuelo, si la hay. */
  readonly durationMinutes?: number;
}

export interface FlightTimes {
  readonly departureAt: string;
  readonly arrivalAt: string;
  readonly durationMinutes: number;
}

export function resolveFlightTimes(input: FlightTimesInput): FlightTimes | undefined {
  const dep = parseLocal(input.departureDate, input.departureTime);
  const arr = parseLocal(input.arrivalDate, input.arrivalTime);
  if (dep === undefined || arr === undefined) return undefined;

  let depOff = offsetByAirport(input.origin, dep);
  let arrOff = offsetByAirport(input.destination, arr);
  const dur = input.durationMinutes;

  if (depOff === undefined && arrOff !== undefined && dur !== undefined) {
    const arrUtc = localAsUtcMs(arr) - arrOff * 60_000;
    depOff = Math.round((localAsUtcMs(dep) - (arrUtc - dur * 60_000)) / 60_000);
  }
  if (arrOff === undefined && depOff !== undefined && dur !== undefined) {
    const depUtc = localAsUtcMs(dep) - depOff * 60_000;
    arrOff = Math.round((localAsUtcMs(arr) - (depUtc + dur * 60_000)) / 60_000);
  }
  if (depOff === undefined || arrOff === undefined) return undefined;
  // Un offset fuera de ±14 h es un cálculo roto, no una zona.
  if (Math.abs(depOff) > 14 * 60 || Math.abs(arrOff) > 14 * 60) return undefined;

  const depUtc = localAsUtcMs(dep) - depOff * 60_000;
  const arrUtc = localAsUtcMs(arr) - arrOff * 60_000;
  const elapsed = Math.round((arrUtc - depUtc) / 60_000);
  const durationMinutes = dur !== undefined && dur > 0 ? dur : elapsed;
  if (durationMinutes <= 0 || elapsed <= 0) return undefined;

  return { departureAt: iso(dep, depOff), arrivalAt: iso(arr, arrOff), durationMinutes };
}

/** `PT2H35M` → 155. `P1DT2H` → 1560. */
export function isoDurationMinutes(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:\d+(?:\.\d+)?S)?)?$/.exec(v.trim());
  if (m === null) return undefined;
  const total = Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return total > 0 ? total : undefined;
}

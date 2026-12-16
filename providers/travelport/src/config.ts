import { z } from '@sales-travel/validation';

/**
 * Hosts de Travelport TripServices (Air v11).
 *
 * `.net` es el host que dan las guías de autenticación y la lista de endpoints. La guía de
 * Reservation Retrieve escribe `api.pp.travelport.com` en un ejemplo: no se adopta hasta verlo
 * en el sandbox (docs/travelport/01-analisis-integracion.md §3).
 */
export const TRAVELPORT_HOSTS = {
  pp: {
    auth: 'https://auth.pp.travelport.net/oauth/token',
    api: 'https://api.pp.travelport.net',
  },
  prod: {
    auth: 'https://auth.travelport.net/oauth/token',
    api: 'https://api.travelport.net',
  },
} as const;

export type TravelportEnvironment = keyof typeof TRAVELPORT_HOSTS;

/** Sistemas GDS de Travelport que admite `TVP-PCC-CORE` (`{PCC}_{GDS}`). */
export const TRAVELPORT_GDS_CODES = ['1G', '1P', '1V'] as const;
export type TravelportGdsCode = (typeof TRAVELPORT_GDS_CODES)[number];

/** Carriles de contenido de la búsqueda (`contentSourceList`). */
export const TRAVELPORT_CONTENT_SOURCES = ['GDS', 'NDC'] as const;
export type TravelportContentSource = (typeof TRAVELPORT_CONTENT_SOURCES)[number];

export const TRAVELPORT_PCC_PATTERN = /^[A-Z0-9]{3,4}$/;

export const TravelportConfigSchema = z
  .object({
    environment: z.enum(['pp', 'prod']).default('pp'),
    /** Base sin versión, p. ej. `https://api.pp.travelport.net`. Ausente = la del entorno. */
    apiHost: z.string().url().optional(),
    /** URL completa del token. Ausente = la del entorno. */
    authUrl: z.string().url().optional(),
    username: z.string().min(1),
    password: z.string().min(1),
    clientId: z.string().min(1),
    clientSecret: z.string().min(1),
    /** `XAUTH_TRAVELPORT_ACCESSGROUP`. Gana sobre `pcc` si vienen los dos (regla de Travelport). */
    accessGroup: z.string().min(1).max(200).optional(),
    pcc: z.string().regex(TRAVELPORT_PCC_PATTERN).optional(),
    gds: z.enum(TRAVELPORT_GDS_CODES).default('1G'),
    /**
     * Por defecto sólo GDS: el NDC por Travelport exige provisión por aerolínea y la lista
     * publicada no trae a ninguna aerolínea LATAM (docs/travelport/01 §1).
     */
    contentSources: z.array(z.enum(TRAVELPORT_CONTENT_SOURCES)).min(1).default(['GDS']),
    /** `offersPerPage` de la búsqueda. Travelport lo exige en `Journey` para las llamadas por referencia. */
    offersPerPage: z.number().int().min(1).max(200).default(50),
    /** Valor de `Accept-Version` / `Content-Version`. */
    apiVersion: z.enum(['11', '11_1']).default('11'),
    requestTimeoutMs: z.number().int().min(1_000).max(120_000).default(45_000),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.accessGroup === undefined && cfg.pcc === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['pcc'],
        message: 'accessGroup or pcc is required',
      });
    }
  });

export type TravelportConfig = z.infer<typeof TravelportConfigSchema>;
export type TravelportConfigInput = z.input<typeof TravelportConfigSchema>;

/** Error de configuración: sólo NOMBRES de campo, nunca valores. */
export class TravelportConfigError extends Error {
  constructor(readonly fields: readonly string[]) {
    super(`configuración de Travelport inválida: ${fields.join(', ')}`);
    this.name = 'TravelportConfigError';
  }
}

export function parseTravelportConfig(input: TravelportConfigInput): TravelportConfig {
  const parsed = TravelportConfigSchema.safeParse(input);
  if (parsed.success) return parsed.data;
  const fields = [
    ...new Set(parsed.error.issues.map((i) => (i.path.length ? i.path.join('.') : 'config'))),
  ].sort();
  throw new TravelportConfigError(fields);
}

const REQUIRED_CREDENTIALS = ['username', 'password', 'clientId', 'clientSecret'] as const;

/**
 * Los campos sin los que no hay token ni oficina. El factory los consulta ANTES de construir para
 * que la negativa sea una ausencia explicada y no un 500.
 */
export function missingTravelportCredentials(input: Partial<Record<string, unknown>>): string[] {
  const missing: string[] = REQUIRED_CREDENTIALS.filter((k) => !nonEmpty(input[k]));
  if (!nonEmpty(input['accessGroup']) && !nonEmpty(input['pcc'])) missing.push('pcc');
  return missing;
}

function nonEmpty(v: unknown): boolean {
  return typeof v === 'string' && v.trim().length > 0;
}

export function travelportApiBase(cfg: TravelportConfig): string {
  return (cfg.apiHost ?? TRAVELPORT_HOSTS[cfg.environment].api).replace(/\/+$/, '');
}

export function travelportAuthUrl(cfg: TravelportConfig): string {
  return cfg.authUrl ?? TRAVELPORT_HOSTS[cfg.environment].auth;
}

/**
 * Entorno que dicen los HOSTS, no la declaración: un host con `.pp.` es preproducción. Ausente =
 * el del entorno declarado. Es la misma regla que Sabre (`sabreEnvironmentOfHosts`): una cuenta
 * marcada de pruebas con host productivo no se usa.
 */
export function travelportHostEnvironment(url: string): TravelportEnvironment | undefined {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  if (host === 'api.pp.travelport.net' || host === 'auth.pp.travelport.net') return 'pp';
  if (host === 'api.travelport.net' || host === 'auth.travelport.net') return 'prod';
  return undefined;
}

/** `TVP-PCC-CORE`: `{PCC}_{GDS}`, p. ej. `79JP_1G`. */
export function pccCoreHeader(cfg: Pick<TravelportConfig, 'pcc' | 'gds'>): string | undefined {
  return cfg.pcc === undefined ? undefined : `${cfg.pcc}_${cfg.gds}`;
}

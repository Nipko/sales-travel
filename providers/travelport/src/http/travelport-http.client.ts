import type { LoggerPort } from '@sales-travel/core';
import { pccCoreHeader, travelportApiBase, type TravelportConfig } from '../config';
import type { TravelportTokenService } from '../auth/token.service';
import {
  TRAVELPORT_COMMUNICATION_ERROR_CODE,
  TravelportApiError,
  TravelportBusinessError,
  type TravelportIssue,
} from '../errors';
import { isObject, num, objs, str } from '../json';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

export interface TravelportRequest {
  readonly method: HttpMethod;
  /** Relativa a `/{version}/`, p. ej. `air/catalog/search/catalogproductofferings`. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string | boolean | undefined>>;
  readonly body?: unknown;
  /** Para correlacionar con nuestro request-context (`TraceId`, eco en `traceId`). */
  readonly traceId?: string;
  /** Cabeceras propias de una operación (`TVP-Feature-Set`, `RetainFlag`…). */
  readonly extraHeaders?: Readonly<Record<string, string>>;
}

export interface TravelportResponse {
  readonly status: number;
  readonly data: unknown;
  readonly issues: readonly TravelportIssue[];
  readonly traceId?: string;
}

type FetchLike = typeof fetch;

/** Versión de la ruta (`/11/…`). `11_1` es sólo de cabecera: la ruta sigue siendo `/11/`. */
const PATH_VERSION = '11';

/**
 * Cliente HTTP de TripServices.
 *
 * - Cabeceras obligatorias de Travelport: `Accept-Encoding` (sin ella no hay tráfico productivo,
 *   error 2514), versión, y access group o `TVP-PCC-CORE`.
 * - Un 401 invalida el token y se reintenta UNA vez. Nada más se reintenta: un timeout en un
 *   `commit` no dice si la reserva se creó, y quien decide es el saga, releyendo.
 * - Errores de negocio con HTTP 200: se leen de `Result/Error` en cualquier raíz.
 */
export class TravelportHttpClient {
  constructor(
    private readonly cfg: TravelportConfig,
    private readonly tokens: TravelportTokenService,
    private readonly logger?: LoggerPort,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async send(req: TravelportRequest): Promise<TravelportResponse> {
    const first = await this.once(req);
    if (first.status !== 401) return this.finish(req, first);
    this.tokens.invalidate();
    return this.finish(req, await this.once(req));
  }

  /** Como {@link send}, pero un `Result/Error` lanza {@link TravelportBusinessError}. */
  async sendOk(req: TravelportRequest): Promise<TravelportResponse> {
    const res = await this.send(req);
    assertNoErrors(req.path, res.issues);
    return res;
  }

  private async once(req: TravelportRequest): Promise<{ status: number; text: string }> {
    const token = await this.tokens.getToken();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Accept-Encoding': 'gzip, deflate',
      'Accept-Version': this.cfg.apiVersion,
      'Content-Version': this.cfg.apiVersion,
      'Cache-Control': 'no-cache',
      ...(req.extraHeaders ?? {}),
    };
    if (this.cfg.accessGroup !== undefined) {
      headers['XAUTH_TRAVELPORT_ACCESSGROUP'] = this.cfg.accessGroup;
    } else {
      const core = pccCoreHeader(this.cfg);
      if (core !== undefined) headers['TVP-PCC-CORE'] = core;
    }
    if (req.traceId !== undefined) headers['TraceId'] = req.traceId;
    if (req.body !== undefined) headers['Content-Type'] = 'application/json';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.cfg.requestTimeoutMs);
    try {
      const res = await this.fetchImpl(this.url(req), {
        method: req.method,
        headers,
        ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }),
        signal: controller.signal,
      });
      return { status: res.status, text: await res.text() };
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      throw new TravelportApiError(0, req.path, name === 'AbortError' ? 'timeout' : 'network');
    } finally {
      clearTimeout(timer);
    }
  }

  private finish(
    req: TravelportRequest,
    raw: { status: number; text: string },
  ): TravelportResponse {
    let data: unknown = undefined;
    if (raw.text.trim().length > 0) {
      try {
        data = JSON.parse(raw.text);
      } catch {
        throw new TravelportApiError(raw.status, req.path, 'non-JSON response');
      }
    }
    const issues = extractIssues(data);
    const traceId = findTraceId(data);

    if (issues.some((i) => i.sourceCode === TRAVELPORT_COMMUNICATION_ERROR_CODE)) {
      // Con HTTP 200, pero es una caída del host: cuenta para el circuito.
      throw new TravelportApiError(502, req.path, 'communication error', issues);
    }
    if (raw.status === 401 || raw.status === 403) {
      throw new TravelportApiError(raw.status, req.path, 'unauthorized', issues);
    }
    if (raw.status >= 500 || (raw.status >= 400 && issues.length === 0)) {
      throw new TravelportApiError(raw.status, req.path, 'http error', issues);
    }
    if (raw.status >= 400) throw new TravelportBusinessError(req.path, issues);

    if (issues.length > 0) {
      this.logger?.warn('travelport.result_issues', {
        path: req.path,
        traceId,
        // Sólo códigos: el texto del proveedor puede repetir nombres de pasajeros.
        codes: issues.map((i) => `${i.severity}:${i.sourceId ?? '?'}/${i.sourceCode ?? '?'}`),
      });
    }
    return { status: raw.status, data, issues, ...(traceId === undefined ? {} : { traceId }) };
  }

  private url(req: TravelportRequest): string {
    const base = `${travelportApiBase(this.cfg)}/${PATH_VERSION}/${req.path.replace(/^\/+/, '')}`;
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(req.query ?? {})) {
      if (v !== undefined) params.set(k, String(v));
    }
    const qs = params.toString();
    return qs.length > 0 ? `${base}?${qs}` : base;
  }
}

export function assertNoErrors(path: string, issues: readonly TravelportIssue[]): void {
  if (issues.some((i) => i.severity === 'ERROR')) throw new TravelportBusinessError(path, issues);
}

/**
 * `Result.Error[]` y `Result.Warning[]` de la raíz, esté o no envuelta en `XxxResponse`.
 */
export function extractIssues(data: unknown): TravelportIssue[] {
  if (!isObject(data)) return [];
  const roots = [data, ...Object.values(data).filter(isObject)];
  const out: TravelportIssue[] = [];
  for (const root of roots) {
    const result = root['Result'];
    if (!isObject(result)) continue;
    for (const [key, severity] of [
      ['Error', 'ERROR'],
      ['Warning', 'WARNING'],
    ] as const) {
      for (const e of objs(result[key])) {
        const statusCode = num(e['StatusCode']);
        const sourceId = str(e['SourceID']);
        const sourceCode = str(e['SourceCode']);
        const category = str(e['category']) ?? str(e['Category']);
        const message = str(e['Message']);
        out.push({
          severity,
          ...(statusCode === undefined ? {} : { statusCode }),
          ...(sourceId === undefined ? {} : { sourceId }),
          ...(sourceCode === undefined ? {} : { sourceCode }),
          ...(category === undefined ? {} : { category }),
          ...(message === undefined ? {} : { message }),
        });
      }
    }
    break;
  }
  return out;
}

function findTraceId(data: unknown): string | undefined {
  if (!isObject(data)) return undefined;
  const direct = str(data['traceId']);
  if (direct !== undefined) return direct;
  for (const v of Object.values(data)) {
    if (isObject(v)) {
      const t = str(v['traceId']);
      if (t !== undefined) return t;
    }
  }
  return undefined;
}

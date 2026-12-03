import { travelportAuthUrl, type TravelportConfig } from '../config';
import { TravelportApiError } from '../errors';

const TOKEN_PATH = '/oauth/token';
/** Margen antes del vencimiento declarado. El token dura 24 h (docs/travelport/01 §3). */
const EXPIRY_MARGIN_S = 300;
const TOKEN_TIMEOUT_MS = 15_000;

interface CachedToken {
  readonly value: string;
  readonly expiresAt: number;
}

type FetchLike = typeof fetch;

/**
 * OAuth 2.0 password grant contra `auth(.pp).travelport.net/oauth/token`.
 *
 * Una instancia por cuenta (el factory cachea el adapter por `provider_account`): dos agencias BYOC
 * nunca comparten token. Las peticiones concurrentes esperan el mismo fetch en vuelo; Travelport
 * limita a 50 tokens por segundo por IP y pide no pedir uno por llamada.
 */
export class TravelportTokenService {
  private cached: CachedToken | null = null;
  private inflight: Promise<string> | null = null;

  constructor(
    private readonly cfg: TravelportConfig,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async getToken(): Promise<string> {
    if (this.cached !== null && this.now() < this.cached.expiresAt) return this.cached.value;
    if (this.inflight !== null) return this.inflight;
    this.inflight = this.fetchToken().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  /** Tras un 401 en una llamada: el token cacheado ya no sirve. */
  invalidate(): void {
    this.cached = null;
  }

  private async fetchToken(): Promise<string> {
    const body = new URLSearchParams({
      grant_type: 'password',
      username: this.cfg.username,
      password: this.cfg.password,
      client_id: this.cfg.clientId,
      client_secret: this.cfg.clientSecret,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TOKEN_TIMEOUT_MS);
    let res: Response;
    try {
      res = await this.fetchImpl(travelportAuthUrl(this.cfg), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
        signal: controller.signal,
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      throw new TravelportApiError(0, TOKEN_PATH, name === 'AbortError' ? 'timeout' : 'network');
    } finally {
      clearTimeout(timer);
    }

    const text = await res.text();
    // El cuerpo de error del token puede repetir el usuario: no se propaga, sólo el status.
    if (!res.ok) throw new TravelportApiError(res.status, TOKEN_PATH, 'token rejected');

    let data: Record<string, unknown>;
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new TravelportApiError(res.status, TOKEN_PATH, 'non-JSON token response');
    }
    const token = data['access_token'];
    const rawExpires = data['expires_in'];
    const expiresIn = typeof rawExpires === 'string' ? Number(rawExpires) : rawExpires;
    if (typeof token !== 'string' || token.length === 0) {
      throw new TravelportApiError(res.status, TOKEN_PATH, 'missing access_token');
    }
    const ttl =
      typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn > 0
        ? expiresIn
        : 86_400;
    this.cached = {
      value: token,
      expiresAt: this.now() + Math.max(60, ttl - EXPIRY_MARGIN_S) * 1000,
    };
    return token;
  }
}

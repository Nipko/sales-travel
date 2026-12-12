import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  AgentCarsAdapter,
  AGENT_CARS_BASE_URLS,
  AGENT_CARS_SUGGEST_URL,
  normalizeAgentCarsBaseUrl,
  type AgentCarsConfig,
} from '@sales-travel/agent-cars';
import { ProviderCredentialsService } from '../provider-credentials/provider-credentials.service.js';
import { FakeCarsAdapter } from '../providers-fake/fake-cars.js';
import { fakeProvidersEnabled } from '../providers-fake/fake-flights.js';

const PROVIDER_CODE = 'agent-cars';

/**
 * Construye el adapter AgentCars con las credenciales del tenant (BYOC), resueltas por jerarquía
 * (propia o heredada del consolidador). Si el tenant no tiene ni hereda una `provider_account`,
 * cae a las credenciales globales de entorno. Cachea instancias por credenciales
 * (`byoc:{ownerTenantId}:{updatedAt}`, o `env`).
 */
@Injectable()
export class AgentCarsProviderFactory {
  private readonly cache = new Map<string, AgentCarsAdapter>();
  /**
   * INF-4: en el stack E2E (`fakeProvidersEnabled`, que lanza en cualquier otro ambiente) todos los
   * nodos alquilan con la arrendadora falsa. Uno para el proceso: la reserva que hizo una llamada
   * la tiene que encontrar la siguiente.
   */
  private readonly fake = fakeProvidersEnabled() ? new FakeCarsAdapter() : undefined;

  constructor(private readonly creds: ProviderCredentialsService) {}

  async forTenant(tenantId: string): Promise<AgentCarsAdapter> {
    if (this.fake) return this.fake;
    let key: string;
    let cfg: AgentCarsConfig;

    try {
      const resolved = await this.creds.resolve(tenantId, PROVIDER_CODE);
      cfg = this.toConfig(resolved.credentials, resolved.config);
      key = `byoc:${resolved.ownerTenantId}:${resolved.updatedAt.getTime()}`;
    } catch (err) {
      if (!(err instanceof NotFoundException)) throw err;
      cfg = this.envConfig();
      key = 'env';
    }

    let adapter = this.cache.get(key);
    if (!adapter) {
      adapter = new AgentCarsAdapter(cfg);
      this.cache.set(key, adapter);
      this.evictStale(key);
    }
    return adapter;
  }

  /**
   * ¿La cuenta de AgentCars con la que opera el tenant es suya? Una heredada del consolidador (o la
   * del entorno, que es de la plataforma) la comparten otras agencias: su reporte diario trae
   * también las reservas de ellas. Una cuenta propia sin token opera con el de la plataforma: su
   * reporte es el de toda la plataforma, así que tampoco cuenta como suya.
   */
  async ownsAccount(tenantId: string): Promise<boolean> {
    try {
      const resolved = await this.creds.resolve(tenantId, PROVIDER_CODE);
      return (
        resolved.ownerTenantId === tenantId &&
        str(resolved.credentials['accessToken']) !== undefined
      );
    } catch (err) {
      if (err instanceof NotFoundException) return false;
      throw err;
    }
  }

  /** Conserva sólo la entrada vigente por owner (al rotar credenciales el `updatedAt` cambia la key). */
  private evictStale(currentKey: string): void {
    if (!currentKey.startsWith('byoc:')) return;
    const ownerPrefix = currentKey.split(':').slice(0, 2).join(':') + ':';
    for (const k of this.cache.keys()) {
      if (k !== currentKey && k.startsWith(ownerPrefix)) this.cache.delete(k);
    }
  }

  private toConfig(
    credentials: Record<string, unknown>,
    config: Record<string, unknown>,
  ): AgentCarsConfig {
    const baseUrl =
      str(config['baseUrl']) ??
      process.env['AGENT_CARS_BASE_URL'] ??
      AGENT_CARS_BASE_URLS.development;
    const suggestUrl =
      str(config['suggestUrl']) ?? process.env['AGENT_CARS_SUGGEST_URL'] ?? AGENT_CARS_SUGGEST_URL;
    const ownToken = str(credentials['accessToken']);
    // El token va en la query de cada llamada: prestarle el de la plataforma a una cuenta que apunta
    // a otro host se lo mandaba a ese host. Sólo se presta hacia los hosts de AgentCars o los del
    // entorno.
    if (ownToken === undefined && !(trustedBaseUrl(baseUrl) && trustedSuggestUrl(suggestUrl))) {
      throw new UnprocessableEntityException(
        'La cuenta de AgentCars apunta a una dirección propia y no tiene Access Token. Carga el token de esa cuenta en Mi Red → Credenciales → AgentCars, o deja la dirección oficial de AgentCars.',
      );
    }
    return {
      accessToken: ownToken ?? process.env['AGENT_CARS_ACCESS_TOKEN'] ?? '',
      baseUrl,
      suggestUrl,
      sourceCountry: str(config['sourceCountry']) ?? process.env['AGENT_CARS_SOURCE'] ?? '',
      ...(str(config['language']) && { language: str(config['language']) }),
    };
  }

  private envConfig(): AgentCarsConfig {
    const cfg: AgentCarsConfig = {
      accessToken: process.env['AGENT_CARS_ACCESS_TOKEN'] ?? '',
      baseUrl: process.env['AGENT_CARS_BASE_URL'] ?? AGENT_CARS_BASE_URLS.development,
      suggestUrl: process.env['AGENT_CARS_SUGGEST_URL'] ?? AGENT_CARS_SUGGEST_URL,
      sourceCountry: process.env['AGENT_CARS_SOURCE'] ?? '',
    };
    if (process.env['AGENT_CARS_LANGUAGE']) cfg.language = process.env['AGENT_CARS_LANGUAGE'];
    return cfg;
  }
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function originOf(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(normalizeAgentCarsBaseUrl(raw));
    return url.origin.toLowerCase();
  } catch {
    return undefined;
  }
}

/** Hosts de la API de AgentCars (pruebas y producción) o el del entorno. */
function trustedBaseUrl(baseUrl: string): boolean {
  const origin = originOf(baseUrl);
  if (origin === undefined) return false;
  const trusted = [...Object.values(AGENT_CARS_BASE_URLS), process.env['AGENT_CARS_BASE_URL']].map(
    originOf,
  );
  return trusted.includes(origin);
}

/** El suggest oficial (no lleva token, pero una cuenta que lo cambia no es la de la plataforma). */
function trustedSuggestUrl(suggestUrl: string): boolean {
  const origin = originOf(suggestUrl);
  if (origin === undefined) return false;
  return [AGENT_CARS_SUGGEST_URL, process.env['AGENT_CARS_SUGGEST_URL']]
    .map(originOf)
    .includes(origin);
}

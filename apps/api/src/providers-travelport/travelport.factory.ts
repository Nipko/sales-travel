import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { ProviderEnvironment } from '@sales-travel/canonical';
import {
  TRAVELPORT_CONTENT_SOURCES,
  TRAVELPORT_GDS_CODES,
  TRAVELPORT_OPERATIONS,
  TRAVELPORT_TICKETING_FOPS,
  TravelportConfigError,
  TravelportFlightAdapter,
  missingTravelportCredentials,
  travelportHostEnvironment,
  type TravelportConfigInput,
  type TravelportContentSource,
  type TravelportEnvironment,
  type TravelportGdsCode,
  type TravelportOperation,
  type TravelportTicketingFop,
} from '@sales-travel/travelport';
import { z } from '@sales-travel/validation';
import {
  ProviderCredentialsService,
  type ResolvedProviderAccount,
} from '../provider-credentials/provider-credentials.service.js';
import {
  ProviderAccountIncompleteError,
  type CallPolicy,
  type FlightProviderAdapter,
  type ProviderCapabilities,
  type ProviderSettlement,
  type ProviderVertical,
  type TenantAdapter,
  type TenantProviderFactory,
} from '../providers/provider.types.js';
import { humanizeTravelportError } from './travelport-errors.js';

export const TRAVELPORT_PROVIDER_CODE = 'travelport';

const TravelportOperationsSchema = z.array(z.enum(TRAVELPORT_OPERATIONS));

/** Una lista de `TRAVELPORT_OPERATIONS` que no se entiende. Tumba el arranque: no se adivina. */
export class TravelportOperationsConfigError extends Error {
  constructor(readonly invalid: readonly string[]) {
    super(
      `TRAVELPORT_OPERATIONS tiene valores que no se reconocen: [${invalid.join(', ')}]. Se admiten: ${TRAVELPORT_OPERATIONS.join(', ')}.`,
    );
    this.name = 'TravelportOperationsConfigError';
  }
}

/**
 * `TRAVELPORT_OPERATIONS` → operaciones encendidas. Vacía = ninguna: emisión y void nacen apagadas
 * hasta pasar su prueba en el sandbox, igual que `SABRE_OPERATIONS`.
 */
export function parseTravelportOperations(
  raw: string | undefined,
): ReadonlySet<TravelportOperation> {
  const values = (raw ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
  const parsed = TravelportOperationsSchema.safeParse(values);
  if (!parsed.success) {
    const known: readonly string[] = TRAVELPORT_OPERATIONS;
    throw new TravelportOperationsConfigError([
      ...new Set(values.filter((v) => !known.includes(v))),
    ]);
  }
  return new Set(parsed.data);
}

/** Lo que el vendedor ve cuando el entorno declarado y el host no coinciden. Sin valores. */
export const TRAVELPORT_ENVIRONMENT_MISMATCH_DETAIL =
  'La cuenta de Travelport declara un entorno que no coincide con sus hosts. No se vende con ella hasta corregirla en Mi Red → Credenciales.';

/**
 * Factory de adapters Travelport por tenant. Sólo BYOC: no hay credenciales de plataforma por
 * entorno, igual que Sabre. Sin cuenta usable, Travelport queda AUSENTE de la búsqueda.
 *
 * Nace `opt-in`: el superadmin lo enciende por tenant desde el panel cuando la cuenta pase su
 * prueba en preproducción (docs/travelport/01 §8).
 */
@Injectable()
export class TravelportProviderFactory implements TenantProviderFactory<FlightProviderAdapter> {
  readonly code = TRAVELPORT_PROVIDER_CODE;
  readonly vertical: ProviderVertical = 'flights';
  readonly defaultCallPolicy: CallPolicy = 'opt-in';
  /**
   * Como Sabre: el tiquete sale en CASH (o factura) por BSP y lo paga el dueño de la cuenta, así
   * que la reserva retiene la cartera del nodo que vende y la de su red (SAB-FD-2 A; docs/platform/12
   * §14). Sin declararlo, Travelport caía en `provider-direct` y reservaba sin retener nada (CAMP-39).
   * Una cuenta de preproducción (`pp`) no retiene: la decide el entorno, como CERT en Sabre.
   */
  readonly settlement: ProviderSettlement = 'network-wallet';
  readonly capabilities: ProviderCapabilities;

  private readonly logger = new Logger('Travelport');
  private readonly cache = new Map<string, TravelportFlightAdapter>();
  private readonly operations: ReadonlySet<TravelportOperation>;

  constructor(private readonly creds: ProviderCredentialsService) {
    this.operations = parseTravelportOperations(process.env['TRAVELPORT_OPERATIONS']);
    this.capabilities = {
      retrieve: true,
      cancel: true,
      pay: false,
      services: false,
      reshop: false,
      issue: this.operations.has('issue'),
      ticketCheck: this.operations.has('issue'),
      void: this.operations.has('void'),
      seatMap: false,
      addServices: false,
      modify: false,
    };
  }

  async forTenant(tenantId: string): Promise<FlightProviderAdapter> {
    return (await this.resolveForTenant(tenantId)).adapter;
  }

  async resolveForTenant(tenantId: string): Promise<TenantAdapter<FlightProviderAdapter>> {
    const resolved = await this.creds.resolve(tenantId, TRAVELPORT_PROVIDER_CODE);
    return this.adapterForAccount(resolved, tenantId);
  }

  /** La postventa sale con la cuenta (PCC y entorno) con que se creó la reserva. */
  async resolveForOrder(
    tenantId: string,
    orderId: string,
  ): Promise<TenantAdapter<FlightProviderAdapter>> {
    const resolved = await this.creds.resolveForOrder(tenantId, orderId);
    if (resolved.providerCode !== TRAVELPORT_PROVIDER_CODE) {
      throw new NotFoundException('la cuenta de la orden no es de Travelport');
    }
    return this.adapterForAccount(resolved, tenantId);
  }

  humanizeError(err: unknown): string {
    return humanizeTravelportError(err);
  }

  private adapterForAccount(
    resolved: ResolvedProviderAccount,
    tenantId: string,
  ): TenantAdapter<FlightProviderAdapter> {
    const input = travelportConfigFromAccount(resolved.credentials, resolved.config);
    const credentialSource = resolved.inherited ? 'inherited' : 'own';

    const missing = missingTravelportCredentials(input);
    if (missing.length > 0) {
      this.logger.warn(
        `credenciales de Travelport incompletas para ${tenantId} (origen: ${credentialSource}): faltan [${missing.join(', ')}] — proveedor NO habilitado`,
      );
      throw new ProviderAccountIncompleteError(TRAVELPORT_PROVIDER_CODE, missing);
    }
    const environment = travelportEnvironmentOf(input);
    if (environment === undefined) {
      this.logger.warn(`entorno de Travelport incoherente con sus hosts para ${tenantId}`);
      throw new ProviderAccountIncompleteError(TRAVELPORT_PROVIDER_CODE, ['environment']);
    }

    const key = `byoc:${resolved.ownerTenantId}:${resolved.id}:${resolved.updatedAt.getTime()}`;
    let adapter = this.cache.get(key);
    if (adapter === undefined) {
      try {
        adapter = new TravelportFlightAdapter(input, {
          operations: this.operations,
          ticketingFormOfPayment: ticketingFopOf(resolved.config),
          ...(str(resolved.config['invoiceNumber']) === undefined
            ? {}
            : { invoiceNumber: str(resolved.config['invoiceNumber'])! }),
        });
      } catch (err) {
        if (err instanceof TravelportConfigError) {
          throw new ProviderAccountIncompleteError(TRAVELPORT_PROVIDER_CODE, err.fields);
        }
        throw err;
      }
      this.cache.set(key, adapter);
      this.evictStale(key);
    }

    const providerEnvironment: ProviderEnvironment = environment === 'prod' ? 'live' : 'test';
    return {
      adapter,
      credentialSource,
      providerEnvironment,
      accountOwnerTenantId: resolved.ownerTenantId,
      accountId: resolved.id,
      accountUpdatedAt: resolved.updatedAt,
    };
  }

  private evictStale(currentKey: string): void {
    const ownerPrefix = currentKey.split(':').slice(0, 3).join(':') + ':';
    for (const k of this.cache.keys()) {
      if (k !== currentKey && k.startsWith(ownerPrefix)) this.cache.delete(k);
    }
  }
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

/**
 * Cuenta BYOC → configuración del ACL. Secretos sólo del blob cifrado (`password`,
 * `clientSecret`); `username` y `clientId` del blob o de `config`, como el `epr` de Sabre.
 */
export function travelportConfigFromAccount(
  credentials: Readonly<Record<string, unknown>>,
  config: Readonly<Record<string, unknown>>,
): TravelportConfigInput {
  const pick = (k: string): string | undefined => str(credentials[k]) ?? str(config[k]);
  const environment: TravelportEnvironment = config['environment'] === 'prod' ? 'prod' : 'pp';
  const gds = str(config['gds'])?.toUpperCase();
  const contentSources = (str(config['contentSources']) ?? 'GDS')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s): s is TravelportContentSource =>
      (TRAVELPORT_CONTENT_SOURCES as readonly string[]).includes(s),
    );
  const accessGroup = pick('accessGroup');
  const pcc = pick('pcc')?.toUpperCase();
  const apiHost = str(config['apiHost']);
  const authUrl = str(config['authUrl']);
  return {
    environment,
    username: str(credentials['username']) ?? str(config['username']) ?? '',
    password: str(credentials['password']) ?? '',
    clientId: pick('clientId') ?? '',
    clientSecret: str(credentials['clientSecret']) ?? '',
    gds: (TRAVELPORT_GDS_CODES as readonly string[]).includes(gds ?? '')
      ? (gds as TravelportGdsCode)
      : '1G',
    contentSources: contentSources.length > 0 ? contentSources : ['GDS'],
    ...(accessGroup === undefined ? {} : { accessGroup }),
    ...(pcc === undefined ? {} : { pcc }),
    ...(apiHost === undefined ? {} : { apiHost }),
    ...(authUrl === undefined ? {} : { authUrl }),
  };
}

/**
 * Entorno efectivo: el declarado, siempre que los hosts propios (si los hay) sean de ese mismo
 * entorno. Un host que no es de Travelport no tiene entorno conocido y la cuenta no se usa.
 */
export function travelportEnvironmentOf(
  input: Pick<TravelportConfigInput, 'environment' | 'apiHost' | 'authUrl'>,
): TravelportEnvironment | undefined {
  const declared = input.environment ?? 'pp';
  for (const url of [input.apiHost, input.authUrl]) {
    if (url === undefined) continue;
    if (travelportHostEnvironment(url) !== declared) return undefined;
  }
  return declared;
}

function ticketingFopOf(config: Readonly<Record<string, unknown>>): TravelportTicketingFop {
  const raw = str(config['ticketingFormOfPayment'])?.toUpperCase();
  return (TRAVELPORT_TICKETING_FOPS as readonly string[]).includes(raw ?? '')
    ? (raw as TravelportTicketingFop)
    : 'CASH';
}

import { Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { z } from '@sales-travel/validation';
import { KillSwitchStore } from '../provider-enablement/kill-switch.store.js';
import {
  BreakerRejectionError,
  killLevel,
  type KillLevel,
} from '../search/circuit-breaker.service.js';
import {
  CallPolicySchema,
  DEFAULT_PROVIDER_SETTLEMENT,
  FLIGHT_PROVIDER_FACTORIES,
  FLIGHT_PROVIDER_FLAGS,
  PLATFORM_DISABLED_TEXT,
  ProviderAccountIncompleteError,
  ProviderAccountNotAllowedError,
  ProviderDisabledByPlatformError,
  ProviderNotAvailableError,
  ProviderOrderAccountUnavailableError,
  isDisabledByPlatform,
  isProviderEnabled,
  killSwitchedSaleError,
  type CallPolicy,
  type FlightProviderAdapter,
  type FlightProviderResolution,
  type OrderProviderRef,
  type ProviderCapabilities,
  type ProviderEnablementEntry,
  type ProviderFlagsPort,
  type ProviderSettlement,
  type RegisteredProvider,
  type ResolvedProvider,
  type SkippedProvider,
  type TenantAdapter,
  type TenantProviderFactory,
  type UnavailableProvider,
} from './provider.types.js';
import { DEFAULT_PROVIDER_ENVIRONMENT } from './provider-environment.js';

/**
 * Proveedores a los que la plataforma presta SUS credenciales cuando el tenant no tiene ni
 * hereda una cuenta. Es el comportamiento legacy del único proveedor de vuelos que existía;
 * se conserva para él y NO se extiende al resto por defecto.
 */
const DEFAULT_PLATFORM_PROVIDERS = 'latam-ndc';

const CodeListSchema = z.array(z.string().min(1));
const PolicyOverridesSchema = z.record(CallPolicySchema);

function parseCodes(raw: string): string[] {
  return CodeListSchema.parse(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

/**
 * `FLIGHT_PROVIDER_CALL_POLICIES=code:always,otro:opt-in`. Se valida con Zod y se parsea al
 * arrancar, no en cada búsqueda: un valor mal escrito tiene que tumbar el despliegue, no
 * convertirse en un proveedor que deja de llamarse sin que nadie lo note.
 */
function parsePolicyOverrides(raw: string): Record<string, CallPolicy> {
  const entries = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((pair) => {
      const idx = pair.indexOf(':');
      return [pair.slice(0, idx).trim(), pair.slice(idx + 1).trim()] as const;
    });
  return PolicyOverridesSchema.parse(Object.fromEntries(entries));
}

/**
 * Resolución de UN proveedor: o sale llamable, o sale la ausencia con su motivo.
 */
type ProviderResolutionOutcome =
  | { readonly ok: true; readonly provider: ResolvedProvider<FlightProviderAdapter> }
  | { readonly ok: false; readonly absence: UnavailableProvider };

/**
 * Registry de proveedores de vuelos por tenant.
 *
 * Antes, el servicio de búsqueda inyectaba el factory de UN proveedor concreto y lo nombraba
 * en una constante; sumar otro obligaba a reescribir el servicio, las órdenes y la post-venta.
 * Acá se resuelve, por tenant: qué proveedores están habilitados, con qué credenciales, qué
 * saben hacer y cuándo se les puede llamar.
 */
@Injectable()
export class FlightProviderRegistry {
  private readonly logger = new Logger(FlightProviderRegistry.name);
  private readonly factories: readonly TenantProviderFactory<FlightProviderAdapter>[];
  private readonly platformDefaults: readonly string[];
  private readonly policyOverrides: Readonly<Record<string, CallPolicy>>;

  constructor(
    @Inject(FLIGHT_PROVIDER_FACTORIES)
    factories: TenantProviderFactory<FlightProviderAdapter>[],
    @Inject(FLIGHT_PROVIDER_FLAGS) private readonly flags: ProviderFlagsPort,
    /** Sin él (tests que arman el registry a mano) sólo cuenta `PROVIDERS_DISABLED`. */
    @Optional() private readonly killSwitches?: KillSwitchStore,
  ) {
    // Orden ESTABLE, alfabético por code: es parte de la clave de caché y del orden de
    // `providers[]` en la respuesta. Un orden que dependa del orden de inyección produce
    // cache misses y una lista que salta entre búsquedas idénticas.
    this.factories = [...factories].sort((a, b) =>
      a.code < b.code ? -1 : a.code > b.code ? 1 : 0,
    );

    const codes = new Set<string>();
    for (const f of this.factories) {
      if (codes.has(f.code)) throw new Error(`code de proveedor duplicado: '${f.code}'`);
      codes.add(f.code);
    }

    this.platformDefaults = parseCodes(
      process.env['PLATFORM_DEFAULT_FLIGHT_PROVIDERS'] ?? DEFAULT_PLATFORM_PROVIDERS,
    );
    this.policyOverrides = parsePolicyOverrides(process.env['FLIGHT_PROVIDER_CALL_POLICIES'] ?? '');
  }

  /**
   * Proveedores llamables para el tenant, más los habilitados que esta búsqueda no llama, más
   * los que la plataforma conoce pero este tenant no puede usar.
   *
   * `unavailable` es lo que hace explicable una lista corta: un proveedor sin credenciales
   * usables ya no cae a fixtures ni desaparece en silencio — sale nombrado, con el motivo.
   */
  async forTenant(tenantId: string): Promise<FlightProviderResolution> {
    const active: ResolvedProvider<FlightProviderAdapter>[] = [];
    const skipped: SkippedProvider[] = [];
    const unavailable: UnavailableProvider[] = [];

    for (const factory of this.factories) {
      const callPolicy = this.policyOf(factory);

      // La habilitación se consulta ANTES de resolver credenciales y para TODOS los proveedores,
      // no sólo los 'opt-in': el superadmin puede apagar también uno que se llama siempre. Un
      // proveedor apagado no recibe ninguna llamada, ni al proveedor ni a la bóveda.
      const decision = await this.flags.decisionFor(tenantId, factory.code);
      if (!isProviderEnabled(decision, callPolicy)) {
        skipped.push(
          isDisabledByPlatform(decision)
            ? { code: factory.code, reason: 'platform-disabled', detail: PLATFORM_DISABLED_TEXT }
            : { code: factory.code, reason: 'opt-in-disabled' },
        );
        continue;
      }

      const resolved = await this.resolve(tenantId, factory, callPolicy);
      if (resolved.ok) active.push(resolved.provider);
      else unavailable.push(resolved.absence);
    }

    return { active, skipped, unavailable };
  }

  /**
   * Un proveedor concreto con la cuenta VIGENTE del tenant: la base de {@link byCodeForOffer} y la
   * post-venta de una orden que no guardó cuenta ({@link forOrder}). La post-venta entra siempre por
   * {@link forOrder}, que es quien sabe si la orden se hizo con otra cuenta.
   *
   * NO consulta la habilitación: ni el flag de `opt-in` ni el apagado de la plataforma. Apagar un
   * proveedor corta las ventas nuevas ({@link byCodeForOffer}), no deja sin post-venta lo que ya
   * se vendió.
   */
  async byCode(tenantId: string, code: string): Promise<ResolvedProvider<FlightProviderAdapter>> {
    const factory = this.factories.find((f) => f.code === code);
    if (!factory) throw new ProviderNotAvailableError(code);

    const resolved = await this.resolve(tenantId, factory, this.policyOf(factory));
    if (!resolved.ok) throw new ProviderNotAvailableError(code);
    return resolved.provider;
  }

  /**
   * El proveedor de una orden YA hecha, con la cuenta con la que se reservó (RF-29): la post-venta
   * de una agencia que después cambió de cuenta sigue saliendo con la anterior, que es la única que
   * el proveedor reconoce para esa reserva. Leerla con otra diría "no existe" de una reserva viva, y
   * cancelarla con otra no la cancela.
   *
   * Una orden sin cuenta guardada (de un proveedor que no la guarda, o anterior a que la guardara)
   * sale con la vigente, como {@link byCode}. Una con cuenta nunca cae a otra: si la suya ya no está
   * disponible para el tenant (salió de su red, se desactivó o quedó incompleta), o el proveedor ya
   * no sabe operar por cuenta, se para con {@link ProviderOrderAccountUnavailableError}.
   *
   * Como {@link byCode}, NO consulta la habilitación: apagar un proveedor corta las ventas nuevas, no
   * deja sin post-venta lo que ya se vendió. Sí respeta el apagado de emergencia TOTAL (`all`), con
   * el mismo 503 que el circuit breaker: hay llamadas de post-venta que no pasan por él, y en un
   * incidente con `all` operaciones quiso frenar también lo que ya se vendió.
   *
   * @throws BreakerRejectionError (503, `kill-switch`) con el apagado de emergencia total.
   */
  async forOrder(
    tenantId: string,
    order: OrderProviderRef,
  ): Promise<ResolvedProvider<FlightProviderAdapter>> {
    const factory = this.factories.find((f) => f.code === order.provider);
    if (!factory) throw new ProviderNotAvailableError(order.provider);
    if (this.killLevelOf(factory.code) === 'all') {
      throw new BreakerRejectionError(
        factory.code,
        'kill-switch',
        `El proveedor ${factory.code} está temporalmente deshabilitado.`,
      );
    }
    if (order.providerAccountId === null) return this.byCode(tenantId, order.provider);
    if (factory.resolveForOrder === undefined) {
      throw new ProviderOrderAccountUnavailableError(factory.code);
    }

    let resolved;
    try {
      resolved = await factory.resolveForOrder(tenantId, order.orderId);
    } catch (err) {
      // Incompleta también es `NotFoundException`: para esta reserva, lo mismo que no tenerla.
      // Cualquier otro error (bóveda caída, credencial corrupta) sí se propaga.
      if (err instanceof NotFoundException) {
        throw new ProviderOrderAccountUnavailableError(factory.code);
      }
      throw err;
    }
    return this.toResolved(factory, resolved, this.policyOf(factory));
  }

  /**
   * El proveedor de una orden ya hecha para una operación que sigue siendo VENTA sobre ella: emitir
   * sus tiquetes. Sale con la cuenta de la reserva, como {@link forOrder}, y además se corta si la
   * plataforma apagó el proveedor para el tenant: apagar un proveedor frena las ventas nuevas, y
   * emitir es la que compromete el dinero. Consultar y cancelar lo vendido siguen por
   * {@link forOrder}, que no mira la habilitación.
   *
   * El apagado de emergencia (cualquier nivel, `sales` o `all`) también la corta, como en
   * {@link byCodeForOffer}: emitir y vender servicios no pasan todos por el circuit breaker, y sin
   * esto se seguía emitiendo contra un proveedor apagado durante un incidente.
   *
   * @throws ProviderDisabledByPlatformError (400) si la plataforma lo apagó, para el tenant o de
   *   emergencia, sin tocar la bóveda.
   * @throws ProviderOrderAccountUnavailableError (409) si la cuenta de la reserva ya no está.
   */
  async forOrderSale(
    tenantId: string,
    order: OrderProviderRef,
  ): Promise<ResolvedProvider<FlightProviderAdapter>> {
    const factory = this.factories.find((f) => f.code === order.provider);
    if (factory === undefined) throw new ProviderNotAvailableError(order.provider);
    if (this.killLevelOf(factory.code) !== undefined) throw killSwitchedSaleError(factory.code);
    if (isDisabledByPlatform(await this.flags.decisionFor(tenantId, factory.code))) {
      throw new ProviderDisabledByPlatformError(factory.code);
    }
    return this.forOrder(tenantId, order);
  }

  /**
   * ¿Las órdenes de este proveedor guardan la cuenta con la que se reservaron? Sólo si su factory
   * sabe volver a operar con ella ({@link forOrder}): grabar una cuenta que después nadie puede
   * resolver dejaría a la reserva sin post-venta.
   */
  recordsOrderAccount(code: string): boolean {
    return this.factories.find((f) => f.code === code)?.resolveForOrder !== undefined;
  }

  /**
   * Quién liquida lo que se reserva con este proveedor: con `network-wallet` la reserva retiene la
   * cartera de la red como un hotel. Un proveedor que no lo declara, o que no existe, cobra por su
   * cuenta y no retiene nada.
   */
  settlementOf(code: string): ProviderSettlement {
    return this.factories.find((f) => f.code === code)?.settlement ?? DEFAULT_PROVIDER_SETTLEMENT;
  }

  /**
   * Un proveedor concreto para seguir la VENTA de una oferta que él ya emitió: revalidar el precio
   * y crear la orden.
   *
   * Si la plataforma lo apagó para el tenant, o lo apagó de emergencia para todos (la variable o el
   * panel), 400 sin tocar la bóveda: una venta nueva no se abre con un proveedor apagado, aunque la
   * oferta venga de una búsqueda anterior al apagado. Un `opt-in` que simplemente nadie encendió NO
   * se corta aquí, como antes: la oferta ya la emitió ese proveedor.
   */
  async byCodeForOffer(
    tenantId: string,
    code: string,
  ): Promise<ResolvedProvider<FlightProviderAdapter>> {
    const factory = this.factories.find((f) => f.code === code);
    if (factory === undefined) throw new ProviderNotAvailableError(code);
    // La revalidación y la creación de la orden de vuelos no pasan por el circuit breaker, que es
    // quien aplica el apagado de emergencia: sin esto, una oferta buscada antes del apagado se
    // seguía reservando. Cualquier nivel (`sales` o `all`) corta la venta.
    if (this.killLevelOf(factory.code) !== undefined) throw killSwitchedSaleError(factory.code);
    if (isDisabledByPlatform(await this.flags.decisionFor(tenantId, factory.code))) {
      throw new ProviderDisabledByPlatformError(factory.code);
    }
    return this.byCode(tenantId, code);
  }

  /** El apagado de emergencia vigente (variable o panel), como lo aplica el circuit breaker. */
  private killLevelOf(code: string): KillLevel | undefined {
    return killLevel(code, this.killSwitches?.panelLevel(code));
  }

  /**
   * Los proveedores registrados con su política efectiva, sin tocar credenciales ni flags. Para el
   * panel de la plataforma, que decide sobre proveedores y no sobre cuentas.
   */
  registeredProviders(): RegisteredProvider[] {
    return this.factories.map((f) => ({
      code: f.code,
      vertical: f.vertical,
      callPolicy: this.policyOf(f),
    }));
  }

  /**
   * Lo que la plataforma decidió sobre cada proveedor para el tenant, con la política con la que se
   * compara, sin resolver credenciales. Es la misma consulta que hace {@link forTenant}: el panel
   * ve lo que ve la búsqueda.
   */
  async enablementOf(tenantId: string): Promise<ProviderEnablementEntry[]> {
    const entries: ProviderEnablementEntry[] = [];
    for (const provider of this.registeredProviders()) {
      entries.push({
        ...provider,
        decision: await this.flags.decisionFor(tenantId, provider.code),
      });
    }
    return entries;
  }

  /**
   * Sólo los codes habilitados, en orden estable. Para la clave de caché.
   *
   * Resuelve igual que `forTenant` porque la habilitación depende de las credenciales del
   * tenant; no cuesta una construcción de adapter por llamada: cada factory cachea sus
   * instancias por credenciales.
   */
  async codesForTenant(tenantId: string): Promise<string[]> {
    const { active } = await this.forTenant(tenantId);
    return active.map((p) => p.code);
  }

  /**
   * Qué sabe hacer un proveedor. Es estático por proveedor (no depende del tenant), así que
   * no toca credenciales: sirve para gatear la post-venta antes de resolver nada.
   * `undefined` = no es un proveedor de vuelos conocido.
   */
  capabilitiesOf(code: string): ProviderCapabilities | undefined {
    return this.factories.find((f) => f.code === code)?.capabilities;
  }

  /** Traductor de errores del proveedor. Sin factory conocido, el mensaje crudo. */
  humanizeError(code: string, err: unknown): string {
    const factory = this.factories.find((f) => f.code === code);
    if (factory) return factory.humanizeError(err);
    return err instanceof Error ? err.message : String(err);
  }

  private policyOf(factory: TenantProviderFactory<FlightProviderAdapter>): CallPolicy {
    return this.policyOverrides[factory.code] ?? factory.defaultCallPolicy;
  }

  /**
   * Resuelve UN proveedor para el tenant, o dice por qué no.
   *
   * Devuelve un resultado etiquetado y no `null`: la ausencia viaja a la respuesta del endpoint
   * con su motivo, y un `null` obligaría al llamador a reconstruirlo a posteriori —adivinando—.
   */
  private async resolve(
    tenantId: string,
    factory: TenantProviderFactory<FlightProviderAdapter>,
    callPolicy: CallPolicy,
  ): Promise<ProviderResolutionOutcome> {
    let resolved;
    try {
      resolved = await factory.resolveForTenant(tenantId);
    } catch (err) {
      // Cuenta cargada pero a medias: la acción del vendedor es COMPLETARLA, no cargarla.
      if (err instanceof ProviderAccountIncompleteError) {
        return {
          ok: false,
          absence: {
            code: factory.code,
            reason: 'incomplete-account',
            detail: `Faltan datos en la cuenta de este proveedor (${err.missingFields.join(', ')}). Complétala en Mi Red → Credenciales.`,
          },
        };
      }
      // Hay cuenta, pero el factory no vende con ella: la acción la dice el propio factory. Sin
      // esto caía en "no tiene credenciales", que manda a cargar una cuenta que ya está cargada.
      if (err instanceof ProviderAccountNotAllowedError) {
        return {
          ok: false,
          absence: { code: factory.code, reason: 'no-credentials', detail: err.detail },
        };
      }
      // Sin cuenta resoluble y sin fallback: el proveedor no está habilitado para el tenant.
      // Cualquier otro error (bóveda caída, credencial corrupta) sí se propaga.
      if (err instanceof NotFoundException) return { ok: false, absence: this.sinCuenta(factory) };
      throw err;
    }

    if (resolved.credentialSource === 'env' && !this.platformDefaults.includes(factory.code)) {
      // Sin esta puerta, un tenant sin credenciales propias saldría igual al proveedor con la
      // cuenta de la plataforma: consultas facturadas a quien no las pidió y, peor, tarifas de
      // un PCC que no es el suyo.
      this.logger.debug(
        `${factory.code} sin credenciales propias y sin fallback de plataforma: no habilitado`,
      );
      return { ok: false, absence: this.sinCuenta(factory) };
    }

    return { ok: true, provider: this.toResolved(factory, resolved, callPolicy) };
  }

  /** Lo que declaró el factory, con la política efectiva y sin huecos en el entorno. */
  private toResolved(
    factory: TenantProviderFactory<FlightProviderAdapter>,
    resolved: TenantAdapter<FlightProviderAdapter>,
    callPolicy: CallPolicy,
  ): ResolvedProvider<FlightProviderAdapter> {
    // Precedencia: override de entorno > lo que declare la CUENTA del tenant > default del
    // factory. El override va primero porque es el kill-switch de operaciones (contener el
    // coste de un proveedor que cobra por consulta), y una cuenta no puede desarmarlo.
    return {
      code: factory.code,
      adapter: resolved.adapter,
      credentialSource: resolved.credentialSource,
      capabilities: factory.capabilities,
      callPolicy: this.policyOverrides[factory.code] ?? resolved.callPolicy ?? callPolicy,
      // Sin dato, `live`: es lo que eran todas las cuentas antes de que el factory lo declarara.
      environment: resolved.providerEnvironment ?? DEFAULT_PROVIDER_ENVIRONMENT,
      ...(resolved.accountId === undefined ? {} : { accountId: resolved.accountId }),
      ...(resolved.accountUpdatedAt === undefined
        ? {}
        : { accountUpdatedAt: resolved.accountUpdatedAt }),
    };
  }

  private sinCuenta(factory: TenantProviderFactory<FlightProviderAdapter>): UnavailableProvider {
    return {
      code: factory.code,
      reason: 'no-credentials',
      detail:
        'Esta agencia no tiene credenciales propias ni heredadas para este proveedor. Cárgalas en Mi Red → Credenciales.',
    };
  }
}

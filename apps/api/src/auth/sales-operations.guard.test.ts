import { readdirSync, statSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ForbiddenException,
  Logger,
  RequestMethod,
  type ArgumentsHost,
  type ExecutionContext,
} from '@nestjs/common';
import {
  CONTROLLER_WATERMARK,
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { MetadataScanner, Reflector } from '@nestjs/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AllExceptionsFilter } from '../all-exceptions.filter.js';
import { AppModule } from '../app.module.js';
import type { Role } from '../database/database.types.js';
import { requestContextStorage } from '../request-context/request-context.js';
import { IS_PUBLIC_KEY } from './decorators/public.decorator.js';
import { ROLES_KEY } from './decorators/roles.decorator.js';
import { SALES_OPERATION_KEY } from './decorators/sales-operation.decorator.js';
import { RolesGuard } from './guards/roles.guard.js';
import { PLATFORM_ROLES, SELLING_ROLES } from './roles.js';
import { PlatformRoleCannotSellError } from './sales-operation-errors.js';

/**
 * GUARD: el superadmin cuadra la red pero no vende (modelo Planetour, 2026-09-28).
 *
 * `RolesGuard` le da a la plataforma un pase libre en los controles de administración y se lo
 * quita en las rutas `@SalesOperation()`. Que una ruta sea o no una venta no se puede deducir del
 * código, así que este archivo lleva el inventario: TODAS las rutas que sirve `AppModule`, cada
 * una clasificada con su motivo. Falla si aparece una ruta sin clasificar, si la marca de una ruta
 * no coincide con su clasificación, o si el superadmin llega a una venta.
 *
 * Sumar una ruta a la API obliga a decidir acá si vende. Una venta es lo que da precio o
 * disponibilidad para vender o lo que compromete la venta; la post-venta de lectura, las
 * correcciones (cancelar, reintentar, rechazar un hold) y la administración no lo son.
 */

type Controller = abstract new (...args: never[]) => unknown;

interface Clase {
  readonly venta: boolean;
  readonly motivo: string;
}

function venta(motivo: string, ...rutas: string[]): [string, Clase][] {
  return rutas.map((ruta) => [ruta, { venta: true, motivo }]);
}

function noVenta(motivo: string, ...rutas: string[]): [string, Clase][] {
  return rutas.map((ruta) => [ruta, { venta: false, motivo }]);
}

const ENTRADAS: [string, Clase][] = [
  // ───────────────────────── Ventas ─────────────────────────
  ...venta(
    'búsqueda y revalidación de vuelos, las vueltas de una ida elegida, las otras tarifas de un vuelo y el mapa de asientos de la oferta que se va a reservar',
    'POST /search/flights',
    'POST /search/flights/returns',
    'POST /search/flights/fares',
    'POST /search/flights/price-calendar',
    'POST /search/offer-price',
    'POST /search/seat-map',
  ),
  ...venta(
    'búsqueda de hoteles con precio, también el tramo siguiente de una búsqueda por destino',
    'POST /hotels/availability',
    'POST /hotels/availability/more',
    'POST /hotels/detail',
  ),
  ...venta(
    'reserva de hotel: PreBook, comisión del prebook, medios de pago, Book y ver o aceptar un salto de precio',
    'POST /hotels/prebook',
    'POST /hotels/commission',
    'GET /hotels/payments',
    'POST /hotels/book',
    'GET /hotels/reservations/:id/recovery',
    'POST /hotels/reservations/:id/recovery',
  ),
  ...venta(
    'búsqueda de autos con precio',
    'POST /cars/search',
    'POST /cars/selection',
    'GET /cars/rate-detail',
  ),
  ...venta(
    'reserva de autos y confirmación de una reserva retenida (release)',
    'POST /cars/book',
    'POST /cars/reservations/release',
  ),
  ...venta(
    'actividades de Despegar: búsqueda, modalidades, disponibilidad con precio, Orlando por shopping, prebook y book',
    'GET /activities/search',
    'GET /activities/:id/modalities',
    'POST /activities/availability',
    'POST /activities/shopping',
    'POST /activities/prebook',
    'POST /activities/book',
  ),
  ...venta(
    'órdenes: crear, pagar o emitir, recotizar y vender servicios adicionales',
    'POST /orders',
    'POST /orders/:id/pay',
    'POST /orders/:id/payment-link',
    'POST /orders/:id/issue',
    'POST /orders/:id/reshop',
    'POST /orders/:id/services',
    'POST /orders/:id/services/add',
  ),
  ...venta(
    'cotizaciones: crear, editar y enviar',
    'POST /quotations',
    'PATCH /quotations/:id/status',
    'PATCH /quotations/:id/customer',
    'POST /quotations/:id/send-email',
  ),
  ...venta(
    'paquetes: crear y editar',
    'POST /packages',
    'PATCH /packages/:id',
    'POST /packages/:id/items',
    'DELETE /packages/:id/items/:itemId',
  ),
  ...venta(
    'pagar o emitir una reserva con la cartera',
    'POST /portfolios/hold-booking',
    'POST /portfolios/orders/:orderId/approve',
  ),

  // ───────────────────────── No ventas ─────────────────────────
  ...noVenta(
    'pública: sin usuario no hay rol que vender',
    'GET /health',
    'GET /airports',
    'POST /auth/register',
    'POST /auth/login',
    'POST /auth/forgot-password',
    'POST /auth/reset-password',
    'POST /auth/mfa/verify',
    'POST /auth/seats/release',
    'POST /auth/verify-email',
    'POST /invitations/preview',
    'POST /invitations/accept',
    // Los logos de marca (QA-H-38): los muestra el PDF que recibe el cliente final.
    'GET /blobs/tenants/:tenantId/:file',
  ),
  ...noVenta(
    'la cuenta propia: sesión, dispositivos, contraseña, MFA, su nombre y aceptar una invitación con ella',
    'POST /auth/switch-tenant',
    'GET /auth/session',
    'POST /auth/logout',
    'POST /auth/logout-all',
    'GET /auth/sessions',
    'POST /auth/sessions/:id/revoke',
    'GET /auth/trusted-devices',
    'POST /auth/trusted-devices/:id/revoke',
    'POST /auth/trusted-devices/revoke-all',
    'POST /auth/change-password',
    'GET /auth/mfa',
    'POST /auth/mfa/enroll',
    'POST /auth/mfa/confirm',
    'POST /auth/mfa/recovery-codes',
    'POST /auth/mfa/disable',
    'POST /auth/step-up',
    'POST /auth/resend-verification',
    'GET /me',
    'PATCH /me',
    'GET /me/memberships',
    'POST /invitations/join',
  ),
  ...noVenta(
    'administración de la red: nodos, usuarios, invitaciones, marca y configuración',
    'GET /admin/tenants',
    'POST /admin/tenants',
    'PATCH /admin/tenants/:id',
    'PATCH /admin/tenants/:id/seats',
    'POST /admin/tenants/:id/move',
    'GET /admin/users',
    'GET /admin/users/:userId',
    'GET /admin/users/:userId/impact',
    'GET /admin/users/:userId/audit',
    'GET /admin/exports/users',
    'POST /admin/users',
    'PATCH /admin/users/status',
    'PATCH /admin/memberships/role',
    'PATCH /admin/memberships/status',
    'POST /admin/memberships/remove',
    'GET /admin/memberships/impact',
    'GET /admin/invitations',
    'GET /admin/legacy-passwords',
    'POST /admin/legacy-passwords/require-reset',
    'POST /invitations',
    'GET /invitations',
    'POST /invitations/:id/revoke',
    'POST /invitations/:id/resend',
    'GET /tenants/network',
    'GET /tenants/network/sales',
    'GET /tenants/network/audit',
    'GET /tenants/network/users',
    'GET /tenants/:id/config',
    'PATCH /tenants/:id/config',
    'GET /tenants/:id/seats',
    'POST /tenants/:id/seats/sessions/:sessionId/release',
    'POST /tenants/:id/members/:userId/reset-mfa',
    'POST /tenants/:id/members/:userId/revoke-sessions',
    'POST /tenants/:id/members/:userId/send-password-reset',
    'POST /tenants/:id/members/:userId/require-password-reset',
    'POST /tenants/:id/members/:userId/unlock',
    'GET /tenants/:id/members/:userId',
    'GET /tenants/:id/members/:userId/audit',
    'GET /tenants/:id/members-export',
    'POST /tenants/:id/members/:userId/sessions/:sessionId/revoke',
    'GET /tenants/:id/branding',
    'GET /tenants/:id/branding/own',
    'PATCH /tenants/:id/branding',
    'POST /tenants/:id/brand-assets',
    'POST /mail/test',
  ),
  ...noVenta(
    'administración de proveedores: credenciales, habilitación, salud, apagado de emergencia, visibilidad, conciliación y payloads',
    'POST /provider-accounts',
    'GET /provider-accounts',
    'GET /provider-accounts/resolve',
    'POST /provider-accounts/:accountId/reconciliation',
    'GET /provider-accounts/:accountId/reconciliation',
    'GET /admin/providers',
    'GET /admin/providers/tenants/:tenantId',
    'PUT /admin/providers/:code/global',
    'DELETE /admin/providers/:code/global',
    'PUT /admin/providers/:code/tenants/:tenantId',
    'DELETE /admin/providers/:code/tenants/:tenantId',
    'GET /admin/providers/health',
    'PUT /admin/providers/:code/kill-switch',
    'POST /admin/providers/:code/kill-switch/clear',
    'POST /admin/providers/:code/circuit/reset',
    'GET /provider-disclosure',
    'PATCH /provider-disclosure',
    'GET /provider-payloads/requests/:requestId',
    'GET /provider-payloads/orders/:orderId',
  ),
  ...noVenta(
    'gobierno de proveedores y formas de pago: catálogo, perfiles, asignación a nodos y reglas del superadmin',
    'GET /admin/governance/catalog',
    'GET /admin/governance/profiles',
    'POST /admin/governance/profiles',
    'PUT /admin/governance/profiles/:id',
    'POST /admin/governance/profiles/:id/duplicate',
    'POST /admin/governance/profiles/:id/archive',
    'PUT /admin/governance/profiles/:id/default',
    'GET /admin/governance/rules',
    'PUT /admin/governance/rules',
    'GET /admin/governance/payment-board',
    'GET /admin/governance/tenants/:tenantId',
    'PUT /admin/governance/tenants/:tenantId/profile',
  ),
  ...noVenta(
    'superadmins plenos y supervisados, y las solicitudes de cambio que aprueba un pleno (docs/platform/16)',
    'GET /admin/platform-admins',
    'GET /admin/platform-admins/me',
    'POST /admin/platform-admins',
    'PUT /admin/platform-admins/:userId/supervision',
    'POST /admin/platform-admins/:userId/revoke',
    'GET /admin/change-requests',
    'POST /admin/change-requests/:id/approve',
    'POST /admin/change-requests/:id/reject',
    'POST /admin/change-requests/:id/cancel',
  ),
  ...noVenta(
    'tarifas en otra moneda para pruebas: interruptor del superadmin por nodo, sin precio',
    'GET /admin/tenants/:id/foreign-currency-fares',
    'PATCH /admin/tenants/:id/foreign-currency-fares',
  ),
  ...noVenta(
    'diagnóstico de la plataforma: qué le falta a cada sucursal para probar una reserva de hotel, sin precio',
    'GET /admin/hotels/readiness',
  ),
  ...noVenta(
    'reglas de precio y su simulador: configuración, no venta',
    'GET /pricing/rules',
    'POST /pricing/rules',
    'DELETE /pricing/rules/:id',
    'POST /pricing/waterfall',
  ),
  ...noVenta(
    'reportes de lectura',
    'GET /reports/dashboard',
    'GET /reports/operations',
    'GET /reports/sales-metrics',
    'GET /reports/commissions',
  ),
  ...noVenta(
    'clientes y CRM: gestionan la cartera de clientes, no cotizan ni reservan',
    'POST /customers',
    'GET /customers',
    'GET /customers/search',
    'POST /customers/upsert',
    'GET /customers/:id',
    'PATCH /customers/:id',
    'DELETE /customers/:id',
    'POST /crm/opportunities',
    'GET /crm/opportunities',
    'GET /crm/opportunities/:id',
    'PATCH /crm/opportunities/:id',
    'POST /crm/interactions',
    'GET /crm/interactions/customer/:customerId',
    'POST /crm/tasks',
    'GET /crm/tasks',
    'POST /crm/tasks/:id/complete',
    'POST /crm/tasks/reassign',
  ),
  ...noVenta(
    'datos de referencia sin precio: autocompletar destinos, monedas de búsqueda, oficinas y tipos de tarifa',
    'GET /hotels/suggestions',
    'GET /hotels/currencies',
    'GET /cars/suggestions',
    'GET /cars/offices',
    'GET /cars/rates',
  ),
  ...noVenta(
    'lo que la agencia puede reservar (tarifas no reembolsables), para marcar tarifas: sin precio',
    'GET /hotels/booking-permissions',
  ),
  ...noVenta(
    'ficha estática de un hotel, sin precio: la usa también el voucher de una reserva hecha',
    'GET /hotels/content/:providerCode/:hotelId',
  ),
  ...noVenta(
    'fotos, tamaño y descripción de las habitaciones de un hotel: contenido estático sin precio',
    'GET /hotels/content/:providerCode/:hotelId/rooms',
  ),
  ...noVenta(
    'fotos de los resultados por lote: contenido estático sin precio, por el cupo de fondo',
    'POST /hotels/content/batch',
  ),
  ...noVenta(
    'post-venta de lectura',
    'GET /orders',
    'GET /orders/:id',
    'POST /orders/:id/retrieve',
    'GET /orders/:id/cancellation-estimate',
    'GET /orders/:id/operations',
    'GET /orders/:id/ticket-check',
    'GET /orders/:id/payment-options',
    'GET /orders/:id/travelers',
    'GET /hotels/reservations/:id',
    'GET /hotels/reservations/:id/cancel-quote',
    'GET /hotels/reservations/:id/special-requests',
    'POST /cars/reservation',
    'GET /cars/daily-report',
    'GET /quotations',
    'GET /quotations/:id',
    'GET /packages',
    'GET /packages/:id',
    'GET /portfolios',
    'GET /portfolios/transactions',
    'GET /portfolios/deposit-reports',
    'GET /portfolios/network-holds',
  ),
  ...noVenta(
    'actividades: si el proveedor está encendido, y la post-venta de una reserva hecha (leerla, cotizar y hacer la cancelación)',
    'GET /activities/status',
    'GET /activities/reservations/:reservationId',
    'POST /activities/reservations/:reservationId/cancel-preview',
    'POST /activities/reservations/:reservationId/cancel',
  ),
  ...noVenta(
    'post-venta: reenvía la confirmación de una reserva ya hecha',
    'POST /orders/:id/send-confirmation',
  ),
  ...noVenta(
    'post-venta: pedido especial al hotel (cuna, llegada tarde) sobre una reserva hecha; no da precio ni cobra',
    'POST /hotels/reservations/:id/special-requests',
  ),
  ...noVenta(
    'corrección: cancelar lo vendido (también anulando sus tiquetes o quitando servicios adicionales), reintentar una cancelación o rechazar un hold',
    'POST /orders/:id/cancel',
    'POST /orders/:id/void',
    'POST /orders/:id/services/remove',
    'POST /orders/:id/operations/:opId/retry',
    'POST /hotels/reservations/:id/cancel',
    'POST /cars/reservations/cancel',
    'POST /portfolios/orders/:orderId/reject',
  ),
  ...noVenta(
    'corrección: los datos de los pasajeros de una reserva hecha (documento, viajero frecuente, servicios especiales); no da precio ni cobra',
    'PATCH /orders/:id/travelers',
  ),
  ...noVenta(
    'la agencia y su cartera: informa depósitos; las rutas viejas de movimientos responden 403',
    'POST /portfolios/deposit-reports',
    'POST /portfolios/deposit',
    'POST /portfolios/withdraw',
    'PATCH /portfolios/credit-limit',
  ),
  ...noVenta(
    'quien financia a un nodo gestiona sus carteras: monedas, cupo, depósitos, ajustes e informes',
    'GET /tenants/:tenantId/portfolios',
    'POST /tenants/:tenantId/portfolios',
    'PATCH /tenants/:tenantId/portfolios/:portfolioId',
    'POST /tenants/:tenantId/portfolios/:portfolioId/deposits',
    'POST /tenants/:tenantId/portfolios/:portfolioId/adjustments',
    'GET /tenants/:tenantId/portfolios/transactions',
    'GET /tenants/:tenantId/portfolios/deposit-reports',
    'GET /tenants/:tenantId/portfolios/network-holds',
    'POST /tenants/:tenantId/portfolios/deposit-reports/:reportId/approve',
    'POST /tenants/:tenantId/portfolios/deposit-reports/:reportId/reject',
  ),
  ...noVenta(
    'el superadmin ve en una cola los depósitos informados de toda la red (sólo lectura)',
    'GET /admin/deposit-reports',
    'GET /admin/deposit-reports/pending-count',
  ),
  ...noVenta(
    'el Resumen de la plataforma: agregados de toda la red para el superadmin (sólo lectura)',
    'GET /admin/overview',
  ),
  ...noVenta(
    'Sistema › Procesos: si el barrido, la conciliación y los catálogos están corriendo (sólo lectura)',
    'GET /admin/system/jobs',
  ),
  ...noVenta(
    'Plataforma → Estado: el semáforo de la plataforma y los pendientes del proyecto (sólo lectura)',
    'GET /admin/status',
  ),
  ...noVenta(
    'Salud de proveedores: cómo respondieron a las búsquedas de toda la red (sólo lectura)',
    'GET /admin/system/providers',
  ),
  ...noVenta(
    'el estado de los proveedores para la agencia: agregados de la red, sin llamar a nadie (sólo lectura)',
    'GET /search/provider-status',
  ),
  ...noVenta(
    'Actividad de la plataforma: quién hizo qué en toda la red, y su exportación auditada (sólo lectura)',
    'GET /admin/audit',
    'GET /admin/audit/export',
  ),
  ...noVenta(
    'Sistema › Anuncios: los avisos de texto que el superadmin publica para la red, y la franja que los muestra',
    'GET /announcements/active',
    'GET /admin/announcements',
    'POST /admin/announcements',
    'PATCH /admin/announcements/:id',
    'POST /admin/announcements/:id/archive',
  ),
  ...noVenta(
    'PQR: el formulario público, su consulta con radicado y correo, y la bandeja donde se responden',
    'POST /pqr',
    'POST /pqr/status',
    'GET /admin/pqr',
    'GET /admin/pqr/:id',
    'POST /admin/pqr/:id/start',
    'POST /admin/pqr/:id/answer',
  ),
  ...noVenta(
    'Agencias en números: puestos, ventas y pendientes de cada nodo, el impacto de suspender uno y la pestaña Resumen de cada nodo (sólo lectura)',
    'GET /admin/tenants/stats',
    'GET /admin/tenants/:id/impact',
    'GET /admin/tenants/:id/summary',
  ),
  ...noVenta(
    'Reservas de la red: el superadmin busca y abre reservas de cualquier nodo, y exporta la vista filtrada (sólo lectura, auditada)',
    'GET /admin/orders',
    'GET /admin/orders/export',
    'GET /admin/orders/:id',
  ),
  ...noVenta(
    'Reservas de la red: la post-venta del superadmin sobre lo ya vendido (FD-1 C): reenviar, consultar, reintentar y cancelar',
    'POST /admin/orders/:id/send-confirmation',
    'POST /admin/orders/:id/retrieve',
    'POST /admin/orders/:id/operations/:opId/retry',
    'GET /admin/orders/:id/cancellation-estimate',
    'POST /admin/orders/:id/cancel',
  ),
  ...noVenta(
    'quien financia a un nodo decide si puede reservar tarifas no reembolsables',
    'GET /tenants/:tenantId/booking-permissions',
    'PUT /tenants/:tenantId/booking-permissions',
  ),
];

/**
 * Lo que el modelo nombra como venta, fuera de la tabla: si alguien la reclasifica como "no venta"
 * para destrabar al superadmin, esto falla igual.
 */
const VENTAS_DEL_MODELO = [
  'POST /search/flights',
  'POST /search/flights/returns',
  'POST /search/flights/fares',
  'POST /search/flights/price-calendar',
  'POST /search/offer-price',
  'POST /search/seat-map',
  'POST /hotels/availability',
  'POST /hotels/availability/more',
  'POST /hotels/prebook',
  'POST /hotels/book',
  'POST /cars/search',
  'POST /cars/book',
  'POST /orders',
  'POST /orders/:id/pay',
  'POST /orders/:id/issue',
  'POST /orders/:id/services/add',
  'POST /quotations',
  'PATCH /quotations/:id/status',
  'POST /quotations/:id/send-email',
  'POST /packages',
  'POST /packages/:id/items',
];

function clasificacion(): Map<string, Clase> {
  const out = new Map<string, Clase>();
  for (const [ruta, clase] of ENTRADAS) {
    if (out.has(ruta)) throw new Error(`ruta clasificada dos veces: ${ruta}`);
    out.set(ruta, clase);
  }
  return out;
}

const CLASIFICACION = clasificacion();

/** Los controladores que Nest registra, recorriendo los módulos desde `AppModule`. */
function controladoresDe(raiz: unknown): Set<Controller> {
  const vistos = new Set<unknown>();
  const out = new Set<Controller>();

  const visitar = (modulo: unknown): void => {
    if (modulo === undefined || modulo === null) return;
    if (typeof modulo === 'object' && 'forwardRef' in modulo) {
      visitar((modulo as { forwardRef: () => unknown }).forwardRef());
      return;
    }
    // Un módulo dinámico (`X.forRoot()`) trae sus controladores e imports en el objeto.
    if (typeof modulo === 'object' && 'module' in modulo) {
      const dinamico = modulo as {
        module: unknown;
        imports?: unknown[];
        controllers?: Controller[];
      };
      for (const c of dinamico.controllers ?? []) out.add(c);
      for (const i of dinamico.imports ?? []) visitar(i);
      visitar(dinamico.module);
      return;
    }
    if (typeof modulo !== 'function' || vistos.has(modulo)) return;
    vistos.add(modulo);
    const controladores = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, modulo) ??
      []) as Controller[];
    for (const c of controladores) out.add(c);
    const imports = (Reflect.getMetadata(MODULE_METADATA.IMPORTS, modulo) ?? []) as unknown[];
    for (const i of imports) visitar(i);
  };

  visitar(raiz);
  return out;
}

const CONTROLADORES = [...controladoresDe(AppModule)];

interface Ruta {
  readonly clave: string;
  readonly controlador: Controller;
  readonly handler: (...args: unknown[]) => unknown;
  readonly venta: boolean;
  readonly publica: boolean;
  readonly roles: Role[] | undefined;
}

/** `@Controller('x')` y `@Get('y')` guardan un string; sin argumento, Nest guarda '/'. */
function segmentos(path: unknown): string[] {
  if (typeof path !== 'string') throw new Error(`path de ruta inesperado: ${typeof path}`);
  return path.split('/').filter((s) => s.length > 0);
}

const reflector = new Reflector();
const scanner = new MetadataScanner();

function rutasDe(controlador: Controller): Ruta[] {
  const base = segmentos(Reflect.getMetadata(PATH_METADATA, controlador));
  const out: Ruta[] = [];
  // Los mismos métodos que explora Nest al registrar rutas, heredados incluidos.
  const prototipo = controlador.prototype as Record<string, unknown>;
  for (const nombre of scanner.getAllMethodNames(prototipo)) {
    const valor = prototipo[nombre];
    if (typeof valor !== 'function') continue;
    const handler = valor as (...args: unknown[]) => unknown;
    const metodo: unknown = Reflect.getMetadata(METHOD_METADATA, handler);
    if (typeof metodo !== 'number') continue;

    const path = [...base, ...segmentos(Reflect.getMetadata(PATH_METADATA, handler))].join('/');
    const targets = [handler, controlador];
    out.push({
      clave: `${RequestMethod[metodo]} /${path}`,
      controlador,
      handler,
      venta:
        reflector.getAllAndOverride<boolean | undefined>(SALES_OPERATION_KEY, targets) === true,
      publica: reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_KEY, targets) === true,
      roles: reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, targets),
    });
  }
  return out;
}

const RUTAS = CONTROLADORES.flatMap(rutasDe);
const VENTAS = RUTAS.filter((r) => r.venta);

function contexto(ruta: Ruta): ExecutionContext {
  return {
    getHandler: () => ruta.handler,
    getClass: () => ruta.controlador,
  } as unknown as ExecutionContext;
}

const guard = new RolesGuard(reflector);

/**
 * El error con que el guard corta la ruta para ese rol, o `undefined` si la deja pasar.
 * `platformUser`: el usuario es superadmin en algún nodo, aunque en este tenant tenga `role`.
 */
function rechazo(ruta: Ruta, role: Role | undefined, platformUser = false): unknown {
  try {
    requestContextStorage.run({ userId: 'u-1', tenantId: 't-1', role, platformUser }, () =>
      guard.canActivate(contexto(ruta)),
    );
    return undefined;
  } catch (err) {
    return err;
  }
}

function raizDeFuentes(): string {
  for (const candidato of [
    resolvePath(process.cwd(), 'src'),
    resolvePath(process.cwd(), 'apps', 'api', 'src'),
  ]) {
    try {
      if (statSync(join(candidato, 'app.module.ts')).isFile()) return candidato;
    } catch {
      // Sigue con el próximo candidato.
    }
  }
  throw new Error(`no se encontró apps/api/src desde ${process.cwd()}`);
}

function archivosDeControladores(dir: string): string[] {
  const out: string[] = [];
  for (const nombre of readdirSync(dir)) {
    const full = join(dir, nombre);
    if (statSync(full).isDirectory()) {
      if (nombre !== '__fixtures__') out.push(...archivosDeControladores(full));
    } else if (nombre.endsWith('.controller.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('inventario de rutas', () => {
  it('recorre de verdad los módulos: encuentra los controladores que venden', () => {
    const nombres = CONTROLADORES.map((c) => c.name);
    for (const esperado of [
      'SearchController',
      'HotelsController',
      'CarsController',
      'OrdersController',
      'QuotationsController',
      'PackagesController',
      'PortfoliosController',
    ]) {
      expect(nombres).toContain(esperado);
    }
    for (const c of CONTROLADORES) {
      expect(Reflect.getMetadata(CONTROLLER_WATERMARK, c), c.name).toBe(true);
    }
  });

  it('todo controlador de un *.controller.ts está registrado: el recorrido no se salta ninguno', async () => {
    const registrados = new Set(CONTROLADORES.map((c) => c.name));
    const archivos = archivosDeControladores(raizDeFuentes());
    expect(archivos.length).toBeGreaterThan(0);

    const sueltos: string[] = [];
    for (const archivo of archivos) {
      const modulo = (await import(pathToFileURL(archivo).href)) as Record<string, unknown>;
      const exportados = Object.values(modulo).filter(
        (v): v is Controller =>
          typeof v === 'function' && Reflect.getMetadata(CONTROLLER_WATERMARK, v) === true,
      );
      expect(exportados.length, archivo).toBeGreaterThan(0);
      for (const c of exportados) if (!registrados.has(c.name)) sueltos.push(c.name);
    }
    expect(sueltos).toEqual([]);
  });

  it('ninguna ruta se repite', () => {
    const claves = RUTAS.map((r) => r.clave);
    expect(claves.filter((c, i) => claves.indexOf(c) !== i)).toEqual([]);
  });

  it('toda ruta de la API está clasificada, y la tabla no tiene rutas que ya no existen', () => {
    const existentes = new Set(RUTAS.map((r) => r.clave));
    const sinClasificar = [...existentes].filter((c) => !CLASIFICACION.has(c)).sort();
    const obsoletas = [...CLASIFICACION.keys()].filter((c) => !existentes.has(c)).sort();

    // Una ruta nueva: decidí si vende, marcala con @SalesOperation() si lo hace y sumala arriba.
    expect(sinClasificar).toEqual([]);
    expect(obsoletas).toEqual([]);
  });

  it('la marca @SalesOperation() de cada ruta coincide con su clasificación', () => {
    const distintas = RUTAS.filter((r) => CLASIFICACION.get(r.clave)?.venta !== r.venta)
      .map((r) => `${r.clave}: marcada ${r.venta ? 'venta' : 'no venta'}`)
      .sort();
    expect(distintas).toEqual([]);
  });

  it('lo que el modelo nombra como venta sigue clasificado y marcado como venta', () => {
    for (const clave of VENTAS_DEL_MODELO) {
      expect(CLASIFICACION.get(clave)?.venta, clave).toBe(true);
      expect(
        VENTAS.some((r) => r.clave === clave),
        clave,
      ).toBe(true);
    }
  });
});

describe('RolesGuard con la metadata REAL de cada venta', () => {
  it('hay ventas que probar', () => {
    expect(VENTAS.length).toBe([...CLASIFICACION.values()].filter((c) => c.venta).length);
  });

  it('ninguna venta es pública', () => {
    expect(VENTAS.filter((r) => r.publica).map((r) => r.clave)).toEqual([]);
  });

  it.each(VENTAS.map((r) => [r.clave, r] as const))(
    '%s: el superadmin y el platform_admin reciben 403 con el motivo',
    (_clave, ruta) => {
      for (const role of PLATFORM_ROLES) {
        const err = rechazo(ruta, role);
        expect(err, role).toBeInstanceOf(PlatformRoleCannotSellError);
        expect((err as PlatformRoleCannotSellError).getStatus()).toBe(403);
        expect((err as PlatformRoleCannotSellError).message).toBe(
          'El superadministrador no vende: usa un usuario de una sucursal',
        );
      }
    },
  );

  it.each(VENTAS.map((r) => [r.clave, r] as const))(
    '%s: el superadmin tampoco vende con otro rol en el tenant activo, ni sin membership en él',
    (_clave, ruta) => {
      for (const role of [...SELLING_ROLES, undefined]) {
        expect(rechazo(ruta, role, true), role ?? 'sin rol').toBeInstanceOf(
          PlatformRoleCannotSellError,
        );
      }
    },
  );

  it.each(VENTAS.map((r) => [r.clave, r] as const))(
    '%s: la operan los roles que venden y declara la ruta, nadie más',
    (_clave, ruta) => {
      const habilitados = SELLING_ROLES.filter(
        (role) => ruta.roles === undefined || ruta.roles.length === 0 || ruta.roles.includes(role),
      );
      // Una venta que no puede operar nadie es un error de configuración, no una restricción.
      expect(habilitados.length).toBeGreaterThan(0);
      for (const role of habilitados) expect(rechazo(ruta, role), role).toBeUndefined();

      for (const role of [
        'cliente_final',
        ...SELLING_ROLES.filter((r) => !habilitados.includes(r)),
      ] as Role[]) {
        const err = rechazo(ruta, role);
        expect(err, role).toBeInstanceOf(ForbiddenException);
        expect(err, role).not.toBeInstanceOf(PlatformRoleCannotSellError);
      }
    },
  );

  it('fuera de la venta, el superadmin sigue pasando donde pasaba (administración y post-venta)', () => {
    const cortadas = RUTAS.filter((r) => !r.venta && !r.publica && (r.roles?.length ?? 0) > 0)
      .filter((r) => PLATFORM_ROLES.some((role) => rechazo(r, role, true) !== undefined))
      .map((r) => r.clave);
    expect(cortadas).toEqual([]);
  });
});

describe('la respuesta HTTP del 403', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lleva el mensaje en español y el motivo máquina para la web', () => {
    const json = vi.fn();
    const status = vi.fn(() => ({ json }));
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
        getRequest: () => ({ method: 'POST', url: '/api/search/flights' }),
      }),
    } as unknown as ArgumentsHost;

    new AllExceptionsFilter().catch(new PlatformRoleCannotSellError(), host);

    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({
      statusCode: 403,
      error: 'Forbidden',
      message: 'El superadministrador no vende: usa un usuario de una sucursal',
      reason: 'PLATFORM_ROLE_CANNOT_SELL',
    });
  });
});

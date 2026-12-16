import { HttpException, Injectable, Logger } from '@nestjs/common';
import type { z } from '@sales-travel/validation';
import { sql, type Transaction } from 'kysely';
import { platformTenantId } from '../audit/admin-audit.service.js';
import { AuditService } from '../audit/audit.service.js';
import { DatabaseService } from '../database/database.service.js';
import type { DB, PlatformChangeRequestStatus } from '../database/database.types.js';
import { approvalContextStorage, currentApproval } from './approval-context.js';
import {
  CHANGE_REQUEST_TTL_DAYS,
  ChangeKindUnknownError,
  ChangeRequestExpiredError,
  ChangeRequestNotFoundError,
  ChangeRequestNotPendingError,
  ChangeRequestPendingError,
  FullSuperadminRequiredError,
  NotRequesterError,
  OwnChangeRequestError,
  SupervisedAdminChangeError,
} from './platform-admins.errors.js';

/** Qué es quien pide en la plataforma: superadmin pleno, supervisado o ninguno. */
export type PlatformStanding = 'full' | 'supervised' | null;

/** Los eventos de las solicitudes. Caen en la categoría «Superadmins» de Plataforma → Actividad. */
export const CHANGE_REQUEST_EVENTS = {
  created: 'platform.change_request.created',
  approved: 'platform.change_request.approved',
  rejected: 'platform.change_request.rejected',
  cancelled: 'platform.change_request.cancelled',
  failed: 'platform.change_request.failed',
} as const;

/**
 * Cómo se aplica un tipo de cambio cuando se aprueba: el esquema con que se vuelve a validar lo
 * guardado, una línea para la lista y la acción, con el actor de quien lo pidió.
 *
 * `summary` es el texto del sistema, sin el motivo de quien pide (lo agrega {@link
 * SupervisionService.gate}, separado). Recibe a quien pide para poder nombrar a la persona o al nodo
 * afectados ({@link SupervisionService.describeUser}, {@link SupervisionService.describeTenant}):
 * quien aprueba tiene que saber a quién toca sin buscar un UUID.
 */
export interface ChangeKindDefinition<I> {
  readonly schema: z.ZodType<I, z.ZodTypeDef, unknown>;
  readonly summary: (input: I, actor: string) => string | Promise<string>;
  readonly execute: (actor: string, input: I) => Promise<unknown>;
}

/**
 * Separa, en el resumen, el texto del sistema del motivo que escribió quien pide: el panel lo
 * muestra aparte y nunca lee nada de esa parte como si lo hubiera escrito el sistema.
 */
export const REQUESTER_REASON_SEPARATOR = ' · Motivo del solicitante: ';

/**
 * El motivo libre de quien pide, esté donde esté en lo pedido (`reason`, `dto.reason` o
 * `body.reason`, según la ruta). `null` si no escribió ninguno.
 */
export function requesterReasonOf(input: unknown): string | null {
  const root = asRecord(input);
  for (const candidate of [root, asRecord(root['dto']), asRecord(root['body'])]) {
    const reason = candidate['reason'];
    if (typeof reason === 'string' && reason.trim() !== '') return reason.trim();
  }
  return null;
}

export interface ChangeRequestView {
  id: string;
  kind: string;
  summary: string;
  input: Record<string, unknown>;
  status: PlatformChangeRequestStatus;
  requestedBy: { id: string; email: string | null };
  decidedBy: { id: string; email: string | null } | null;
  decidedAt: string | null;
  decisionNote: string | null;
  error: string | null;
  createdAt: string;
}

interface ChangeRequestRow {
  id: string;
  kind: string;
  summary: string;
  input: unknown;
  status: PlatformChangeRequestStatus;
  requested_by: string;
  requested_email: string | null;
  decided_by: string | null;
  decided_email: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  error: string | null;
  created_at: Date;
}

/** Cuántas solicitudes trae cada página del listado. */
export const CHANGE_REQUESTS_PAGE = 100;

const SUMMARY_MAX = 300;
const ERROR_MAX = 500;

function iso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function changeRequestView(row: ChangeRequestRow): ChangeRequestView {
  return {
    id: row.id,
    kind: row.kind,
    summary: row.summary,
    input: asRecord(row.input),
    status: row.status,
    requestedBy: { id: row.requested_by, email: row.requested_email },
    decidedBy: row.decided_by === null ? null : { id: row.decided_by, email: row.decided_email },
    decidedAt: iso(row.decided_at),
    decisionNote: row.decision_note,
    error: row.error,
    createdAt: iso(row.created_at) ?? '',
  };
}

/** El mensaje que queda en la solicitud si aplicarla falló: el de la API, nunca el stack. */
export function failureMessage(err: unknown): string {
  if (err instanceof HttpException) {
    const body = err.getResponse();
    const message =
      typeof body === 'string' ? body : ((body as { message?: unknown }).message ?? err.message);
    const text = Array.isArray(message)
      ? message.filter((m): m is string => typeof m === 'string').join('. ')
      : typeof message === 'string'
        ? message
        : err.message;
    return text.slice(0, ERROR_MAX);
  }
  return 'No se pudo aplicar el cambio. Revisa el estado actual y pídelo de nuevo si hace falta.';
}

/**
 * El superadmin supervisado (docs/platform/16, founder 2026-11-05: «pleno + supervisado»).
 *
 * Cada ruta sensible llama a {@link gate} con su tipo de cambio y lo que se pidió, después de
 * comprobar que quien pide es superadmin. Un pleno sigue de largo; un supervisado deja la solicitud
 * en platform_change_requests y recibe 409 CHANGE_REQUEST_PENDING. Cuando un pleno la aprueba, se
 * vuelve a validar lo guardado y se aplica con el actor de quien la pidió, dentro del
 * {@link approvalContextStorage}: cada evento que deja lleva quién la pidió y quién la aprobó.
 *
 * Es la puerta de la app; la RLS de platform_change_requests (0092) exige de nuevo que sólo un pleno
 * decida.
 */
@Injectable()
export class SupervisionService {
  private readonly logger = new Logger(SupervisionService.name);
  private readonly kinds = new Map<string, ChangeKindDefinition<unknown>>();

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  /** Lo llama cada controlador con sus rutas sensibles, al iniciar el módulo. */
  register<I>(kind: string, definition: ChangeKindDefinition<I>): void {
    if (this.kinds.has(kind)) throw new Error(`tipo de cambio repetido: ${kind}`);
    this.kinds.set(kind, definition as ChangeKindDefinition<unknown>);
  }

  registeredKinds(): string[] {
    return [...this.kinds.keys()].sort();
  }

  async standing(userId: string): Promise<PlatformStanding> {
    return this.db.withRequestContext({ userId }, async (trx) => standingWithin(trx, userId));
  }

  /**
   * La persona para un resumen: su correo y con qué opera (superadmin pleno o supervisado, o sus roles
   * de nodo activos). Se lee con quien pide en el contexto: un superadmin ve todas las memberships.
   * Si la cuenta no se ve, el id, como antes.
   */
  async describeUser(viewer: string, userId: string): Promise<string> {
    return this.db.withRequestContext({ userId: viewer }, async (trx) => {
      const user = await trx
        .selectFrom('users')
        .select(sql<string>`email::text`.as('email'))
        .where('id', '=', userId)
        .executeTakeFirst();
      if (user === undefined) return `la cuenta ${userId}`;
      const rows = await trx
        .selectFrom('memberships as m')
        .innerJoin('tenants as t', 't.id', 'm.tenant_id')
        .select(['m.role', 'm.platform_supervised', 't.name', 't.tenant_type'])
        .where('m.user_id', '=', userId)
        .where('m.status', '=', 'active')
        .orderBy('t.name')
        .execute();
      const roles = rows.map((r) =>
        r.tenant_type === 'platform' && r.role === 'superadmin'
          ? r.platform_supervised
            ? 'SUPERADMIN supervisado'
            : 'SUPERADMIN pleno'
          : `${r.role} en «${r.name}»`,
      );
      const shown = roles.slice(0, 3).join(', ');
      const more = roles.length > 3 ? ` y ${roles.length - 3} más` : '';
      return `${user.email} (${roles.length === 0 ? 'sin accesos activos' : `${shown}${more}`})`;
    });
  }

  /** El nodo para un resumen: «nombre» (tipo). Si no se ve, el id, como antes. */
  async describeTenant(viewer: string, tenantId: string): Promise<string> {
    const row = await this.db.withRequestContext({ userId: viewer }, (trx) =>
      trx
        .selectFrom('tenants')
        .select(['name', 'tenant_type'])
        .where('id', '=', tenantId)
        .executeTakeFirst(),
    );
    return row === undefined ? `el nodo ${tenantId}` : `«${row.name}» (${row.tenant_type})`;
  }

  /** 403 si es un supervisado y el cambio toca un rol de administración. */
  async assertMayManageAdmins(userId: string): Promise<void> {
    if ((await this.standing(userId)) === 'supervised') throw new SupervisedAdminChangeError();
  }

  /** 403 si no es un superadmin pleno. */
  async assertFull(userId: string, message?: string): Promise<void> {
    if ((await this.standing(userId)) !== 'full') throw new FullSuperadminRequiredError(message);
  }

  /**
   * La puerta de una ruta sensible. Sigue de largo con un pleno, con quien no es superadmin (la ruta
   * tiene su propia autorización) y con el cambio que se está aplicando al aprobar. Con un
   * supervisado, deja la solicitud y corta con {@link ChangeRequestPendingError}.
   */
  async gate(actor: string, kind: string, input: unknown): Promise<void> {
    const approval = currentApproval();
    if (approval !== undefined && approval.kind === kind && approval.requestedBy === actor) return;
    const standing = await this.standing(actor);
    if (standing !== 'supervised') return;

    const definition = this.kinds.get(kind);
    if (definition === undefined) throw new Error(`tipo de cambio sin registrar: ${kind}`);
    const parsed = definition.schema.parse(input);
    const reason = requesterReasonOf(parsed);
    const system = await definition.summary(parsed, actor);
    const summary = (
      reason === null ? system : `${system}${REQUESTER_REASON_SEPARATOR}${reason}`
    ).slice(0, SUMMARY_MAX);

    const id = await this.db.withRequestContext({ userId: actor }, async (trx) => {
      const row = await trx
        .insertInto('platform_change_requests')
        .values({
          kind,
          summary,
          input: JSON.stringify(parsed ?? {}),
          requested_by: actor,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.emitWithin(trx, {
        eventType: CHANGE_REQUEST_EVENTS.created,
        tenantId: await platformTenantId(trx),
        actorUserId: actor,
        aggregateType: 'change_request',
        aggregateId: row.id,
        payload: { kind, summary, input: parsed ?? {} },
      });
      return row.id;
    });
    throw new ChangeRequestPendingError(id);
  }

  /**
   * Una página, de la más nueva a la más vieja. `before`: la última de la página anterior; la página
   * sigue desde ella por (fecha, id), así dos solicitudes del mismo instante no se saltan ni se
   * repiten (SUP-25). Una página llena puede tener más detrás.
   */
  async list(
    viewer: string,
    status: PlatformChangeRequestStatus | undefined,
    before?: string,
  ): Promise<ChangeRequestView[]> {
    return this.db.withRequestContext({ userId: viewer }, async (trx) => {
      const rows = await selectRequests(trx)
        .$if(status !== undefined, (qb) => qb.where('r.status', '=', status!))
        .$if(before !== undefined, (qb) =>
          qb.where(
            sql<boolean>`(r.created_at, r.id) < (SELECT p.created_at, p.id FROM platform_change_requests p WHERE p.id = ${before!}::uuid)`,
          ),
        )
        .orderBy('r.created_at', 'desc')
        .orderBy('r.id', 'desc')
        .limit(CHANGE_REQUESTS_PAGE)
        .execute();
      return rows.map(changeRequestView);
    });
  }

  /**
   * Aprobar: la toma (pending → approved, con quién y cuándo) y la aplica. Si aplicarla falla, queda
   * `failed` con el motivo y el error sale tal cual: el pleno ve por qué.
   */
  async approve(approver: string, id: string, note: string | null): Promise<ChangeRequestView> {
    await this.assertFull(approver);
    const claimed = await this.db.withRequestContext({ userId: approver }, async (trx) => {
      const row = await this.lockPending(trx, id);
      if (row.requested_by === approver) throw new OwnChangeRequestError();
      if (!this.kinds.has(row.kind)) throw new ChangeKindUnknownError();
      // Lo guardado se aplica sobre el estado de HOY: pasada una semana, quien la pidió ya no sabe
      // sobre qué se aplicaría. Rechazarla sigue pudiéndose.
      if (row.expired) throw new ChangeRequestExpiredError();
      await trx
        .updateTable('platform_change_requests')
        .set({
          status: 'approved',
          decided_by: approver,
          decided_at: sql<Date>`now()`,
          decision_note: note,
        })
        .where('id', '=', id)
        .execute();
      await this.audit.emitWithin(trx, {
        eventType: CHANGE_REQUEST_EVENTS.approved,
        tenantId: await platformTenantId(trx),
        actorUserId: approver,
        aggregateType: 'change_request',
        aggregateId: id,
        payload: {
          kind: row.kind,
          summary: row.summary,
          requestedBy: row.requested_by,
          ...(note !== null ? { note } : {}),
        },
      });
      return row;
    });

    const definition = this.kinds.get(claimed.kind)!;
    try {
      const input = definition.schema.parse(claimed.input);
      await approvalContextStorage.run(
        {
          changeRequestId: id,
          kind: claimed.kind,
          requestedBy: claimed.requested_by,
          approvedBy: approver,
          note,
        },
        () => definition.execute(claimed.requested_by, input),
      );
    } catch (err) {
      const message = failureMessage(err);
      this.logger.warn(`solicitud ${id} (${claimed.kind}) aprobada pero no aplicada: ${message}`);
      await this.db.withRequestContext({ userId: approver }, async (trx) => {
        await trx
          .updateTable('platform_change_requests')
          .set({ status: 'failed', error: message })
          .where('id', '=', id)
          .execute();
        await this.audit.emitWithin(trx, {
          eventType: CHANGE_REQUEST_EVENTS.failed,
          tenantId: await platformTenantId(trx),
          actorUserId: approver,
          aggregateType: 'change_request',
          aggregateId: id,
          payload: { kind: claimed.kind, summary: claimed.summary, error: message },
        });
      });
      throw err;
    }
    return this.get(approver, id);
  }

  async reject(approver: string, id: string, note: string | null): Promise<ChangeRequestView> {
    await this.assertFull(approver);
    await this.db.withRequestContext({ userId: approver }, async (trx) => {
      const row = await this.lockPending(trx, id);
      if (row.requested_by === approver) throw new OwnChangeRequestError();
      await trx
        .updateTable('platform_change_requests')
        .set({
          status: 'rejected',
          decided_by: approver,
          decided_at: sql<Date>`now()`,
          decision_note: note,
        })
        .where('id', '=', id)
        .execute();
      await this.audit.emitWithin(trx, {
        eventType: CHANGE_REQUEST_EVENTS.rejected,
        tenantId: await platformTenantId(trx),
        actorUserId: approver,
        aggregateType: 'change_request',
        aggregateId: id,
        payload: {
          kind: row.kind,
          summary: row.summary,
          requestedBy: row.requested_by,
          ...(note !== null ? { note } : {}),
        },
      });
    });
    return this.get(approver, id);
  }

  /** Quien la pidió la retira mientras está pendiente. */
  async cancel(actor: string, id: string): Promise<ChangeRequestView> {
    await this.db.withRequestContext({ userId: actor }, async (trx) => {
      const row = await this.lockPending(trx, id);
      if (row.requested_by !== actor) throw new NotRequesterError();
      await trx
        .updateTable('platform_change_requests')
        .set({ status: 'cancelled', decided_at: sql<Date>`now()` })
        .where('id', '=', id)
        .execute();
      await this.audit.emitWithin(trx, {
        eventType: CHANGE_REQUEST_EVENTS.cancelled,
        tenantId: await platformTenantId(trx),
        actorUserId: actor,
        aggregateType: 'change_request',
        aggregateId: id,
        payload: { kind: row.kind, summary: row.summary },
      });
    });
    return this.get(actor, id);
  }

  private async get(viewer: string, id: string): Promise<ChangeRequestView> {
    return this.db.withRequestContext({ userId: viewer }, async (trx) => {
      const row = await selectRequests(trx).where('r.id', '=', id).executeTakeFirst();
      if (row === undefined) throw new ChangeRequestNotFoundError();
      return changeRequestView(row);
    });
  }

  private async lockPending(
    trx: Transaction<DB>,
    id: string,
  ): Promise<{
    kind: string;
    summary: string;
    input: unknown;
    requested_by: string;
    expired: boolean;
  }> {
    const row = await trx
      .selectFrom('platform_change_requests')
      .select([
        'kind',
        'summary',
        'input',
        'requested_by',
        'status',
        sql<boolean>`created_at < now() - make_interval(days => ${CHANGE_REQUEST_TTL_DAYS})`.as(
          'expired',
        ),
      ])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (row === undefined) throw new ChangeRequestNotFoundError();
    if (row.status !== 'pending') throw new ChangeRequestNotPendingError();
    return row;
  }
}

function selectRequests(trx: Transaction<DB>) {
  return trx
    .selectFrom('platform_change_requests as r')
    .leftJoin('users as ru', 'ru.id', 'r.requested_by')
    .leftJoin('users as du', 'du.id', 'r.decided_by')
    .select([
      'r.id',
      'r.kind',
      'r.summary',
      'r.input',
      'r.status',
      'r.requested_by',
      sql<string | null>`ru.email::text`.as('requested_email'),
      'r.decided_by',
      sql<string | null>`du.email::text`.as('decided_email'),
      'r.decided_at',
      'r.decision_note',
      'r.error',
      'r.created_at',
    ]);
}

/** Pleno, supervisado o nada, con el mismo criterio que is_platform_superadmin (0075). */
export async function standingWithin(
  trx: Transaction<DB>,
  userId: string,
): Promise<PlatformStanding> {
  const row = await trx
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .innerJoin('tenants as t', 't.id', 'm.tenant_id')
    .select('m.platform_supervised')
    .where('m.user_id', '=', userId)
    .where('m.role', '=', 'superadmin')
    .where('m.status', '=', 'active')
    .where('u.status', '=', 'active')
    .where('t.tenant_type', '=', 'platform')
    .orderBy('m.platform_supervised', 'asc')
    .executeTakeFirst();
  if (row === undefined) return null;
  return row.platform_supervised ? 'supervised' : 'full';
}

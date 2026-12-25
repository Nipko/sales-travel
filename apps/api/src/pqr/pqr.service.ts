import { Injectable, Logger } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { AuditService } from '../audit/audit.service.js';
import { DatabaseService } from '../database/database.service.js';
import type { DB } from '../database/database.types.js';
import { MailerService } from '../mail/mailer.service.js';
import { SuperadminRequiredError } from '../network/superadmin.errors.js';
import { addBusinessDays, colombianDate } from './business-days.js';
import {
  pqrAnswerMail,
  pqrFiledMail,
  pqrMailConfig,
  pqrNoticeMail,
  type PqrMailConfig,
} from './pqr-mail.js';
import { PqrAlreadyStartedError, PqrNotFoundError, PqrTooManyError } from './pqr.errors.js';
import {
  PQR_BUSINESS_DAYS,
  type AnswerPqrDto,
  type FilePqrDto,
  type ListPqrDto,
  type PqrKind,
  type PqrStatus,
  type PqrStatusDto,
} from './pqr.schemas.js';
import { newRadicado } from './radicado.js';

/** El rastro: el radicado y el tipo. Nunca quién la hizo, qué escribió ni qué se le respondió. */
export const PQR_AUDIT_EVENTS = {
  filed: 'platform.pqr.filed',
  started: 'platform.pqr.started',
  answered: 'platform.pqr.answered',
} as const;

export const PQR_LIST_LIMIT = 100;
/** Abiertas que vencen en estos días de calendario, contando hoy, ya piden atención. */
export const PQR_DUE_SOON_DAYS = 3;

export interface FiledPqrView {
  readonly radicado: string;
  readonly kind: PqrKind;
  readonly receivedAt: string;
  readonly dueOn: string;
  /** ¿Salió la constancia por correo? Si no, la pantalla pide guardar el radicado. */
  readonly emailed: boolean;
}

export interface PublicPqrView {
  readonly radicado: string;
  readonly kind: PqrKind;
  readonly status: PqrStatus;
  readonly receivedAt: string;
  readonly dueOn: string;
  readonly answers: readonly { readonly body: string; readonly at: string }[];
}

export interface AdminPqrItem {
  readonly id: string;
  readonly radicado: string;
  readonly kind: PqrKind;
  readonly status: PqrStatus;
  readonly personName: string;
  readonly agencyName: string | null;
  readonly receivedAt: string;
  readonly dueOn: string;
  readonly answeredAt: string | null;
}

export interface AdminPqrView extends AdminPqrItem {
  readonly personEmail: string;
  readonly personPhone: string | null;
  readonly bookingRef: string | null;
  readonly description: string;
  readonly events: readonly {
    readonly kind: string;
    readonly body: string | null;
    readonly actorName: string | null;
    readonly at: string;
  }[];
}

export interface PqrCounts {
  readonly open: number;
  readonly overdue: number;
  readonly dueSoon: number;
}

/** `due_on` como texto: `pg` convierte un DATE a la medianoche del servidor y corre el día. */
const DUE_ON = sql<string>`to_char(due_on, 'YYYY-MM-DD')`;
/** Hoy en Colombia, con la hora de la base. */
const TODAY = sql`(now() AT TIME ZONE 'America/Bogota')::date`;

const iso = (value: Date | string): string => new Date(value).toISOString();

@Injectable()
export class PqrService {
  private readonly logger = new Logger('PqrService');
  private readonly mailConfig: PqrMailConfig = pqrMailConfig(process.env);

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly mailer: MailerService,
  ) {}

  /** Radica una PQR. El correo va después: que falle no borra lo radicado. */
  async file(dto: FilePqrDto): Promise<FiledPqrView> {
    const { platformId, ...filed } = await this.db.withRequestContext({}, async (trx) => {
      const now = await sql<{ now: Date }>`SELECT now() AS now`.execute(trx);
      const today = colombianDate(new Date(now.rows[0]!.now));
      const dueOn = addBusinessDays(today, PQR_BUSINESS_DAYS[dto.kind]);
      const radicado = newRadicado(today);
      const res = await sql<{ id: string; received_at: Date }>`
        SELECT id, received_at FROM file_pqr(
          ${radicado}, ${dto.kind}, ${dto.name}, ${dto.email}, ${dto.phone}, ${dto.agencyName},
          ${dto.bookingRef}, ${dto.description}, ${dto.consentVersion}, ${dueOn}::date)
      `.execute(trx);
      const row = res.rows[0];
      if (row === undefined) throw new PqrTooManyError();
      const platform = await this.platformTenantId(trx);
      await this.audit.emitWithin(trx, {
        eventType: PQR_AUDIT_EVENTS.filed,
        tenantId: platform,
        aggregateType: 'pqr',
        aggregateId: row.id,
        payload: { radicado, kind: dto.kind, dueOn },
      });
      return {
        id: row.id,
        radicado,
        kind: dto.kind,
        receivedAt: new Date(row.received_at),
        dueOn,
        platformId: platform,
      };
    });

    if (this.mailConfig.contactEmail) {
      // Sin esperarlo: la persona no tiene por qué aguardar el aviso interno.
      void this.send(
        platformId,
        this.mailConfig.contactEmail,
        pqrNoticeMail(filed, this.mailConfig),
      );
    }
    const emailed = await this.send(platformId, dto.email, pqrFiledMail(filed, this.mailConfig));
    return {
      radicado: filed.radicado,
      kind: filed.kind,
      receivedAt: filed.receivedAt.toISOString(),
      dueOn: filed.dueOn,
      emailed,
    };
  }

  async status(dto: PqrStatusDto): Promise<PublicPqrView> {
    const res = await this.db.withRequestContext({}, (trx) =>
      sql<{
        radicado: string;
        kind: PqrKind;
        status: PqrStatus;
        received_at: Date;
        due_on: string;
        answers: { body: string; at: string }[];
      }>`
        SELECT radicado, kind, status, received_at, ${DUE_ON} AS due_on, answers
          FROM pqr_status(${dto.radicado}, ${dto.email})
      `.execute(trx),
    );
    const row = res.rows[0];
    if (row === undefined) throw new PqrNotFoundError();
    return {
      radicado: row.radicado,
      kind: row.kind,
      status: row.status,
      receivedAt: iso(row.received_at),
      dueOn: row.due_on,
      answers: row.answers.map((a) => ({ body: a.body, at: iso(a.at) })),
    };
  }

  /** Las abiertas, la que vence antes primero; o las respondidas, la última primero. */
  async list(
    actor: string,
    { view, radicado }: ListPqrDto,
  ): Promise<{ items: AdminPqrItem[]; total: number }> {
    return this.asSuperadmin(actor, async (trx) => {
      const matching = trx
        .selectFrom('pqr_requests')
        .where('status', view === 'answered' ? '=' : '<>', 'answered')
        // `^@` (empieza con): el texto no es un patrón, así que no hay comodines que escapar.
        .$if(radicado !== undefined, (q) => q.where(sql<boolean>`radicado ^@ ${radicado}`));
      const rows = await matching
        .select([
          'id',
          'radicado',
          'kind',
          'status',
          'person_name',
          'agency_name',
          'received_at',
          'answered_at',
          DUE_ON.as('due_on'),
        ])
        .$if(view === 'open', (q) => q.orderBy('due_on').orderBy('received_at'))
        .$if(view === 'answered', (q) => q.orderBy('answered_at', 'desc'))
        .limit(PQR_LIST_LIMIT)
        .execute();
      const { total } = await matching
        .select(sql<string>`count(*)`.as('total'))
        .executeTakeFirstOrThrow();
      return { items: rows.map(toItem), total: Number(total) };
    });
  }

  async detail(actor: string, id: string): Promise<AdminPqrView> {
    return this.asSuperadmin(actor, (trx) => this.readOne(trx, id));
  }

  async counts(actor: string): Promise<PqrCounts> {
    return this.asSuperadmin(actor, async (trx) => {
      const res = await sql<{ open: number; overdue: number; due_soon: number }>`
        SELECT count(*)::int AS open,
               count(*) FILTER (WHERE due_on < ${TODAY})::int AS overdue,
               count(*) FILTER (WHERE due_on >= ${TODAY}
                                  AND due_on < ${TODAY} + ${sql.lit(PQR_DUE_SOON_DAYS)})::int AS due_soon
          FROM pqr_requests WHERE status <> 'answered'
      `.execute(trx);
      const row = res.rows[0]!;
      return { open: row.open, overdue: row.overdue, dueSoon: row.due_soon };
    });
  }

  async start(actor: string, id: string): Promise<AdminPqrView> {
    return this.asSuperadmin(actor, async (trx) => {
      const current = await this.lock(trx, id);
      if (current.status !== 'received') throw new PqrAlreadyStartedError();
      await trx
        .updateTable('pqr_requests')
        .set({ status: 'in_progress' })
        .where('id', '=', id)
        .execute();
      await this.addEvent(trx, actor, id, 'in_progress');
      await this.emit(trx, actor, id, PQR_AUDIT_EVENTS.started, current);
      return this.readOne(trx, id);
    });
  }

  /**
   * Responde: la respuesta queda guardada y visible en la consulta pública, y recién entonces sale el
   * correo. Si no sale, queda dicho en la historia para que alguien lo vea.
   */
  async answer(
    actor: string,
    id: string,
    dto: AnswerPqrDto,
  ): Promise<{ pqr: AdminPqrView; emailed: boolean }> {
    const target = await this.asSuperadmin(actor, async (trx) => {
      const current = await this.lock(trx, id);
      await trx
        .updateTable('pqr_requests')
        .set({ status: 'answered', answered_at: sql<Date>`coalesce(answered_at, now())` })
        .where('id', '=', id)
        .execute();
      await this.addEvent(trx, actor, id, 'answer', dto.body);
      await this.emit(trx, actor, id, PQR_AUDIT_EVENTS.answered, current);
      return { ...current, platformId: await this.platformTenantId(trx) };
    });

    const emailed = await this.send(
      target.platformId,
      target.person_email,
      pqrAnswerMail(target.radicado, dto.body, this.mailConfig),
    );
    const pqr = await this.asSuperadmin(actor, async (trx) => {
      await this.addEvent(trx, actor, id, emailed ? 'email_sent' : 'email_failed');
      return this.readOne(trx, id);
    });
    return { pqr, emailed };
  }

  /** Nunca lanza: un correo caído no deshace una PQR. */
  private async send(
    tenantId: string | null,
    to: string,
    msg: { subject: string; html: string; text: string },
  ): Promise<boolean> {
    try {
      return await this.mailer.sendToTenant(tenantId, { to, ...msg });
    } catch (err) {
      this.logger.error(`pqr.mail.failed error=${(err as Error).name}`);
      return false;
    }
  }

  private async asSuperadmin<T>(
    actor: string,
    fn: (trx: Transaction<DB>) => Promise<T>,
  ): Promise<T> {
    return this.db.withRequestContext({ userId: actor }, async (trx) => {
      const check = await sql<{ ok: boolean }>`
        SELECT public.is_platform_superadmin() AS ok
      `.execute(trx);
      if (check.rows[0]?.ok !== true) throw new SuperadminRequiredError();
      return fn(trx);
    });
  }

  private async lock(trx: Transaction<DB>, id: string) {
    const row = await trx
      .selectFrom('pqr_requests')
      .select(['radicado', 'kind', 'status', 'person_email'])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (row === undefined) throw new PqrNotFoundError();
    return row;
  }

  private async addEvent(
    trx: Transaction<DB>,
    actor: string,
    pqrId: string,
    kind: 'in_progress' | 'answer' | 'email_sent' | 'email_failed',
    body: string | null = null,
  ): Promise<void> {
    await trx
      .insertInto('pqr_events')
      .values({ pqr_id: pqrId, kind, body, actor_user_id: actor })
      .execute();
  }

  private async emit(
    trx: Transaction<DB>,
    actor: string,
    id: string,
    eventType: string,
    pqr: { radicado: string; kind: PqrKind },
  ): Promise<void> {
    await this.audit.emitWithin(trx, {
      eventType,
      tenantId: await this.platformTenantId(trx),
      actorUserId: actor,
      aggregateType: 'pqr',
      aggregateId: id,
      payload: { radicado: pqr.radicado, kind: pqr.kind },
    });
  }

  private async readOne(trx: Transaction<DB>, id: string): Promise<AdminPqrView> {
    const row = await trx
      .selectFrom('pqr_requests')
      .select([
        'id',
        'radicado',
        'kind',
        'status',
        'person_name',
        'person_email',
        'person_phone',
        'agency_name',
        'booking_ref',
        'description',
        'received_at',
        'answered_at',
        DUE_ON.as('due_on'),
      ])
      .where('id', '=', id)
      .executeTakeFirst();
    if (row === undefined) throw new PqrNotFoundError();
    const events = await trx
      .selectFrom('pqr_events as e')
      .leftJoin('users as u', 'u.id', 'e.actor_user_id')
      .select(['e.kind', 'e.body', 'e.created_at', 'u.name', 'u.email'])
      .where('e.pqr_id', '=', id)
      .orderBy('e.created_at')
      .execute();
    return {
      ...toItem(row),
      personEmail: row.person_email,
      personPhone: row.person_phone,
      bookingRef: row.booking_ref,
      description: row.description,
      events: events.map((e) => ({
        kind: e.kind,
        body: e.body,
        actorName: e.name ?? e.email,
        at: iso(e.created_at),
      })),
    };
  }

  private async platformTenantId(trx: Transaction<DB>): Promise<string | null> {
    const row = await trx
      .selectFrom('tenants')
      .select('id')
      .where('tenant_type', '=', 'platform')
      .executeTakeFirst();
    return row?.id ?? null;
  }
}

function toItem(r: {
  id: string;
  radicado: string;
  kind: PqrKind;
  status: PqrStatus;
  person_name: string;
  agency_name: string | null;
  received_at: Date;
  due_on: string;
  answered_at: Date | null;
}): AdminPqrItem {
  return {
    id: r.id,
    radicado: r.radicado,
    kind: r.kind,
    status: r.status,
    personName: r.person_name,
    agencyName: r.agency_name,
    receivedAt: iso(r.received_at),
    dueOn: r.due_on,
    answeredAt: r.answered_at === null ? null : iso(r.answered_at),
  };
}

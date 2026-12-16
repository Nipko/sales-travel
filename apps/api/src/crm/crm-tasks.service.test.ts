import { ForbiddenException } from '@nestjs/common';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type QueryResult,
} from 'kysely';
import { describe, expect, it } from 'vitest';
import { RecordingAuditService } from '../audit/__fixtures__/recording-audit.service.js';
import { DatabaseService } from '../database/database.service.js';
import type { DB } from '../database/database.types.js';
import { requestContextStorage } from '../request-context/request-context.js';
import { CrmTasksService } from './crm-tasks.service.js';

/*
 * Tareas del CRM: asignar a otra persona es de un admin del nodo (la RLS de 0034 lo rechaza y salía
 * como 500), y traspasar una cartera deja rastro.
 */

const TENANT = '11111111-1111-4111-8111-111111111111';
const VENDEDOR = '22222222-2222-4222-8222-222222222222';
const OTRO = '33333333-3333-4333-8333-333333333333';

class DriverQueGraba extends DummyDriver {
  constructor(private readonly responder: (q: CompiledQuery) => unknown[]) {
    super();
  }

  override async acquireConnection(): Promise<DatabaseConnection> {
    const base = await super.acquireConnection();
    return {
      executeQuery: <R>(q: CompiledQuery): Promise<QueryResult<R>> =>
        Promise.resolve({ rows: this.responder(q) as R[] }),
      streamQuery: (q, chunkSize) => base.streamQuery(q, chunkSize),
    };
  }
}

function banco(opts: { admin: boolean }) {
  const consultas: CompiledQuery[] = [];
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () =>
        new DriverQueGraba((q) => {
          consultas.push(q);
          const s = q.sql;
          if (s.includes('is_admin_of_current_tenant()')) return [{ admin: opts.admin }];
          if (s.startsWith('select "id" from "memberships"')) return [{ id: 'm' }];
          if (s.startsWith('insert into "crm_tasks"')) return [{ id: 't-1', title: 'Llamar' }];
          if (s.includes('reassign_portfolio')) return [{ opportunities: 3, tasks: 2 }];
          return [];
        }),
      createIntrospector: (k) => new PostgresIntrospector(k),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const database = new DatabaseService();
  database.db = db;
  const audit = new RecordingAuditService();
  const service = new CrmTasksService(database, audit.asService());
  const inserts = () => consultas.filter((q) => q.sql.startsWith('insert into "crm_tasks"'));
  return { service, audit, inserts };
}

const comoVendedor = <T>(fn: () => Promise<T>): Promise<T> =>
  requestContextStorage.run({ userId: VENDEDOR, tenantId: TENANT }, fn);

const TAREA = { title: 'Llamar', dueAt: '2026-12-20T15:00:00Z' };

describe('CrmTasksService.create: a quién se asigna', () => {
  it('un vendedor que asigna a otra persona recibe 403 con motivo, sin intentar el INSERT', async () => {
    const b = banco({ admin: false });
    const err = await comoVendedor(() =>
      b.service.create(TENANT, { ...TAREA, assignedUserId: OTRO }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    const body = (err as ForbiddenException).getResponse() as { reason: string; message: string };
    expect(body.reason).toBe('CRM_ASSIGN_REQUIRES_ADMIN');
    expect(body.message).toContain('tareas');
    expect(b.inserts()).toHaveLength(0);
  });

  it('a sí mismo o sin destinatario, sin preguntar si es admin', async () => {
    for (const assignedUserId of [VENDEDOR, undefined]) {
      const b = banco({ admin: false });
      await comoVendedor(() => b.service.create(TENANT, { ...TAREA, assignedUserId }));
      expect(b.inserts()).toHaveLength(1);
    }
  });

  it('un admin del nodo asigna a otra persona', async () => {
    const b = banco({ admin: true });
    await comoVendedor(() => b.service.create(TENANT, { ...TAREA, assignedUserId: OTRO }));
    expect(b.inserts()).toHaveLength(1);
  });
});

describe('CrmTasksService.reassignPortfolio', () => {
  it('deja el rastro de quién traspasó qué cartera a quién', async () => {
    const b = banco({ admin: true });
    const moved = await comoVendedor(() => b.service.reassignPortfolio(TENANT, OTRO, VENDEDOR));
    expect(moved).toEqual({ opportunities: 3, tasks: 2 });
    expect(b.audit.first('crm.portfolio_reassigned')).toMatchObject({
      tenantId: TENANT,
      actorUserId: VENDEDOR,
      aggregateType: 'user',
      aggregateId: OTRO,
      payload: { fromUserId: OTRO, toUserId: VENDEDOR, opportunities: 3, tasks: 2 },
    });
  });
});

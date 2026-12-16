import { randomBytes } from 'node:crypto';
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
import { beforeAll, describe, expect, it } from 'vitest';
import { RecordingAuditService } from '../audit/__fixtures__/recording-audit.service.js';
import { DatabaseService } from '../database/database.service.js';
import type { DB } from '../database/database.types.js';
import { requestContextStorage } from '../request-context/request-context.js';
import {
  CUSTOMERS_LIST_MAX_LIMIT,
  CustomerDocumentConflictError,
  CustomerInUseError,
  CustomersService,
  type CreateCustomerDto,
} from './customers.service.js';

/*
 * Clientes sobre un Kysely que compila de verdad y responde según la consulta: el índice único del
 * documento (23505), el borrado con lo que arrastra en cascada, la auditoría y el tope del listado.
 */

const TENANT = '11111111-1111-4111-8111-111111111111';
const CLIENTE = '22222222-2222-4222-8222-222222222222';
const ACTOR = '33333333-3333-4333-8333-333333333333';
const DOCUMENTO = 'AB1234567';

beforeAll(() => {
  process.env['PROVIDER_CREDENTIALS_KEY'] ??= randomBytes(32).toString('base64');
});

class DriverQueGraba extends DummyDriver {
  constructor(private readonly responder: (q: CompiledQuery) => unknown[]) {
    super();
  }

  override async acquireConnection(): Promise<DatabaseConnection> {
    const base = await super.acquireConnection();
    return {
      executeQuery: <R>(q: CompiledQuery): Promise<QueryResult<R>> => {
        try {
          const rows = this.responder(q) as R[];
          const isDelete = /^delete/i.test(q.sql);
          return Promise.resolve(
            isDelete ? { rows, numAffectedRows: BigInt(rows.length) } : { rows },
          );
        } catch (err) {
          return Promise.reject(err instanceof Error ? err : new Error(String(err)));
        }
      },
      streamQuery: (q, chunkSize) => base.streamQuery(q, chunkSize),
    };
  }
}

function duplicado(): Error {
  return Object.assign(new Error('duplicate key value violates unique constraint'), {
    code: '23505',
    constraint: 'idx_customers_unique_document',
  });
}

function fila(extra: Record<string, unknown> = {}) {
  return {
    id: CLIENTE,
    tenant_id: TENANT,
    first_name: 'Ana',
    last_name: 'Ríos',
    document_type: 'PASSPORT',
    document_number: null,
    document_number_enc: null,
    document_number_hash: 'h',
    created_at: new Date(),
    updated_at: new Date(),
    ...extra,
  };
}

function banco(responder: (sql: string, q: CompiledQuery) => unknown[] | undefined) {
  const consultas: CompiledQuery[] = [];
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () =>
        new DriverQueGraba((q) => {
          consultas.push(q);
          if (q.sql.includes('set_config') || /^(begin|commit|rollback)/i.test(q.sql)) return [];
          return responder(q.sql, q) ?? [];
        }),
      createIntrospector: (k) => new PostgresIntrospector(k),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const database = new DatabaseService();
  database.db = db;
  const audit = new RecordingAuditService();
  const service = new CustomersService(database, audit.asService());
  const negocio = () =>
    consultas.filter(
      (q) => !q.sql.includes('set_config') && !/^(begin|commit|rollback)/i.test(q.sql),
    );
  return { service, audit, consultas, negocio };
}

const ALTA: CreateCustomerDto = {
  firstName: 'Ana',
  lastName: 'Ríos',
  documentType: 'PASSPORT',
  documentNumber: DOCUMENTO,
  documentIssuingCountry: 'CO',
};

function comoActor<T>(fn: () => Promise<T>): Promise<T> {
  return requestContextStorage.run({ userId: ACTOR, tenantId: TENANT }, fn);
}

describe('CustomersService: documento repetido (idx_customers_unique_document)', () => {
  it('el alta con un documento que ya está es un 409 con motivo, no un 500', async () => {
    const b = banco((sql) => {
      if (sql.startsWith('insert into "customers"')) throw duplicado();
      return undefined;
    });
    const err = await b.service.create(TENANT, ALTA).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CustomerDocumentConflictError);
    expect((err as CustomerDocumentConflictError).getStatus()).toBe(409);
    expect((err as CustomerDocumentConflictError).getResponse()).toMatchObject({
      reason: 'CUSTOMER_DOCUMENT_TAKEN',
    });
  });

  it('cambiar el documento al de otro cliente también es 409', async () => {
    const b = banco((sql) => {
      if (sql.startsWith('update "customers"')) throw duplicado();
      return undefined;
    });
    await expect(
      b.service.update(TENANT, CLIENTE, { documentNumber: 'OTRO' }),
    ).rejects.toBeInstanceOf(CustomerDocumentConflictError);
  });

  it('otro error de la base no se disfraza de conflicto', async () => {
    const b = banco((sql) => {
      if (sql.startsWith('insert into "customers"')) throw new Error('conexión perdida');
      return undefined;
    });
    await expect(b.service.create(TENANT, ALTA)).rejects.toThrow('conexión perdida');
  });

  it('upsert: si otra reserva lo creó entre la búsqueda y el alta, sigue por la actualización', async () => {
    let busquedas = 0;
    const b = banco((sql) => {
      if (sql.startsWith('select "id" from "customers"')) {
        busquedas += 1;
        return busquedas === 1 ? [] : [{ id: CLIENTE }];
      }
      if (sql.startsWith('insert into "customers"')) throw duplicado();
      if (sql.startsWith('update "customers"')) return [fila()];
      return undefined;
    });
    const { customer, created } = await b.service.upsertByDocument(TENANT, ALTA);
    expect(created).toBe(false);
    expect(customer.id).toBe(CLIENTE);
    expect(busquedas).toBe(2);
  });
});

describe('CustomersService.update: auditoría', () => {
  it('deja quién cambió qué campos, sin los valores ni el documento', async () => {
    const b = banco((sql) => (sql.startsWith('update "customers"') ? [fila()] : undefined));
    await comoActor(() =>
      b.service.update(TENANT, CLIENTE, { email: 'ana@correo.test', documentNumber: DOCUMENTO }),
    );
    const ev = b.audit.first('customer.updated');
    expect(ev).toMatchObject({
      tenantId: TENANT,
      actorUserId: ACTOR,
      aggregateType: 'customer',
      aggregateId: CLIENTE,
      payload: { documentChanged: true },
    });
    expect((ev?.payload as { fields: string[] }).fields).toEqual(
      expect.arrayContaining(['email', 'document_number']),
    );
    expect(b.audit.dump()).not.toContain(DOCUMENTO);
    expect(b.audit.dump()).not.toContain('ana@correo.test');
  });

  it('un id que no existe no deja rastro', async () => {
    const b = banco(() => undefined);
    expect(await b.service.update(TENANT, CLIENTE, { email: 'x@y.test' })).toBeUndefined();
    expect(b.audit.events).toEqual([]);
  });
});

describe('CustomersService.remove', () => {
  const conteos = (extra: Record<string, string> = {}) => ({
    opportunities: '2',
    open_opportunities: '0',
    open_orders: '0',
    interactions: '5',
    tasks: '1',
    passengers: '3',
    documents: '4',
    ...extra,
  });

  it('borra y audita lo que se llevó en cascada, con el usuario en el contexto', async () => {
    const b = banco((sql) => {
      if (sql.includes('for update')) return [{ id: CLIENTE }];
      if (sql.includes('AS open_opportunities')) return [conteos()];
      if (sql.startsWith('delete from "customers"')) return [{}];
      return undefined;
    });
    expect(await comoActor(() => b.service.remove(TENANT, CLIENTE))).toBe(true);
    expect(b.audit.first('customer.deleted')).toMatchObject({
      tenantId: TENANT,
      actorUserId: ACTOR,
      aggregateId: CLIENTE,
      payload: {
        cascade: { opportunities: 2, interactions: 5, tasks: 1, passengers: 3, documents: 4 },
      },
    });
    const contexto = b.consultas
      .filter((q) => q.sql.includes('set_config'))
      .map((q) => /set_config\('([^']+)'/.exec(q.sql)?.[1]);
    expect(contexto).toContain('app.current_user_id');
  });

  it('con oportunidades abiertas o reservas en curso no borra: 409 con la explicación', async () => {
    const b = banco((sql) => {
      if (sql.includes('for update')) return [{ id: CLIENTE }];
      if (sql.includes('AS open_opportunities'))
        return [conteos({ open_opportunities: '2', open_orders: '1' })];
      return undefined;
    });
    const err = await comoActor(() => b.service.remove(TENANT, CLIENTE)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CustomerInUseError);
    const body = (err as CustomerInUseError).getResponse() as { message: string; reason: string };
    expect(body.reason).toBe('CUSTOMER_IN_USE');
    expect(body.message).toContain('2 oportunidades abiertas');
    expect(body.message).toContain('1 reserva en curso');
    expect(b.negocio().some((q) => q.sql.startsWith('delete'))).toBe(false);
    expect(b.audit.events).toEqual([]);
  });

  it('un cliente que no existe (o de otra agencia) devuelve false sin auditar', async () => {
    const b = banco(() => undefined);
    expect(await b.service.remove(TENANT, CLIENTE)).toBe(false);
    expect(b.audit.events).toEqual([]);
  });
});

describe('CustomersService.findAll: tope', () => {
  const limite = (b: ReturnType<typeof banco>) =>
    b
      .negocio()
      .find((q) => q.sql.startsWith('select * from "customers"'))
      ?.parameters.at(-1);

  it('100 por defecto y nunca más de 1000', async () => {
    const porDefecto = banco(() => undefined);
    await porDefecto.service.findAll(TENANT);
    expect(limite(porDefecto)).toBe(100);

    const grande = banco(() => undefined);
    await grande.service.findAll(TENANT, 50_000);
    expect(limite(grande)).toBe(CUSTOMERS_LIST_MAX_LIMIT);

    const chico = banco(() => undefined);
    await chico.service.findAll(TENANT, 0);
    expect(limite(chico)).toBe(1);
  });
});

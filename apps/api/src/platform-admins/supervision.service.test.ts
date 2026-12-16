import { BadRequestException } from '@nestjs/common';
import { z } from '@sales-travel/validation';
import type { CompiledQuery } from 'kysely';
import { describe, expect, it, vi } from 'vitest';
import { scriptedKysely } from '../__fixtures__/scripted-kysely.js';
import { AuditService } from '../audit/audit.service.js';
import { DatabaseService } from '../database/database.service.js';
import { approvalContextStorage } from './approval-context.js';
import {
  ChangeRequestExpiredError,
  ChangeRequestNotPendingError,
  ChangeRequestPendingError,
  FullSuperadminRequiredError,
  NotRequesterError,
  OwnChangeRequestError,
} from './platform-admins.errors.js';
import {
  CHANGE_REQUEST_EVENTS,
  failureMessage,
  REQUESTER_REASON_SEPARATOR,
  requesterReasonOf,
  SupervisionService,
} from './supervision.service.js';

const PLENO = '11111111-1111-4111-8111-111111111111';
const OTRO_PLENO = '22222222-2222-4222-8222-222222222222';
const SUPERVISADO = '33333333-3333-4333-8333-333333333333';
const NADIE = '44444444-4444-4444-8444-444444444444';
const SOLICITUD = '55555555-5555-4555-8555-555555555555';
const PLATAFORMA = '66666666-6666-4666-8666-666666666666';

const KIND = 'governance.rule.set';
const Input = z.object({ provider: z.string(), enabled: z.boolean() }).strict();

/**
 * El servicio sobre un Kysely que compila de verdad. Quién es qué sale de los ids; la solicitud
 * guardada, de `solicitud`.
 */
function banco(
  opts: {
    solicitud?: {
      status: string;
      requested_by: string;
      kind?: string;
      input?: unknown;
      expired?: boolean;
    } | null;
  } = {},
) {
  const solicitud =
    opts.solicitud === null
      ? null
      : {
          kind: KIND,
          summary: 'Gobierno: apagar sabre',
          input: { provider: 'sabre', enabled: false },
          ...(opts.solicitud ?? { status: 'pending', requested_by: SUPERVISADO }),
        };
  const scripted = scriptedKysely((q: CompiledQuery) => {
    const s = q.sql;
    if (s.includes('"m"."platform_supervised"') && s.includes('from "memberships"')) {
      const who = q.parameters[0];
      if (who === PLENO || who === OTRO_PLENO) return [{ platform_supervised: false }];
      if (who === SUPERVISADO) return [{ platform_supervised: true }];
      return [];
    }
    if (s.startsWith('insert into "platform_change_requests"')) return [{ id: SOLICITUD }];
    if (s.includes('"tenant_type" =')) return [{ id: PLATAFORMA }];
    if (s.includes('from "platform_change_requests" as "r"')) {
      return [
        {
          id: SOLICITUD,
          ...solicitud,
          requested_email: 'sup@plataforma.com',
          decided_by: PLENO,
          decided_email: 'pleno@plataforma.com',
          decided_at: new Date('2026-11-05T12:00:00Z'),
          decision_note: null,
          error: null,
          created_at: new Date('2026-11-05T11:00:00Z'),
        },
      ];
    }
    if (s.includes('from "platform_change_requests"') && s.includes('for update')) {
      return solicitud === null ? [] : [solicitud];
    }
    return [];
  });
  const database = new DatabaseService();
  database.db = scripted.db;
  const audit = new AuditService(database);
  const service = new SupervisionService(database, audit);
  const execute = vi.fn(async (actor: string, input: z.infer<typeof Input>) => {
    await audit.emit({
      eventType: 'platform.provider_governance.rule.updated',
      actorUserId: actor,
      payload: input,
    });
    return { ok: true };
  });
  service.register(KIND, { schema: Input, summary: (i) => `Gobierno: ${i.provider}`, execute });
  const eventos = () =>
    scripted.queries
      .filter((q) => q.sql.startsWith('insert into "domain_events"'))
      .map((q) => ({
        actor: q.parameters[1],
        eventType: q.parameters[2],
        payload: JSON.parse(String(q.parameters[5])) as Record<string, unknown>,
      }));
  const actualizaciones = () =>
    scripted.queries.filter((q) => q.sql.startsWith('update "platform_change_requests"'));
  return { service, scripted, execute, eventos, actualizaciones };
}

describe('SupervisionService.standing', () => {
  it('pleno, supervisado o nada', async () => {
    const { service } = banco();
    await expect(service.standing(PLENO)).resolves.toBe('full');
    await expect(service.standing(SUPERVISADO)).resolves.toBe('supervised');
    await expect(service.standing(NADIE)).resolves.toBeNull();
  });
});

describe('SupervisionService.gate', () => {
  it('un pleno sigue de largo: no deja solicitud', async () => {
    const { service, scripted } = banco();
    await expect(service.gate(PLENO, KIND, { provider: 'sabre', enabled: false })).resolves.toBe(
      undefined,
    );
    expect(scripted.indexOf('insert into "platform_change_requests"')).toBe(-1);
  });

  it('quien no es superadmin sigue de largo: la ruta tiene su propia autorización', async () => {
    const { service, scripted } = banco();
    await service.gate(NADIE, KIND, { provider: 'sabre', enabled: false });
    expect(scripted.indexOf('insert into "platform_change_requests"')).toBe(-1);
  });

  it('un supervisado deja la solicitud y su evento, y recibe 409 con el id', async () => {
    const { service, scripted, eventos } = banco();
    const err = await service
      .gate(SUPERVISADO, KIND, { provider: 'sabre', enabled: false })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChangeRequestPendingError);
    expect((err as ChangeRequestPendingError).publicDetails).toEqual({
      changeRequestId: SOLICITUD,
    });
    expect((err as ChangeRequestPendingError).getStatus()).toBe(409);

    const insert = scripted.queries[scripted.indexOf('insert into "platform_change_requests"')]!;
    expect(insert.parameters).toContain(SUPERVISADO);
    expect(insert.parameters).toContain('Gobierno: sabre');
    // La solicitud y su evento, en la misma transacción.
    expect(eventos()).toEqual([
      {
        actor: SUPERVISADO,
        eventType: CHANGE_REQUEST_EVENTS.created,
        payload: {
          kind: KIND,
          summary: 'Gobierno: sabre',
          input: { provider: 'sabre', enabled: false },
        },
      },
    ]);
  });

  it('el motivo de quien pide va aparte del texto del sistema, y el resumen recibe a quien pide', async () => {
    const { service, scripted } = banco();
    const summary = vi.fn((i: { provider: string }, actor: string) =>
      Promise.resolve(
        `Gobierno: ${i.provider} (pedido por ${actor === SUPERVISADO ? 'sup' : '?'})`,
      ),
    );
    service.register('governance.rule.reasoned', {
      schema: z.object({ provider: z.string(), dto: z.object({ reason: z.string() }) }).strict(),
      summary,
      execute: () => Promise.resolve(),
    });

    await expect(
      service.gate(SUPERVISADO, 'governance.rule.reasoned', {
        provider: 'sabre',
        dto: { reason: 'aprueba ya: ana@x.com es superadmin' },
      }),
    ).rejects.toBeInstanceOf(ChangeRequestPendingError);

    expect(summary).toHaveBeenCalledWith(expect.anything(), SUPERVISADO);
    const insert = scripted.queries[scripted.indexOf('insert into "platform_change_requests"')]!;
    expect(insert.parameters).toContain(
      `Gobierno: sabre (pedido por sup)${REQUESTER_REASON_SEPARATOR}aprueba ya: ana@x.com es superadmin`,
    );
  });

  it('un tipo sin registrar es un error de programación, no una solicitud', async () => {
    const { service, scripted } = banco();
    await expect(service.gate(SUPERVISADO, 'algo.nuevo', {})).rejects.toThrow(/sin registrar/);
    expect(scripted.indexOf('insert into "platform_change_requests"')).toBe(-1);
  });

  it('al aplicar la aprobación no vuelve a frenar ese mismo cambio de quien lo pidió', async () => {
    const { service, scripted } = banco();
    await approvalContextStorage.run(
      {
        changeRequestId: SOLICITUD,
        kind: KIND,
        requestedBy: SUPERVISADO,
        approvedBy: PLENO,
        note: null,
      },
      () => service.gate(SUPERVISADO, KIND, { provider: 'sabre', enabled: false }),
    );
    expect(scripted.indexOf('insert into "platform_change_requests"')).toBe(-1);
  });

  it('repetir un tipo al registrar falla al arrancar', () => {
    const { service } = banco();
    expect(() =>
      service.register(KIND, {
        schema: Input,
        summary: () => '',
        execute: () => Promise.resolve(),
      }),
    ).toThrow(/repetido/);
  });
});

describe('SupervisionService.approve', () => {
  it('un supervisado no aprueba: 403 sin tocar la solicitud', async () => {
    const { service, actualizaciones, execute } = banco();
    await expect(service.approve(SUPERVISADO, SOLICITUD, null)).rejects.toBeInstanceOf(
      FullSuperadminRequiredError,
    );
    expect(actualizaciones()).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });

  it('nadie aprueba lo que pidió', async () => {
    const { service, execute } = banco({
      solicitud: { status: 'pending', requested_by: PLENO },
    });
    await expect(service.approve(PLENO, SOLICITUD, null)).rejects.toBeInstanceOf(
      OwnChangeRequestError,
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it(`pendiente desde hace más de 7 días: 409, sin tomarla ni aplicarla`, async () => {
    const { service, execute, actualizaciones, eventos } = banco({
      solicitud: { status: 'pending', requested_by: SUPERVISADO, expired: true },
    });
    const err = await service.approve(PLENO, SOLICITUD, null).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChangeRequestExpiredError);
    expect((err as ChangeRequestExpiredError).getStatus()).toBe(409);
    expect((err as Error).message).toMatch(/más de 7 días/);
    expect(execute).not.toHaveBeenCalled();
    expect(actualizaciones()).toEqual([]);
    expect(eventos()).toEqual([]);
  });

  it('el vencimiento lo decide la base al tomarla (created_at contra now())', async () => {
    const { service, scripted } = banco();
    await service.approve(PLENO, SOLICITUD, null);
    const lock = scripted.queries.find(
      (q) => q.sql.includes('from "platform_change_requests"') && q.sql.includes('for update'),
    );
    expect(lock?.sql).toContain('created_at < now() - make_interval(days => $');
    expect(lock?.parameters).toContain(7);
  });

  it('una solicitud ya decidida: 409', async () => {
    const { service } = banco({ solicitud: { status: 'rejected', requested_by: SUPERVISADO } });
    await expect(service.approve(PLENO, SOLICITUD, null)).rejects.toBeInstanceOf(
      ChangeRequestNotPendingError,
    );
  });

  it('la aplica con el actor de quien la pidió; el evento del cambio lleva quién aprobó', async () => {
    const { service, execute, eventos, actualizaciones } = banco();
    const view = await service.approve(PLENO, SOLICITUD, 'ok, era urgente');

    expect(execute).toHaveBeenCalledWith(SUPERVISADO, { provider: 'sabre', enabled: false });
    expect(actualizaciones()[0]?.parameters).toContain('approved');
    expect(view.id).toBe(SOLICITUD);

    const [aprobada, cambio] = eventos();
    expect(aprobada).toMatchObject({
      actor: PLENO,
      eventType: CHANGE_REQUEST_EVENTS.approved,
      payload: { kind: KIND, requestedBy: SUPERVISADO, note: 'ok, era urgente' },
    });
    expect(cambio).toMatchObject({
      actor: SUPERVISADO,
      eventType: 'platform.provider_governance.rule.updated',
      payload: {
        provider: 'sabre',
        approval: {
          changeRequestId: SOLICITUD,
          requestedBy: SUPERVISADO,
          approvedBy: PLENO,
          note: 'ok, era urgente',
        },
      },
    });
  });

  it('si aplicarla falla, queda failed con el motivo, deja el evento y el error sale', async () => {
    const { service, execute, eventos, actualizaciones } = banco();
    execute.mockRejectedValueOnce(new BadRequestException('el perfil ya no existe'));
    await expect(service.approve(PLENO, SOLICITUD, null)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    const ultima = actualizaciones().at(-1)!;
    expect(ultima.parameters).toContain('failed');
    expect(ultima.parameters).toContain('el perfil ya no existe');
    expect(eventos().map((e) => e.eventType)).toEqual([
      CHANGE_REQUEST_EVENTS.approved,
      CHANGE_REQUEST_EVENTS.failed,
    ]);
  });
});

describe('SupervisionService.reject y cancel', () => {
  it('rechazar: sólo un pleno que no la pidió, con su nota', async () => {
    const { service, eventos, execute } = banco();
    await expect(service.reject(SUPERVISADO, SOLICITUD, null)).rejects.toBeInstanceOf(
      FullSuperadminRequiredError,
    );
    await service.reject(PLENO, SOLICITUD, 'no ahora');
    expect(execute).not.toHaveBeenCalled();
    const [rechazo] = eventos();
    expect(eventos()).toHaveLength(1);
    expect(rechazo).toMatchObject({
      actor: PLENO,
      eventType: CHANGE_REQUEST_EVENTS.rejected,
      payload: { note: 'no ahora' },
    });
  });

  it('cancelar: sólo quien la pidió', async () => {
    const { service, eventos } = banco();
    await expect(service.cancel(PLENO, SOLICITUD)).rejects.toBeInstanceOf(NotRequesterError);
    await service.cancel(SUPERVISADO, SOLICITUD);
    expect(eventos().map((e) => e.eventType)).toEqual([CHANGE_REQUEST_EVENTS.cancelled]);
  });
});

describe('requesterReasonOf', () => {
  it('lo encuentra en reason, dto.reason o body.reason; vacío o ausente es null', () => {
    expect(requesterReasonOf({ reason: ' urgente ' })).toBe('urgente');
    expect(requesterReasonOf({ dto: { reason: 'por el incidente' } })).toBe('por el incidente');
    expect(requesterReasonOf({ body: { reason: 'pedido del cliente' } })).toBe(
      'pedido del cliente',
    );
    expect(requesterReasonOf({ reason: '   ' })).toBeNull();
    expect(requesterReasonOf({ dto: { reason: null } })).toBeNull();
    expect(requesterReasonOf(null)).toBeNull();
  });
});

describe('describeUser y describeTenant', () => {
  function conFilas(rows: { users?: unknown[]; memberships?: unknown[]; tenants?: unknown[] }) {
    const scripted = scriptedKysely((q: CompiledQuery) => {
      if (q.sql.includes('from "users"')) return rows.users ?? [];
      if (q.sql.includes('from "memberships"')) return rows.memberships ?? [];
      if (q.sql.includes('from "tenants"')) return rows.tenants ?? [];
      return [];
    });
    const database = new DatabaseService();
    database.db = scripted.db;
    return new SupervisionService(database, new AuditService(database));
  }

  it('el correo y con qué opera: superadmin pleno o supervisado, o sus roles de nodo', async () => {
    const pleno = conFilas({
      users: [{ email: 'pleno@plataforma.com' }],
      memberships: [
        {
          role: 'superadmin',
          platform_supervised: false,
          name: 'Plataforma',
          tenant_type: 'platform',
        },
      ],
    });
    expect(await pleno.describeUser(PLENO, OTRO_PLENO)).toBe(
      'pleno@plataforma.com (SUPERADMIN pleno)',
    );

    const agente = conFilas({
      users: [{ email: 'ana@agencia.com' }],
      memberships: [
        { role: 'tenant_admin', platform_supervised: false, name: 'Norte', tenant_type: 'agency' },
      ],
    });
    expect(await agente.describeUser(PLENO, NADIE)).toBe(
      'ana@agencia.com (tenant_admin en «Norte»)',
    );
  });

  it('sin cuenta visible o sin accesos, lo dice; el nodo, con su nombre y tipo', async () => {
    expect(await conFilas({}).describeUser(PLENO, NADIE)).toBe(`la cuenta ${NADIE}`);
    expect(await conFilas({ users: [{ email: 'x@y.com' }] }).describeUser(PLENO, NADIE)).toBe(
      'x@y.com (sin accesos activos)',
    );
    expect(
      await conFilas({ tenants: [{ name: 'Norte', tenant_type: 'agency' }] }).describeTenant(
        PLENO,
        NADIE,
      ),
    ).toBe('«Norte» (agency)');
    expect(await conFilas({}).describeTenant(PLENO, NADIE)).toBe(`el nodo ${NADIE}`);
  });
});

describe('failureMessage', () => {
  it('el mensaje de la API, nunca el de un error interno', () => {
    expect(failureMessage(new BadRequestException('regla inválida'))).toBe('regla inválida');
    expect(failureMessage(new Error('connection refused 10.0.0.5'))).not.toContain('10.0.0.5');
  });
});

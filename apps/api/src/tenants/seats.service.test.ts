import type { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service.js';
import type { DatabaseService } from '../database/database.service.js';
import type { Role } from '../database/database.types.js';
import type { NetworkService } from '../network/network.service.js';
import { SeatsService } from './seats.service.js';

const ACTOR = '99999999-9999-4999-8999-999999999999';
const NODO = '11111111-1111-4111-8111-111111111111';
const SESION = '44444444-4444-4444-8444-444444444444';

/**
 * Quién llega a los puestos de un nodo, con dobles. Lo que pasa contra Postgres (qué sesiones se
 * ven y se liberan) está en seats.integration.test.ts.
 */
function banco() {
  const network = { canManageTenant: vi.fn(() => Promise.resolve(false)) };
  const db = { withRequestContext: vi.fn() };
  const service = new SeatsService(
    db as unknown as DatabaseService,
    network as unknown as NetworkService,
    { emitWithin: vi.fn() } as unknown as AuditService,
  );
  return { service, network, db };
}

async function motivo(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (err) {
    const http = err as HttpException & { reason?: string };
    return `${http.getStatus()}/${http.reason ?? '?'} ${http.message}`;
  }
}

describe('SeatsService: quien no administra el nodo', () => {
  it('recibe 403 con motivo y en castellano, sin que se lea nada de la base', async () => {
    const { service, network, db } = banco();

    expect(await motivo(service.view(ACTOR, NODO))).toBe(
      '403/TENANT_NOT_MANAGED No administras este nodo.',
    );
    expect(await motivo(service.release(ACTOR, NODO, SESION))).toBe(
      '403/TENANT_NOT_MANAGED No administras este nodo.',
    );
    expect(network.canManageTenant).toHaveBeenCalledWith(ACTOR, NODO);
    expect(db.withRequestContext).not.toHaveBeenCalled();
  });
});

describe('SeatsService.release: el rango se mide contra la persona en el nodo de su sesión (G-06)', () => {
  const OTRO = '55555555-5555-4555-8555-555555555555';
  const NODO_SESION = '66666666-6666-4666-8666-666666666666';

  /**
   * Las tres transacciones de `release`, en orden: la sesión a liberar, el rol de la persona en ese
   * nodo (`roleOn`) y la revocación. Los dobles devuelven el resultado sin correr SQL.
   */
  function bancoRelease(actorRole: Role | undefined, targetRoles: readonly Role[]) {
    const network = {
      canManageTenant: vi.fn(() => Promise.resolve(true)),
      roleOver: vi.fn(() => Promise.resolve(actorRole)),
    };
    const emitWithin = vi.fn();
    const db = {
      withRequestContext: vi
        .fn()
        .mockResolvedValueOnce({ userId: OTRO, tenantId: NODO_SESION, poolId: NODO })
        .mockResolvedValueOnce(targetRoles.map((role) => ({ role })))
        .mockResolvedValueOnce(true),
    };
    const service = new SeatsService(
      db as unknown as DatabaseService,
      network as unknown as NetworkService,
      { emitWithin } as unknown as AuditService,
    );
    return { service, network, db };
  }

  it.each<[Role, Role]>([
    ['admin', 'tenant_admin'],
    ['admin', 'agency_admin'],
    ['admin', 'admin'],
    ['tenant_admin', 'consolidator_admin'],
    ['tenant_admin', 'platform_admin'],
  ])('%s no desconecta a un %s: 403 en castellano y no revoca', async (actor, target) => {
    const { service, network, db } = bancoRelease(actor, [target]);
    expect(await motivo(service.release(ACTOR, NODO, SESION))).toBe(
      '403/ROLE_NOT_GRANTABLE No puedes desconectar a alguien de rango igual o superior al tuyo en ese nodo.',
    );
    expect(network.roleOver).toHaveBeenCalledWith(ACTOR, NODO_SESION);
    expect(db.withRequestContext).toHaveBeenCalledTimes(2);
  });

  it('cuenta el rol de más rango de la persona en ese nodo', async () => {
    const { service } = bancoRelease('agency_admin', ['vendedor', 'tenant_admin']);
    expect(await motivo(service.release(ACTOR, NODO, SESION))).toMatch(/^403\/ROLE_NOT_GRANTABLE/);
  });

  it.each<[Role, readonly Role[]]>([
    ['admin', ['vendedor']],
    ['tenant_admin', ['agency_admin']],
    ['admin', []],
  ])('%s sí desconecta a quien tiene %j', async (actor, roles) => {
    const { service, db } = bancoRelease(actor, roles);
    expect(await motivo(service.release(ACTOR, NODO, SESION))).toBe('ok');
    expect(db.withRequestContext).toHaveBeenCalledTimes(3);
  });

  it('el superadmin desconecta a cualquiera sin leer el rol de la persona', async () => {
    const { service, db } = bancoRelease('superadmin', []);
    db.withRequestContext = vi
      .fn()
      .mockResolvedValueOnce({ userId: OTRO, tenantId: NODO_SESION, poolId: NODO })
      .mockResolvedValueOnce(true);
    expect(await motivo(service.release(ACTOR, NODO, SESION))).toBe('ok');
    expect(db.withRequestContext).toHaveBeenCalledTimes(2);
  });

  it('si no administra el nodo de la sesión, 403 TENANT_NOT_MANAGED', async () => {
    const { service } = bancoRelease(undefined, []);
    expect(await motivo(service.release(ACTOR, NODO, SESION))).toBe(
      '403/TENANT_NOT_MANAGED No administras este nodo.',
    );
  });
});

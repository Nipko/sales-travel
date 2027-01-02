import { Logger, NotFoundException } from '@nestjs/common';
import {
  TravelportApiError,
  TravelportBusinessError,
  TravelportFlightAdapter,
  TravelportOperationNotSupportedError,
} from '@sales-travel/travelport';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ProviderCredentialsService,
  ResolvedProviderAccount,
} from '../provider-credentials/provider-credentials.service.js';
import { providerSpecFor } from '../provider-credentials/provider-specs.js';
import { ProviderAccountIncompleteError } from '../providers/provider.types.js';
import { humanizeTravelportError } from './travelport-errors.js';
import {
  TravelportOperationsConfigError,
  TravelportProviderFactory,
  parseTravelportOperations,
  travelportConfigFromAccount,
  travelportEnvironmentOf,
} from './travelport.factory.js';

function resolved(overrides: Partial<ResolvedProviderAccount> = {}): ResolvedProviderAccount {
  return {
    id: 'acc-1',
    ownerTenantId: 'owner-1',
    providerCode: 'travelport',
    label: 'default',
    config: { environment: 'pp', pcc: '79jp', gds: '1G' },
    credentials: { username: 'u', password: 'p', clientId: 'c', clientSecret: 's' },
    inherited: false,
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function factoryWith(account: ResolvedProviderAccount | Error): TravelportProviderFactory {
  const resolve = () =>
    account instanceof Error ? Promise.reject(account) : Promise.resolve(account);
  return new TravelportProviderFactory({ resolve } as unknown as ProviderCredentialsService);
}

describe('TravelportProviderFactory', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('nace opt-in y con emisión y void apagados', () => {
    const factory = factoryWith(resolved());
    expect(factory.defaultCallPolicy).toBe('opt-in');
    expect(factory.capabilities).toMatchObject({
      retrieve: true,
      cancel: true,
      issue: false,
      void: false,
      pay: false,
    });
  });

  it('TRAVELPORT_OPERATIONS enciende capacidades y rechaza erratas', () => {
    vi.stubEnv('TRAVELPORT_OPERATIONS', 'issue, void');
    expect(factoryWith(resolved()).capabilities).toMatchObject({
      issue: true,
      ticketCheck: true,
      void: true,
    });
    expect(() => parseTravelportOperations('isue')).toThrow(TravelportOperationsConfigError);
  });

  it('una cuenta completa de preproducción se sirve como de pruebas y se cachea', async () => {
    const factory = factoryWith(resolved());
    const a = await factory.resolveForTenant('t-1');
    const b = await factory.resolveForTenant('t-1');
    expect(a.adapter).toBeInstanceOf(TravelportFlightAdapter);
    expect(a.adapter).toBe(b.adapter);
    expect(a).toMatchObject({
      providerEnvironment: 'test',
      credentialSource: 'own',
      accountId: 'acc-1',
    });
  });

  it('sin PCC ni access group la cuenta está incompleta (ausencia explicada, no 500)', async () => {
    const factory = factoryWith(resolved({ config: { environment: 'pp' } }));
    const err = await factory.resolveForTenant('t-1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderAccountIncompleteError);
    expect((err as ProviderAccountIncompleteError).missingFields).toEqual(['pcc']);
  });

  it('una cuenta declarada pp con host productivo no se usa', async () => {
    const factory = factoryWith(
      resolved({
        config: { environment: 'pp', pcc: '79JP', apiHost: 'https://api.travelport.net' },
      }),
    );
    const err = await factory.resolveForTenant('t-1').catch((e: unknown) => e);
    expect((err as ProviderAccountIncompleteError).missingFields).toEqual(['environment']);
  });

  it('sin cuenta resoluble no hay fallback de plataforma', async () => {
    const factory = factoryWith(new NotFoundException('sin cuenta'));
    await expect(factory.resolveForTenant('t-1')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('travelportConfigFromAccount', () => {
  it('normaliza PCC, GDS y carriles; los secretos sólo salen del blob cifrado', () => {
    const cfg = travelportConfigFromAccount(
      { username: 'u', password: 'p', clientId: 'c', clientSecret: 's' },
      { pcc: '79jp', gds: '1p', contentSources: 'GDS, NDC, XXX', password: 'en-config-no' },
    );
    expect(cfg).toMatchObject({
      pcc: '79JP',
      gds: '1P',
      contentSources: ['GDS', 'NDC'],
      password: 'p',
    });
    expect(travelportConfigFromAccount({}, { password: 'x', clientSecret: 'y' })).toMatchObject({
      password: '',
      clientSecret: '',
    });
  });

  it('travelportEnvironmentOf', () => {
    expect(travelportEnvironmentOf({ environment: 'prod' })).toBe('prod');
    expect(
      travelportEnvironmentOf({
        environment: 'pp',
        authUrl: 'https://auth.pp.travelport.net/oauth/token',
      }),
    ).toBe('pp');
    expect(
      travelportEnvironmentOf({ environment: 'prod', apiHost: 'https://evil.example.com' }),
    ).toBeUndefined();
  });
});

describe('spec de credenciales', () => {
  const spec = providerSpecFor('travelport')!;
  it('exige los cuatro campos OAuth y protege los secretos', () => {
    const fields = Object.fromEntries(spec.fields!.map((f) => [f.key, f]));
    expect(fields['password']!.origin).toBe('encrypted-only');
    expect(fields['clientSecret']!.origin).toBe('encrypted-only');
    expect(spec.safeConfigKeys).not.toContain('password');
    expect(spec.safeConfigKeys).not.toContain('clientSecret');
  });

  it('accountIssues: entorno, host y oficina', () => {
    const issues = spec.accountIssues!({
      credentials: {},
      config: { environment: 'cert', apiHost: 'https://api.travelport.net', gds: '2G' },
    });
    expect(issues.map((i) => i.path[1])).toEqual(['environment', 'apiHost', 'gds', 'pcc']);
    expect(
      spec.accountIssues!({ credentials: {}, config: { environment: 'pp', pcc: '79JP' } }),
    ).toEqual([]);
    const factura = { environment: 'pp', pcc: '79JP', ticketingFormOfPayment: 'INVOICE' };
    expect(spec.accountIssues!({ credentials: {}, config: factura }).map((i) => i.path[1])).toEqual(
      ['invoiceNumber'],
    );
    expect(
      spec.accountIssues!({ credentials: {}, config: { ...factura, invoiceNumber: 'F-1' } }),
    ).toEqual([]);
  });
});

describe('humanizeTravelportError', () => {
  it('nunca repite el texto libre del proveedor', () => {
    const err = new TravelportBusinessError('x', [
      {
        severity: 'ERROR',
        sourceId: '1G',
        sourceCode: '4001',
        message: 'PASSENGER JUAN PEREZ INVALID',
      },
    ]);
    const msg = humanizeTravelportError(err);
    expect(msg).toContain('1G/4001');
    expect(msg).not.toContain('JUAN');
  });

  it('red, credenciales y operaciones no ofrecidas', () => {
    expect(humanizeTravelportError(new TravelportApiError(0, 'p', 'timeout'))).toMatch(/conectar/);
    expect(humanizeTravelportError(new TravelportApiError(401, 'p', 'x'))).toMatch(/credenciales/);
    expect(humanizeTravelportError(new TravelportOperationNotSupportedError('reshop'))).toMatch(
      /cambios/,
    );
  });
});

describe('liquidación (CAMP-39)', () => {
  it('Travelport liquida por la red como Sabre: la reserva retiene la cartera', () => {
    expect(new TravelportProviderFactory({} as never).settlement).toBe('network-wallet');
  });
});

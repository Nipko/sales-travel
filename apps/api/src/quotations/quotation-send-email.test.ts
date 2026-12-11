import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { BrandingService } from '../branding/branding.service.js';
import type { DatabaseService } from '../database/database.service.js';
import type { QuotationStatus } from '../database/database.types.js';
import type { MailerService } from '../mail/mailer.service.js';
import type { ActiveTenantService } from '../request-context/active-tenant.service.js';
import { SELLER_RATE_LIMIT_KEY } from '../throttler/seller-rate-limit.guard.js';
import { CreateQuotationSchema } from './dto.js';
import { assertQuotationSendable, QuotationNotSendableError } from './quotation-status.js';
import { QuotationsController } from './quotations.controller.js';
import type { QuotationRow, QuotationsService } from './quotations.service.js';

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-11T12:00:00Z');

function fila(over: Partial<QuotationRow> = {}): QuotationRow {
  return {
    id: 'q1',
    tenant_id: TENANT,
    user_id: USER,
    status: 'sent',
    search_criteria: { origin: 'BOG', destination: 'LIM', departureDate: '2027-01-10' },
    selected_offer: {
      provider: { name: 'stub-air', offerRef: 'R-1' },
      total: { amountMinor: 50_000, currency: 'USD' },
    },
    customer_name: 'Ana',
    customer_email: 'ana@x.test',
    customer_phone: null,
    notes: null,
    quote_number: 31,
    expires_at: new Date('2027-01-01T00:00:00Z'),
    created_at: new Date('2026-12-01T00:00:00Z'),
    updated_at: new Date('2026-12-01T00:00:00Z'),
    ...over,
  };
}

function controllerFor(row: QuotationRow) {
  const sendToTenant = vi.fn(() => Promise.resolve(true));
  const controller = new QuotationsController(
    {
      findById: () => Promise.resolve(row),
      updateStatus: () => Promise.resolve(row),
    } as unknown as QuotationsService,
    {} as unknown as DatabaseService,
    { sendToTenant } as unknown as MailerService,
    {
      resolve: () => Promise.resolve({ name: 'Agencia', color: null }),
    } as unknown as BrandingService,
    { resolve: () => Promise.resolve(TENANT) } as unknown as ActiveTenantService,
  );
  return { send: () => controller.sendEmail(USER, row.id), sendToTenant };
}

describe('POST /quotations/:id/send-email: sólo cotizaciones vigentes', () => {
  it.each<[QuotationStatus, RegExp]>([
    ['cancelled', /cancelada/],
    ['rejected', /rechazada/],
    ['expired', /vencida/],
    ['booked', /reserva/],
  ])('en estado %s da 409 y no manda nada', async (status, message) => {
    const c = controllerFor(fila({ status }));
    const err = await c.send().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as Error).message).toMatch(message);
    expect(c.sendToTenant).not.toHaveBeenCalled();
  });

  it('con la vigencia del proveedor vencida da 409', () => {
    const row = fila({
      expires_at: new Date('2026-12-11T11:00:00Z'),
      selected_offer: { expiresAtSource: 'provider', total: { amountMinor: 1, currency: 'USD' } },
    });
    expect(() => assertQuotationSendable(row, NOW)).toThrow(QuotationNotSendableError);
    expect(() => assertQuotationSendable(row, NOW)).toThrow(/venció/);
  });

  it('la vigencia de política de la plataforma no vence el envío (como el panel)', () => {
    const row = fila({
      expires_at: new Date('2026-12-11T11:00:00Z'),
      selected_offer: { expiresAtSource: 'platform-policy' },
    });
    expect(() => assertQuotationSendable(row, NOW)).not.toThrow();
  });

  it.each<QuotationStatus>(['draft', 'sent', 'accepted'])('en estado %s sale', async (status) => {
    const c = controllerFor(fila({ status }));
    await expect(c.send()).resolves.toMatchObject({ sent: true });
    expect(c.sendToTenant).toHaveBeenCalledOnce();
  });

  it('tiene tope por vendedor', () => {
    const handler = Object.getOwnPropertyDescriptor(QuotationsController.prototype, 'sendEmail')
      ?.value as object;
    const options: unknown = Reflect.getMetadata(SELLER_RATE_LIMIT_KEY, handler);
    expect(options).toMatchObject({ bucket: 'quotations-send-email', limit: 10, ttlMs: 60_000 });
  });
});

describe('CreateQuotationSchema acota lo que va al correo', () => {
  const base = {
    searchCriteria: {
      origin: 'BOG',
      destination: 'LIM',
      departureDate: '2027-01-10',
      paxCount: {},
    },
    selectedOffer: { fareFamily: { name: 'Light', cabin: 'economy' }, extra: { a: 1 } },
    expiresAt: '2027-01-01T00:00:00Z',
  };

  it('una búsqueda normal pasa y conserva las claves que no conoce', () => {
    const r = CreateQuotationSchema.safeParse(base);
    expect(r.success).toBe(true);
    expect(r.success && r.data.searchCriteria).toHaveProperty('paxCount');
    expect(r.success && r.data.selectedOffer).toHaveProperty('extra');
  });

  it.each([
    ['origin', { searchCriteria: { ...base.searchCriteria, origin: 'X'.repeat(101) } }],
    ['destination', { searchCriteria: { ...base.searchCriteria, destination: 'X'.repeat(101) } }],
    [
      'legs[].destination',
      {
        searchCriteria: {
          ...base.searchCriteria,
          legs: [{ origin: 'BOG', destination: 'X'.repeat(101), departureDate: '2027-01-10' }],
        },
      },
    ],
    ['fareFamily.name', { selectedOffer: { fareFamily: { name: 'X'.repeat(101) } } }],
  ])('%s de más de 100 caracteres no pasa', (_campo, over) => {
    expect(CreateQuotationSchema.safeParse({ ...base, ...over }).success).toBe(false);
  });
});

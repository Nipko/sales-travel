import { decodeBilling, type Billing } from './billing.js';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { DatabaseService } from '../database/database.service.js';
import { ActiveTenantService } from '../request-context/active-tenant.service.js';
import type { QuotationStatus } from '../database/database.types.js';
import { MailerService } from '../mail/mailer.service.js';
import { quotationEmailHtml } from '../mail/templates.js';
import { isTestSelectedOffer } from '../providers/provider-environment.js';
import { BrandingService } from '../branding/branding.service.js';
import { ZodValidationPipe } from '../zod/zod-validation.pipe.js';
import {
  CreateQuotationSchema,
  ListLimitQuerySchema,
  type ListLimitQuery,
  QuotationStatusSchema,
  UpdateQuotationCustomerSchema,
} from './dto.js';
import { QuotationsService, type CreateQuotationDto } from './quotations.service.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { SalesOperation } from '../auth/decorators/sales-operation.decorator.js';
import { SELLING_ROLES } from '../auth/roles.js';
import { SellerRateLimit } from '../throttler/seller-rate-limit.guard.js';
import { assertQuotationSendable } from './quotation-status.js';

@Roles(...SELLING_ROLES)
@Controller('quotations')
export class QuotationsController {
  constructor(
    private readonly quotations: QuotationsService,
    private readonly db: DatabaseService,
    private readonly mailer: MailerService,
    private readonly branding: BrandingService,
    private readonly activeTenant: ActiveTenantService,
  ) {}

  /** Envía la cotización por email al cliente (usa el BYO-email del tenant / fallback sistema). */
  @SalesOperation()
  @Post(':id/send-email')
  @HttpCode(200)
  // Cada envío es un correo real desde el email de la agencia: sin tope, un vendedor (o un script
  // con su sesión) quemaba la reputación del remitente. Por vendedor y no por IP: el panel llama
  // desde su servidor y todos llegan con la misma IP.
  @SellerRateLimit({ bucket: 'quotations-send-email', limit: 10, ttlMs: 60_000 })
  async sendEmail(
    @CurrentUser() userId: string | undefined,
    @Param('id') id: string,
  ): Promise<{ sent: boolean; to: string }> {
    if (!userId) throw new ForbiddenException();
    const tenantId = await this.activeTenant.resolve(userId);
    const row = await this.quotations.findById(tenantId, id);
    if (!row) throw new NotFoundException();
    assertQuotationSendable(row);
    if (!row.customer_email) {
      throw new BadRequestException('La cotización no tiene email de cliente. Guárdalo primero.');
    }
    const mail = quotationEmailHtml({
      quoteNumber: row.quote_number,
      customerName: row.customer_name,
      searchCriteria: row.search_criteria,
      selectedOffer: row.selected_offer,
      // El correo lo recibe el cliente final: lleva la marca de SU agencia.
      brand: await this.branding.resolve(tenantId),
      // Una tarifa de la cuenta de pruebas del proveedor sale marcada: el cliente no puede creer
      // que responder este correo le consigue un tiquete. La marca la escribió la búsqueda; si el
      // navegador la quitó, la reserva la vuelve a poner desde la cuenta (`createOrder`).
      testContent: isTestSelectedOffer(row.selected_offer),
    });
    const sent = await this.mailer.sendToTenant(tenantId, {
      to: row.customer_email,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
    });
    // Enviada al cliente es «enviada»: sin esto todo quedaba en borrador y los filtros «Enviadas»,
    // «Aceptadas» y «Rechazadas» de Cotizaciones guardadas nunca mostraban nada.
    if (sent && row.status === 'draft') {
      await this.quotations.updateStatus(tenantId, id, 'sent');
    }
    return { sent, to: row.customer_email };
  }

  @SalesOperation()
  @Post()
  async create(
    @CurrentUser() userId: string | undefined,
    @Body(new ZodValidationPipe(CreateQuotationSchema)) body: CreateQuotationDto,
  ) {
    if (!userId) throw new ForbiddenException();
    const tenantId = await this.activeTenant.resolve(userId);
    const row = await this.quotations.create(tenantId, userId, body);
    return { quotation: this.serialize(row) };
  }

  @Get()
  async list(
    @CurrentUser() userId: string | undefined,
    @Query(new ZodValidationPipe(ListLimitQuerySchema)) query: ListLimitQuery = { limit: 100 },
  ) {
    if (!userId) throw new ForbiddenException();
    const tenantId = await this.activeTenant.resolve(userId);
    const { rows, hasMore } = await this.quotations.findAll(tenantId, query.limit);
    return { quotations: rows.map((r) => this.serialize(r)), hasMore };
  }

  @Get(':id')
  async findOne(@CurrentUser() userId: string | undefined, @Param('id') id: string) {
    if (!userId) throw new ForbiddenException();
    const tenantId = await this.activeTenant.resolve(userId);
    const row = await this.quotations.findById(tenantId, id);
    if (!row) throw new NotFoundException();
    return { quotation: this.serialize(row) };
  }

  @SalesOperation()
  @Patch(':id/status')
  async updateStatus(
    @CurrentUser() userId: string | undefined,
    @Param('id') id: string,
    @Body('status', new ZodValidationPipe(QuotationStatusSchema)) status: QuotationStatus,
  ) {
    if (!userId) throw new ForbiddenException();
    const tenantId = await this.activeTenant.resolve(userId);
    const row = await this.quotations.updateStatus(tenantId, id, status);
    if (!row) throw new NotFoundException();
    return { quotation: this.serialize(row) };
  }

  @SalesOperation()
  @Patch(':id/customer')
  async updateCustomer(
    @CurrentUser() userId: string | undefined,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(UpdateQuotationCustomerSchema))
    body: {
      customerName?: string | null;
      customerEmail?: string | null;
      customerPhone?: string | null;
      notes?: string | null;
      billing?: Billing | null;
    },
  ) {
    if (!userId) throw new ForbiddenException();
    const tenantId = await this.activeTenant.resolve(userId);
    const row = await this.quotations.updateCustomer(tenantId, id, body);
    if (!row) throw new NotFoundException();
    return { quotation: this.serialize(row) };
  }

  private serialize(row: {
    id: string;
    status: string;
    search_criteria: unknown;
    selected_offer: unknown;
    customer_name: string | null;
    customer_email: string | null;
    customer_phone: string | null;
    notes: string | null;
    billing?: unknown;
    quote_number: number;
    expires_at: Date;
    created_at: Date;
  }) {
    return {
      id: row.id,
      status: row.status,
      quoteNumber: row.quote_number,
      searchCriteria: row.search_criteria,
      selectedOffer: row.selected_offer,
      customerName: row.customer_name,
      customerEmail: row.customer_email,
      customerPhone: row.customer_phone,
      notes: row.notes,
      billing: decodeBilling(row.billing ?? null),
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    };
  }
}

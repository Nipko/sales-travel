import { z } from '@sales-travel/validation';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Post,
  Query,
  UnauthorizedException,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { NetworkService } from '../network/network.service.js';
import { currentTenantId } from '../request-context/request-context.js';
import {
  PricingService,
  normalizeCurrency,
  toWaterfallView,
  type MarkupRuleRow,
  type WaterfallView,
} from './pricing.service.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { AGENCY_ADMIN_ROLES, SELLING_ROLES } from '../auth/roles.js';
import { ZodValidationPipe } from '../zod/zod-validation.pipe.js';

/**
 * Antes estas rutas no tenían Zod (docs/qa/01 QA-H-10): un `ruleType` malo daba 403, un valor
 * negativo se truncaba a 0 y se guardaba, un 200 % entraba, la vertical era texto libre y un
 * `tenantId` mal formado terminaba en 500.
 */
export const PRICING_VERTICALS = [
  'all',
  'flights',
  'hotels',
  'cars',
  'assistance',
  'activities',
] as const;
/** `percentage` va en centésimas de punto: 10000 = 100 %. */
const PERCENT_MAX = 10_000;
const AMOUNT_MAX = Number.MAX_SAFE_INTEGER;
const CurrencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'la moneda va en código ISO de 3 letras (COP, PEN, USD…)');

export const CreateRuleSchema = z
  .object({
    tenantId: z.string().uuid(),
    vertical: z.enum(PRICING_VERTICALS).default('all'),
    ruleType: z.enum(['percentage', 'fixed']),
    valueMinor: z.number().int().positive().max(AMOUNT_MAX),
    /** Sólo para `fixed`: la moneda del monto. Sin ella, la del nodo dueño de la regla. */
    currency: CurrencySchema.optional(),
    priority: z.number().int().min(0).max(1000).optional(),
  })
  .strict()
  .refine((b) => b.ruleType !== 'percentage' || b.valueMinor <= PERCENT_MAX, {
    message: 'un porcentaje no puede pasar de 100 %',
    path: ['valueMinor'],
  })
  .refine((b) => b.ruleType === 'fixed' || b.currency === undefined, {
    message: 'un porcentaje no lleva moneda',
    path: ['currency'],
  });
type CreateRuleBody = z.infer<typeof CreateRuleSchema>;

export const WaterfallSchema = z
  .object({
    tenantId: z.string().uuid(),
    vertical: z.enum(PRICING_VERTICALS).default('all'),
    netMinor: z.number().int().min(0).max(AMOUNT_MAX),
    /** La moneda de la tarifa simulada: decide qué markups fijos entran. Sin ella, la del nodo. */
    currency: CurrencySchema.optional(),
  })
  .strict();
type WaterfallBody = z.infer<typeof WaterfallSchema>;

const TenantQuerySchema = z.string().uuid();
const RuleIdSchema = z.string().uuid();

@Roles(...SELLING_ROLES)
@Controller('pricing')
export class PricingController {
  constructor(
    private readonly pricing: PricingService,
    private readonly network: NetworkService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Reglas de markup guardadas en un tenant. Requiere poder ver ese tenant.
   *
   * Una regla que puso un ancestro (el override del consolidador sobre la agencia) sólo la ve quien
   * administra a ese ancestro: el diseño no le muestra a la agencia el margen de su red (12 §3.3).
   */
  @Get('rules')
  async listRules(
    @CurrentUser() userId: string | undefined,
    @Query('tenantId', new ZodValidationPipe(TenantQuerySchema)) tenantId: string,
  ): Promise<{ rules: MarkupRuleRow[] }> {
    await this.assertAccess(userId, tenantId);
    const all = await this.pricing.listRules(tenantId);
    const foreignOwners = [
      ...new Set(all.map((r) => r.ownerTenantId).filter((o) => o !== tenantId)),
    ];
    const managed = foreignOwners.length > 0 ? await this.managedOf(userId, foreignOwners) : null;
    const rules = all.filter((r) => r.ownerTenantId === tenantId || managed?.has(r.ownerTenantId));
    return { rules };
  }

  /**
   * Crea una regla de markup en un tenant. Requiere gestionar ese tenant.
   *
   * El dueño es el nodo desde el que actúa el admin si es ancestro del target (el consolidador que
   * le pone su override a una agencia desde /red); si no, el target. El fijo sin moneda toma la
   * del dueño.
   */
  @Roles(...AGENCY_ADMIN_ROLES)
  @Post('rules')
  async createRule(
    @CurrentUser() userId: string | undefined,
    @Body(new ZodValidationPipe(CreateRuleSchema)) body: CreateRuleBody,
  ) {
    await this.assertManage(userId, body.tenantId);
    const owner = await this.resolveOwner(userId, body.tenantId);
    let currency: string | undefined;
    if (body.ruleType === 'fixed') {
      currency = body.currency ?? owner.ownerCurrency;
      if (currency === undefined) {
        throw new BadRequestException(
          'Indica la moneda del monto fijo: el nodo no tiene una moneda válida configurada.',
        );
      }
    }
    const result = await this.pricing.createRule(body.tenantId, {
      ownerTenantId: owner.ownerTenantId,
      vertical: body.vertical,
      ruleType: body.ruleType,
      valueMinor: body.valueMinor,
      ...(currency === undefined ? {} : { currency }),
      ...(body.priority === undefined ? {} : { priority: body.priority }),
    });
    await this.audit.emit({
      eventType: 'MarkupRuleCreated',
      tenantId: body.tenantId,
      actorUserId: userId,
      aggregateType: 'markup_rule',
      aggregateId: result.id,
      payload: {
        vertical: body.vertical,
        ruleType: body.ruleType,
        valueMinor: body.valueMinor,
        ownerTenantId: owner.ownerTenantId,
        ...(currency === undefined ? {} : { currency }),
      },
    });
    return { ...result, ownerTenantId: owner.ownerTenantId, currency: currency ?? null };
  }

  @Roles(...AGENCY_ADMIN_ROLES)
  @Delete('rules/:id')
  async deleteRule(
    @CurrentUser() userId: string | undefined,
    @Param('id', new ZodValidationPipe(RuleIdSchema)) id: string,
    @Query('tenantId', new ZodValidationPipe(TenantQuerySchema)) tenantId: string,
  ) {
    await this.assertManage(userId, tenantId);
    // La regla la borra quien administra a su DUEÑO: el admin de la agencia no quita el override
    // que le puso su consolidador. Para él es como si no existiera (tampoco la lista).
    const owner = await this.pricing.ruleOwner(tenantId, id);
    if (owner === undefined) throw new NotFoundException('La regla no existe en este nodo.');
    if (owner !== tenantId && !(await this.managedOf(userId, [owner])).has(owner)) {
      throw new NotFoundException('La regla no existe en este nodo.');
    }
    const ok = await this.pricing.deleteRule(tenantId, id);
    // Una regla de otro nodo (o inexistente) no se borra: decirlo, en vez de un 200 que el panel
    // lee como «borrada» (QA-H-37).
    if (!ok) throw new NotFoundException('La regla no existe en este nodo.');
    await this.audit.emit({
      eventType: 'MarkupRuleDeleted',
      tenantId,
      actorUserId: userId,
      aggregateType: 'markup_rule',
      aggregateId: id,
    });
    return { deleted: true };
  }

  /**
   * Simula el precio final aplicando la cascada de markups de la red sobre un neto.
   *
   * Sólo para quien administra el nodo, y recortado a lo que administra: el paso de un ancestro
   * que no administra (el override del consolidador) no se lista y va al costo, y el neto sólo
   * vuelve si ve todos los pasos (docs/platform/12 §3.3).
   */
  @Roles(...AGENCY_ADMIN_ROLES)
  @Post('waterfall')
  async waterfall(
    @CurrentUser() userId: string | undefined,
    @Body(new ZodValidationPipe(WaterfallSchema)) body: WaterfallBody,
  ): Promise<WaterfallView> {
    await this.assertManage(userId, body.tenantId);
    const currency = body.currency ?? (await this.pricing.homeCurrencyOf(body.tenantId));
    const result = await this.pricing.computeWaterfall(
      body.tenantId,
      body.vertical,
      body.netMinor,
      currency,
    );
    const stepOwners = [...new Set(result.breakdown.map((s) => s.tenantId))];
    const managed = await this.managedOf(userId, stepOwners);
    return toWaterfallView(result, managed, normalizeCurrency(currency) ?? null);
  }

  /** Los nodos de `tenantIds` que el usuario administra. */
  private async managedOf(
    userId: string | undefined,
    tenantIds: readonly string[],
  ): Promise<Set<string>> {
    if (!userId || tenantIds.length === 0) return new Set();
    return new Set((await this.network.rolesOver(userId, tenantIds)).keys());
  }

  /** El dueño de una regla nueva: el nodo desde el que actúa, si lo administra y es ancestro. */
  private async resolveOwner(userId: string | undefined, targetTenantId: string) {
    const acting = currentTenantId();
    const owner = await this.pricing.resolveRuleOwner(targetTenantId, acting);
    if (
      owner.ownerTenantId !== targetTenantId &&
      !(userId && (await this.network.canManageTenant(userId, owner.ownerTenantId)))
    ) {
      return this.pricing.resolveRuleOwner(targetTenantId, undefined);
    }
    return owner;
  }

  private async assertAccess(userId: string | undefined, tenantId: string): Promise<void> {
    if (!userId) throw new UnauthorizedException();
    if (!tenantId) throw new ForbiddenException('Falta el nodo (tenantId).');
    if (!(await this.network.canAccessTenant(userId, tenantId))) {
      throw new ForbiddenException('not authorized for this tenant');
    }
  }

  private async assertManage(userId: string | undefined, tenantId: string): Promise<void> {
    if (!userId) throw new UnauthorizedException();
    if (!tenantId) throw new ForbiddenException('Falta el nodo (tenantId).');
    if (!(await this.network.canManageTenant(userId, tenantId))) {
      throw new ForbiddenException('No administras este nodo.');
    }
  }
}

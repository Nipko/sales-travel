import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { ProviderAccountStatus } from '../database/database.types.js';
import { NetworkService } from '../network/network.service.js';
import { SupervisedCredentialsError } from '../platform-admins/platform-admins.errors.js';
import { SupervisionService } from '../platform-admins/supervision.service.js';
import { TenantIdParamSchema } from '../tenants/dto.js';
import { ZodValidationPipe } from '../zod/zod-validation.pipe.js';
import { UpsertProviderAccountSchema } from './dto.js';
import { accountReadiness, type ProviderAccountReadiness } from './provider-specs.js';
import {
  ProviderCredentialsService,
  type SafeProviderAccount,
} from './provider-credentials.service.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { AGENCY_ADMIN_ROLES } from '../auth/roles.js';

interface UpsertProviderAccountBody {
  tenantId: string;
  providerCode: string;
  label?: string;
  credentials?: Record<string, unknown>;
  keepCredentials?: boolean;
  config?: Record<string, unknown>;
  isInheritable?: boolean;
  status?: ProviderAccountStatus;
}

/**
 * El `tenantId` de la query: un uuid (400 si no lo es; antes llegaba a `::uuid` y era un 500). Sin él
 * sigue siendo el 403 de siempre, que decide el handler.
 */
const TenantIdQuerySchema = TenantIdParamSchema.optional();

/**
 * Gestión de credenciales BYOC por tenant. Sólo admins. El secreto NUNCA se
 * devuelve: las respuestas exponen sólo metadata (config no-secreta, status...).
 */
@Roles(...AGENCY_ADMIN_ROLES)
@Controller('provider-accounts')
export class ProviderCredentialsController {
  constructor(
    private readonly service: ProviderCredentialsService,
    private readonly network: NetworkService,
    private readonly audit: AuditService,
    private readonly supervision: SupervisionService,
  ) {}

  @Post()
  async upsert(
    @CurrentUser() userId: string | undefined,
    @Body(new ZodValidationPipe(UpsertProviderAccountSchema)) body: UpsertProviderAccountBody,
  ): Promise<{ id: string }> {
    await this.assertCanManage(userId, body.tenantId);
    // Un supervisado no carga secretos: no pueden esperar en una cola de aprobación.
    if (userId && (await this.supervision.standing(userId)) === 'supervised') {
      throw new SupervisedCredentialsError();
    }
    const { id, change } = await this.service.upsert({
      tenantId: body.tenantId,
      providerCode: body.providerCode,
      label: body.label,
      credentials: body.keepCredentials === true ? 'keep' : (body.credentials ?? {}),
      ...(body.keepCredentials === true && body.credentials
        ? { credentialChanges: body.credentials }
        : {}),
      config: body.config,
      isInheritable: body.isInheritable,
      status: body.status,
    });
    // Auditoría: registra el cambio SIN el secreto.
    await this.audit.emit({
      eventType: 'ProviderCredentialsUpdated',
      tenantId: body.tenantId,
      actorUserId: userId,
      aggregateType: 'provider_account',
      aggregateId: id,
      payload: {
        providerCode: body.providerCode,
        label: body.label ?? 'default',
        status: body.status ?? 'sandbox',
        isInheritable: body.isInheritable ?? true,
        // El antes y el después de lo que no es secreto, y si el secreto cambió (nunca cuál es).
        before: change.before,
        after: change.after,
        credentialsChanged: change.credentialsChanged,
      },
    });
    return { id };
  }

  @Get()
  async list(
    @CurrentUser() userId: string | undefined,
    @Query('tenantId', new ZodValidationPipe(TenantIdQuerySchema)) tenantId: string | undefined,
  ): Promise<{ accounts: SafeProviderAccount[] }> {
    const node = await this.assertCanManage(userId, tenantId);
    const accounts = await this.service.listSafe(node);
    return { accounts };
  }

  /**
   * Diagnóstico: qué cuenta resolvería un tenant para un proveedor (propia o
   * heredada del consolidador). NO devuelve el secreto, sólo de dónde sale.
   *
   * Y si la cuenta resuelta está INCOMPLETA lo dice, porque resolver no es funcionar: una cuenta
   * activa a la que le falta un campo obligatorio resuelve igual y después desaparece de las
   * búsquedas sin error. `missingRequiredFields` lleva NOMBRES de campo, nunca valores.
   */
  @Get('resolve')
  async resolve(
    @CurrentUser() userId: string | undefined,
    @Query('tenantId', new ZodValidationPipe(TenantIdQuerySchema)) tenantId: string | undefined,
    @Query('providerCode') providerCode: string,
  ): Promise<{
    id: string;
    ownerTenantId: string;
    providerCode: string;
    label: string;
    inherited: boolean;
    readiness: ProviderAccountReadiness;
    missingRequiredFields: readonly string[];
  }> {
    const node = await this.assertCanManage(userId, tenantId);
    const resolved = await this.service.resolve(node, providerCode);
    const completeness = accountReadiness(
      resolved.providerCode,
      Object.entries(resolved.credentials)
        .filter(([, v]) => typeof v === 'string' && v.trim().length > 0)
        .map(([k]) => k),
      resolved.config,
    );
    // Se omite `credentials` deliberadamente.
    return {
      id: resolved.id,
      ownerTenantId: resolved.ownerTenantId,
      providerCode: resolved.providerCode,
      label: resolved.label,
      inherited: resolved.inherited,
      readiness: completeness.readiness,
      missingRequiredFields: completeness.missingRequiredFields,
    };
  }

  /**
   * Autorización jerárquica: el usuario sólo puede gestionar credenciales de un tenant
   * dentro de su subárbol (su nodo admin o descendientes), o cualquiera si es superadmin.
   * Cierra el hueco previo donde cualquier admin podía escribir credenciales de cualquier tenant.
   */
  private async assertCanManage(
    userId: string | undefined,
    tenantId: string | undefined,
  ): Promise<string> {
    if (!userId) throw new UnauthorizedException();
    if (!tenantId) throw new ForbiddenException('Falta el nodo (tenantId).');
    const ok = await this.network.canManageTenant(userId, tenantId);
    if (!ok) throw new ForbiddenException('No administras este nodo.');
    return tenantId;
  }
}

import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth/auth.module.js';
import { AuthGuard } from './auth/guards/auth.guard.js';
import { MfaEnforcementGuard } from './auth/guards/mfa-enforcement.guard.js';
import { RecentMfaGuard } from './auth/guards/recent-mfa.guard.js';
import { RolesGuard } from './auth/guards/roles.guard.js';
import { IpThrottlerGuard } from './throttler/ip-throttler.guard.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthController } from './health/health.controller.js';
import { LifecycleModule } from './lifecycle/lifecycle.module.js';
import { MeModule } from './me/me.module.js';
import { AirportsModule } from './airports/airports.module.js';
import { RequestContextMiddleware } from './request-context/request-context.middleware.js';
import { RequestContextModule } from './request-context/request-context.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { PostSaleModule } from './orders/post-sale.module.js';
import { QuotationsModule } from './quotations/quotations.module.js';
import { SearchModule } from './search/search.module.js';
import { TenantsModule } from './tenants/tenants.module.js';
import { CustomersModule } from './customers/customers.module.js';
import { PortfoliosModule } from './portfolios/portfolios.module.js';
import { BookingPermissionsModule } from './booking-permissions/booking-permissions.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { AdminConsoleModule } from './admin-console/admin-console.module.js';
import { AnnouncementsModule } from './announcements/announcements.module.js';
import { ProviderCredentialsModule } from './provider-credentials/provider-credentials.module.js';
import { ProviderDisclosureModule } from './provider-disclosure/provider-disclosure.module.js';
import { GovernanceAdminModule } from './governance/governance-admin.module.js';
import { ProviderEnablementAdminModule } from './provider-enablement/provider-enablement-admin.module.js';
import { ProviderPayloadsModule } from './provider-payloads/provider-payloads.module.js';
import { NetworkModule } from './network/network.module.js';
import { PlatformAdminsModule } from './platform-admins/platform-admins.module.js';
import { AuditModule } from './audit/audit.module.js';
import { BrandingModule } from './branding/branding.module.js';
import { StorageModule } from './storage/storage.module.js';
import { PricingModule } from './pricing/pricing.module.js';
import { MailerModule } from './mail/mailer.module.js';
import { QueueModule } from './queue/queue.module.js';
import { HotelsModule } from './hotels/hotels.module.js';
import { CarsModule } from './cars/cars.module.js';
import { ActivitiesModule } from './activities/activities.module.js';
import { CrmModule } from './crm/crm.module.js';
import { PackagesModule } from './packages/packages.module.js';
import { PqrModule } from './pqr/pqr.module.js';

@Module({
  imports: [
    // Rate limiting global: 300 req/min por IP. Endpoints sensibles (login) bajan el límite
    // con @Throttle. Storage en memoria (1 contenedor api); migrar a Redis si se escala.
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
    LifecycleModule,
    DatabaseModule,
    RequestContextModule,
    AuditModule,
    PlatformAdminsModule,
    BrandingModule,
    StorageModule,
    AuthModule,
    MeModule,
    AirportsModule,
    SearchModule,
    QuotationsModule,
    OrdersModule,
    TenantsModule,
    CustomersModule,
    CrmModule,
    PackagesModule,
    PortfoliosModule,
    BookingPermissionsModule,
    ReportsModule,
    AdminConsoleModule,
    AnnouncementsModule,
    ProviderCredentialsModule,
    ProviderDisclosureModule,
    ProviderEnablementAdminModule,
    GovernanceAdminModule,
    ProviderPayloadsModule,
    NetworkModule,
    PricingModule,
    MailerModule,
    QueueModule,
    HotelsModule,
    PostSaleModule,
    CarsModule,
    ActivitiesModule,
    PqrModule,
  ],
  controllers: [HealthController],
  providers: [
    // El throttler corre ANTES del auth guard (limita incluso intentos no autenticados).
    {
      provide: APP_GUARD,
      useClass: IpThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
    // Después de AuthGuard y antes de RolesGuard: el MFA que exige el rol lo aplica el servidor.
    // Sólo las rutas @AllowWithoutMfa() (enrolarse, salir, saber quién es) quedan fuera.
    {
      provide: APP_GUARD,
      useClass: MfaEnforcementGuard,
    },
    // Después de AuthGuard: sólo opina en handlers marcados con @Roles().
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    // El último: en las rutas @RequireRecentMfa() (alto impacto) pide el 2FA de los últimos minutos
    // sólo a quien ya pasó el rol de la ruta. Las demás no lo ven.
    {
      provide: APP_GUARD,
      useClass: RecentMfaGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}

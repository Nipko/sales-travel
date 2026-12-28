import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { NetworkModule } from '../network/network.module.js';
import { PqrModule } from '../pqr/pqr.module.js';
import { ProviderEnablementAdminModule } from '../provider-enablement/provider-enablement-admin.module.js';
import { SearchModule } from '../search/search.module.js';
import { AdminOverviewController } from './admin-overview.controller.js';
import { AdminOverviewService } from './admin-overview.service.js';
import { AdminStatusController } from './admin-status.controller.js';
import { AdminStatusService } from './admin-status.service.js';
import { AdminSystemController } from './admin-system.controller.js';
import { AdminSystemService } from './admin-system.service.js';
import { AdminTenantsController } from './admin-tenants.controller.js';
import { AdminTenantsService } from './admin-tenants.service.js';

/**
 * La consola de la plataforma (`/admin/...`): las lecturas de toda la red que sólo ve el superadmin.
 * `SearchModule` por el circuit breaker, cuyo estado vive en memoria y es UNA instancia por réplica;
 * `ProviderEnablementAdminModule` por el apagado de emergencia de cada proveedor, el mismo que
 * muestra Proveedores de la plataforma.
 *
 * Agencias en números (AdminTenantsController): puestos, ventas y pendientes de cada nodo, y qué
 * arrastraría suspender uno con su red.
 *
 * Sistema › Procesos (AdminSystemController): si el barrido de post-venta, la conciliación y los
 * catálogos están corriendo.
 */
@Module({
  imports: [DatabaseModule, NetworkModule, SearchModule, ProviderEnablementAdminModule, PqrModule],
  controllers: [
    AdminOverviewController,
    AdminTenantsController,
    AdminSystemController,
    AdminStatusController,
  ],
  providers: [AdminOverviewService, AdminTenantsService, AdminSystemService, AdminStatusService],
})
export class AdminConsoleModule {}

import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { NetworkModule } from '../network/network.module.js';
import { AdminPqrController } from './admin-pqr.controller.js';
import { PqrController } from './pqr.controller.js';
import { PqrService } from './pqr.service.js';

/** Peticiones, quejas y reclamos (0115): el formulario público y la bandeja del superadmin. */
@Module({
  imports: [DatabaseModule, NetworkModule],
  controllers: [PqrController, AdminPqrController],
  providers: [PqrService],
  exports: [PqrService],
})
export class PqrModule {}

import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../auth/decorators/public.decorator.js';
import { ZodValidationPipe } from '../zod/zod-validation.pipe.js';
import {
  FilePqrSchema,
  PqrStatusSchema,
  type FilePqrDto,
  type PqrStatusDto,
} from './pqr.schemas.js';
import { PqrService, type FiledPqrView, type PublicPqrView } from './pqr.service.js';

/**
 * El formulario público de PQR y su consulta: sin sesión, porque quien reclama suele ser un viajero
 * que no tiene cuenta. La consulta es POST para que el correo no quede en los logs de acceso.
 */
@Public()
@Controller('pqr')
export class PqrController {
  constructor(private readonly pqr: PqrService) {}

  @Throttle({ default: { ttl: 600_000, limit: 10 } })
  @Post()
  file(@Body(new ZodValidationPipe(FilePqrSchema)) dto: FilePqrDto): Promise<FiledPqrView> {
    return this.pqr.file(dto);
  }

  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Post('status')
  @HttpCode(200)
  status(@Body(new ZodValidationPipe(PqrStatusSchema)) dto: PqrStatusDto): Promise<PublicPqrView> {
    return this.pqr.status(dto);
  }
}

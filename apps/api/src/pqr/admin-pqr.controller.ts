import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { PLATFORM_ROLES } from '../auth/roles.js';
import { SuperadminGuard } from '../network/superadmin.guard.js';
import { ZodValidationPipe } from '../zod/zod-validation.pipe.js';
import {
  AnswerPqrSchema,
  ListPqrSchema,
  PqrIdSchema,
  type AnswerPqrDto,
  type ListPqrDto,
} from './pqr.schemas.js';
import { PqrService, type AdminPqrItem, type AdminPqrView } from './pqr.service.js';

/** Plataforma → PQR: la bandeja donde el superadmin las lee y las responde. */
@Roles(...PLATFORM_ROLES)
@UseGuards(SuperadminGuard)
@Controller('admin/pqr')
export class AdminPqrController {
  constructor(private readonly pqr: PqrService) {}

  @Get()
  list(
    @CurrentUser() userId: string,
    @Query(new ZodValidationPipe(ListPqrSchema)) query: ListPqrDto,
  ): Promise<{ items: AdminPqrItem[]; total: number }> {
    return this.pqr.list(userId, query);
  }

  @Get(':id')
  detail(
    @CurrentUser() userId: string,
    @Param('id', new ZodValidationPipe(PqrIdSchema)) id: string,
  ): Promise<AdminPqrView> {
    return this.pqr.detail(userId, id);
  }

  @Post(':id/start')
  @HttpCode(200)
  start(
    @CurrentUser() userId: string,
    @Param('id', new ZodValidationPipe(PqrIdSchema)) id: string,
  ): Promise<AdminPqrView> {
    return this.pqr.start(userId, id);
  }

  @Post(':id/answer')
  @HttpCode(200)
  answer(
    @CurrentUser() userId: string,
    @Param('id', new ZodValidationPipe(PqrIdSchema)) id: string,
    @Body(new ZodValidationPipe(AnswerPqrSchema)) dto: AnswerPqrDto,
  ): Promise<{ pqr: AdminPqrView; emailed: boolean }> {
    return this.pqr.answer(userId, id, dto);
  }
}

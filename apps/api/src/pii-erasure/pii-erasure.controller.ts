import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { PiiErasureService } from './pii-erasure.service';
import { PiiErasureAssessmentService } from './pii-erasure-assessment.service';
import type { CreateErasureJobDto } from './pii-erasure.types';

@Controller('pii-erasure')
@UseGuards(AuthGuard, PermissionsGuard)
@RequirePermissions('compliance.manage')
export class PiiErasureController {
  constructor(private readonly piiErasureService: PiiErasureService, private readonly assessment: PiiErasureAssessmentService) {}

  private resolveTenantId(actor: AuthUser): string {
    if (!actor.tenantId) {
      throw new BadRequestException('Actor has no tenantId — cannot perform compliance operations');
    }
    return actor.tenantId;
  }

  @Post('jobs')
  createJob(
    @Body() dto: CreateErasureJobDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.piiErasureService.createJob(this.resolveTenantId(actor), dto, actor);
  }

  @Get('jobs')
  async listJobs(@CurrentUser() actor: AuthUser) {
    return { items: await this.piiErasureService.listJobs(this.resolveTenantId(actor)) };
  }

  @Get('jobs/:id')
  getJob(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.piiErasureService.getJob(this.resolveTenantId(actor), id);
  }

  @Post('jobs/:id/execute')
  @HttpCode(200)
  executeJob(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.piiErasureService.executeJob(this.resolveTenantId(actor), id, actor);
  }

  @Get('jobs/:id/assessment')
  assessJob(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.assessment.assess(this.resolveTenantId(actor), id);
  }
}

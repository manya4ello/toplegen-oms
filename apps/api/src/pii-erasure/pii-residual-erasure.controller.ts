import { Body, Controller, Get, Header, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { PiiResidualErasureService } from './pii-residual-erasure.service';
import { PiiFileErasureService } from './pii-file-erasure.service';

@Controller('pii-erasure/jobs/:jobId/residual')
@UseGuards(AuthGuard, PermissionsGuard)
@RequirePermissions('compliance.manage')
export class PiiResidualErasureController {
  constructor(private readonly service: PiiResidualErasureService, private readonly files: PiiFileErasureService) {}
  @Get('files/candidates/:store') @Header('Cache-Control', 'no-store')
  fileCandidates(@Param('jobId') job: string, @Param('store') store: string, @Query('cursor') cursor: string | undefined, @CurrentUser() actor: AuthUser) {
    return this.files.candidates(job, store, cursor, actor);
  }
  @Get('files/operations/:operationId') @Header('Cache-Control', 'no-store')
  getFiles(@Param('jobId') job: string, @Param('operationId') id: string, @CurrentUser() actor: AuthUser) { return this.files.get(job, id, actor); }
  @Post('files/preview') @Header('Cache-Control', 'no-store')
  previewFiles(@Param('jobId') job: string, @Body() body: unknown, @CurrentUser() actor: AuthUser) { return this.files.preview(job, body, actor); }
  @Post('files/operations/:operationId/confirm') @Header('Cache-Control', 'no-store')
  confirmFiles(@Param('jobId') job: string, @Param('operationId') id: string, @Body() body: unknown, @CurrentUser() actor: AuthUser) { return this.files.confirm(job, id, body, actor); }
  @Post('operations/:operationId/retry-files') @Header('Cache-Control', 'no-store')
  retryFiles(@Param('jobId') job: string, @Param('operationId') id: string, @CurrentUser() actor: AuthUser) { return this.files.retry(job, id, actor); }
  @Get('subject-options/:family') @Header('Cache-Control', 'no-store')
  subjectOptions(@Param('jobId') job: string, @Param('family') family: string, @CurrentUser() actor: AuthUser,
    @Query('q') q = '', @Query('rfqId') rfqId?: string) {
    return this.service.subjectOptions(job, family, q, rfqId, actor);
  }
  @Get('candidates/:family') @Header('Cache-Control', 'no-store')
  candidates(@Param('jobId') job: string, @Param('family') family: string, @Query('cursor') cursor: string | undefined, @CurrentUser() actor: AuthUser) {
    return this.service.candidates(job, family, cursor, actor);
  }
  @Post('review') @Header('Cache-Control', 'no-store')
  review(@Param('jobId') job: string, @Body() body: unknown, @CurrentUser() actor: AuthUser) { return this.service.review(job, body, actor); }
  @Post('preview') @Header('Cache-Control', 'no-store')
  preview(@Param('jobId') job: string, @Body() body: unknown, @CurrentUser() actor: AuthUser) { return this.service.preview(job, body, actor); }
  @Get('operations/:operationId') @Header('Cache-Control', 'no-store')
  get(@Param('jobId') job: string, @Param('operationId') id: string, @CurrentUser() actor: AuthUser) { return this.service.get(job, id, actor); }
  @Post('operations/:operationId/confirm') @Header('Cache-Control', 'no-store')
  confirm(@Param('jobId') job: string, @Param('operationId') id: string, @Body() body: unknown, @CurrentUser() actor: AuthUser) { return this.service.confirm(job, id, body, actor); }
}

import { RetentionReviewCandidatesService, type ReviewEvidenceInput, type ReviewSource } from './retention-review-candidates.service';
import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { RetentionPolicyService } from './retention-policy.service';
import type { ActivateRetentionPolicyDto, CreateRetentionHoldDto, UpsertRetentionPolicyDto } from './retention-policy.types';

@Controller('retention-policy')
@UseGuards(AuthGuard, PermissionsGuard)
@RequirePermissions('compliance.manage')
export class RetentionPolicyController {
  constructor(private readonly retentionPolicyService: RetentionPolicyService, private readonly reviewCandidates: RetentionReviewCandidatesService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.retentionPolicyService.list(user.tenantId ?? 'default');
  }

  @Get('defaults')
  getDefaults() {
    return this.retentionPolicyService.getDefaultSchedule();
  }

  @Get('review-candidates')
  review(@CurrentUser() user: AuthUser, @Query('source') source: ReviewSource, @Query('after') after?: string, @Query('limit') limit?: string) {
    return this.reviewCandidates.preview(user.tenantId ?? '', source, after ?? null, limit === undefined ? 50 : Number(limit));
  }

  @Post('review-evidence')
  reviewEvidence(@CurrentUser() user: AuthUser, @Body() body: ReviewEvidenceInput) {
    return this.reviewCandidates.recordEvidence(user, body);
  }

  @Get('catalog')
  getCatalog() {
    return this.retentionPolicyService.getCatalog();
  }

  @Get('execution')
  getExecution(@CurrentUser() user: AuthUser) {
    return this.retentionPolicyService.getExecutionState(user);
  }

  @Post('preview')
  preview(@CurrentUser() user: AuthUser, @Body() body: { policyVersion: string; reportId?: string }) {
    return this.retentionPolicyService.preview(user, body?.policyVersion, body?.reportId);
  }

  @Get('reports')
  reports(@CurrentUser() user: AuthUser, @Query('after') after?: string, @Query('limit') limit?: string) {
    return this.retentionPolicyService.listReports(user, after, limit);
  }

  @Get('reports/:id')
  report(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.retentionPolicyService.getReport(user, id);
  }

  @Get('holds')
  holds(@CurrentUser() user: AuthUser, @Query('after') after?: string, @Query('limit') limit?: string) {
    return this.retentionPolicyService.listHolds(user, after, limit);
  }

  @Post('holds')
  createHold(@CurrentUser() user: AuthUser, @Body() body: CreateRetentionHoldDto) {
    return this.retentionPolicyService.createHold(user, body);
  }

  @Post('holds/:id/release')
  releaseHold(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: { policyVersion: string; reason: string }) {
    return this.retentionPolicyService.releaseHold(user, id, body?.policyVersion, body?.reason);
  }

  @Post('execution/activate')
  activate(@CurrentUser() user: AuthUser, @Body() body: ActivateRetentionPolicyDto) {
    return this.retentionPolicyService.activate(user, body);
  }

  @Post('execution/pause')
  pause(@CurrentUser() user: AuthUser, @Body() body: { policyVersion: string }) {
    return this.retentionPolicyService.pause(user, body?.policyVersion);
  }

  @Put()
  upsert(
    @CurrentUser() user: AuthUser,
    @Body() body: UpsertRetentionPolicyDto,
  ) {
    return this.retentionPolicyService.upsert(user.tenantId ?? 'default', body);
  }
}

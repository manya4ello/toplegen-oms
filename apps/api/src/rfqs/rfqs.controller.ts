import type { ParticipantsInput } from '../common/transaction-participants';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { RfqsService } from './rfqs.service';
import { IdempotencyService } from '../common/idempotency.service';
import { parsePaginationParams, paginateArray } from '../common/pagination';
import { applySort } from '../common/sort';
import type { RfqParticipantCorrectionCommand } from './rfq-participant-correction';
import type {
  AppendRfqLinesRequest,
  ReviewedRfqIntakeCommand,
  UpdateRfqRequest,
  UpdateRfqStatusRequest,
} from './rfqs.types';

const RFQ_SORT_FIELDS = {
  rfqNo: (r: { rfqNo: string }) => r.rfqNo,
  status: (r: { status: string }) => r.status,
  customer: (r: { requesterCompanyName: string }) => r.requesterCompanyName,
  requesterCompanyName: (r: { requesterCompanyName: string }) =>
    r.requesterCompanyName,
  lines: (r: { linesCount: number }) => r.linesCount,
  owner: (r: { responsibleUser: string }) => r.responsibleUser,
  responsibleUser: (r: { responsibleUser: string }) => r.responsibleUser,
  receivedAt: (r: { receivedAt: string }) => r.receivedAt,
};

@Controller('rfqs')
@UseGuards(AuthGuard, PermissionsGuard)
export class RfqsController {
  constructor(
    private readonly rfqsService: RfqsService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  @Get()
  @RequirePermissions('rfq.read')
  async listRfqs(
    @Query('q') q?: string,
    @Query('status') status?: string,
    @Query('companyId') companyId?: string,
    @Query('sort') sort?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const items = await this.rfqsService.listRfqs(q, status, companyId);
    return paginateArray(
      applySort(items, sort, RFQ_SORT_FIELDS),
      offset,
      limit,
    );
  }

  @Get(':id')
  @RequirePermissions('rfq.read')
  getRfq(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.rfqsService.getRfqWorkspace(id, actor);
  }

  @Patch(':id/participants')
  @RequirePermissions('rfq.write', 'companies.read')
  async updateParticipants(@Param('id') id: string, @Body() body: { expectedVersion: number; participants: ParticipantsInput }, @CurrentUser() actor: AuthUser, @Headers('idempotency-key') key?: string) {
    return (await this.idempotencyService.run({ tenantId: actor.tenantId, userId: actor.id, key: this.requireIdempotencyKey(key), method: 'PATCH', path: `/rfqs/${id}/participants`, requestBody: body }, () => this.rfqsService.updateParticipants(id, body, actor))).response;
  }

  @Get(':id/participant-correction/impact')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions('rfq.read', 'companies.read')
  getParticipantCorrectionImpact(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.rfqsService.getParticipantCorrectionImpact(id, actor);
  }

  @Patch(':id/participant-correction')
  @RequirePermissions('rfq.read', 'rfq.write', 'companies.read')
  correctParticipant(
    @Param('id') id: string,
    @Body() body: RfqParticipantCorrectionCommand,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.rfqsService.correctParticipant(id, body, actor, this.requireIdempotencyKey(key));
  }

  @Get(':id/workspace')
  @RequirePermissions('rfq.read')
  getRfqWorkspace(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.rfqsService.getRfqWorkspace(id, actor);
  }

  @Post()
  @RequirePermissions('rfq.write', 'companies.read')
  async createRfq(
    @Body() body: ReviewedRfqIntakeCommand,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const submissionId = this.requireIdempotencyKey(idempotencyKey);
    const result = await this.idempotencyService.run(
      {
        tenantId: actor.tenantId,
        userId: actor.id,
        key: submissionId,
        method: 'POST',
        path: '/rfqs',
        requestBody: body,
      },
      () =>
        this.rfqsService.confirmReviewedIntake(body, actor, submissionId, {
          sourceType: 'offline',
          sourceChannel: 'internal-api:rfq',
          label: 'Internal API RFQ intake',
        }),
    );
    return result.response;
  }

  @Post('intake/phone')
  @RequirePermissions('rfq.write', 'companies.read')
  async capturePhoneIntake(
    @Body() body: ReviewedRfqIntakeCommand,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const submissionId = this.requireIdempotencyKey(idempotencyKey);
    const result = await this.idempotencyService.run(
      {
        tenantId: actor.tenantId,
        userId: actor.id,
        key: submissionId,
        method: 'POST',
        path: '/rfqs/intake/phone',
        requestBody: body,
      },
      () => this.rfqsService.capturePhoneIntake(body, actor, submissionId),
    );
    return result.response;
  }

  @Patch(':id')
  @RequirePermissions('rfq.write')
  updateRfq(
    @Param('id') id: string,
    @Body() body: UpdateRfqRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.rfqsService.updateRfq(id, body, actor);
  }

  @Post(':id/lines')
  @RequirePermissions('rfq.write')
  async appendRfqLines(
    @Param('id') id: string,
    @Body() body: AppendRfqLinesRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const key = this.requireIdempotencyKey(idempotencyKey);
    const result = await this.idempotencyService.run({
      tenantId: actor.tenantId, userId: actor.id, key,
      method: 'POST', path: `/rfqs/${id}/lines`, requestBody: body,
    }, () => this.rfqsService.appendLines(id, body, actor, key));
    return result.response;
  }

  @Patch(':id/status')
  @RequirePermissions('rfq.write')
  updateRfqStatus(
    @Param('id') id: string,
    @Body() body: UpdateRfqStatusRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.rfqsService.updateStatus(id, body, actor);
  }

  @Post('from-thread/:threadId/preview')
  @RequirePermissions(
    'rfq.write',
    'companies.read',
    'inbox.read',
    'inbox.write',
  )
  previewFromThread(
    @Param('threadId') threadId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.rfqsService.previewThreadIntake(threadId, actor);
  }

  @Post('from-thread/:threadId/confirm')
  @RequirePermissions(
    'rfq.write',
    'companies.read',
    'inbox.read',
    'inbox.write',
  )
  async confirmFromThread(
    @Param('threadId') threadId: string,
    @Body() body: ReviewedRfqIntakeCommand,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const submissionId = this.requireIdempotencyKey(idempotencyKey);
    const result = await this.idempotencyService.run(
      {
        tenantId: actor.tenantId,
        userId: actor.id,
        key: submissionId,
        method: 'POST',
        path: `/rfqs/from-thread/${threadId}/confirm`,
        requestBody: body,
      },
      () => this.rfqsService.confirmThreadIntake(threadId, body, actor),
    );
    return result.response;
  }

  private requireIdempotencyKey(value?: string): string {
    const key = value?.trim();
    if (!key) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key is required for RFQ intake confirmation',
      });
    }
    return key;
  }
}

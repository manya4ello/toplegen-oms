import { SupplierTierVisibilityInterceptor } from '../auth/supplier-tier-visibility';
import {
  Body,
  BadRequestException,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { InboxService } from './inbox.service';
import { InboxWorkMatchService } from './inbox-work-match.service';
import { InboxDraftService } from './inbox-draft.service';
import { InboxEntityLinkService } from './inbox-entity-link.service';
import { InboxSupplierOfferWorkflowService } from './inbox-supplier-offer-workflow.service';
import type {
  AssignThreadRequest,
  DraftReplyRequest,
  LinkCompanyRequest,
  LinkEntityRequest,
  ReplyRequest,
  SetInboxOutcomeRequest,
} from './inbox.types';
import type { EntityRefType } from './inbox-ref-parser';
import { parsePaginationParams, paginateArray } from '../common/pagination';
import type {
  CorrectSupplierOfferRevisionRequest,
  CreateManualSupplierResponseRequest,
  CreateSupplierOfferParseRequest,
  CreateUploadedSupplierResponseRequest,
} from './inbox-supplier-offer.types';
import { UTF8_FILE_NAMES, assertSupplierEvidenceNameAndMime } from '../common/upload-safety';
import {
  cleanupSupplierUploadFiles,
  supplierResponseUploadStorage,
} from './supplier-response-upload.storage';
import { InboxOutcomeService } from './inbox-outcome.service';
import { InboxCleanupService } from './inbox-cleanup.service';

@Controller('inbox/threads')
@UseGuards(AuthGuard, PermissionsGuard)
export class InboxController {
  constructor(
    private readonly inboxService: InboxService,
    private readonly inboxDraftService: InboxDraftService,
    private readonly entityLinkService: InboxEntityLinkService,
    private readonly supplierOfferWorkflow: InboxSupplierOfferWorkflowService,
    private readonly inboxOutcomeService: InboxOutcomeService,
    private readonly workMatches: InboxWorkMatchService,
  ) {}

  @Get()
  @RequirePermissions('inbox.read')
  async listThreads(
    @CurrentUser() actor: AuthUser,
    @Query('q') q?: string,
    @Query('status') status?: string,
    @Query('source') source?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    return paginateArray(
      await this.inboxService.listThreads(actor, q, status, source),
      offset,
      limit,
    );
  }

  @Get('work-match/summary')
  @RequirePermissions('tasks.oversee','inbox.read')
  matchSummary(@Query('from') from?: string,@Query('to') to?: string){return this.workMatches.summary(from,to);}

  @Get('work-match/preview')
  @RequirePermissions('tasks.oversee', 'inbox.read')
  matchPreview(
    @CurrentUser() actor: AuthUser,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('after') after?: string,
  ) {
    return this.workMatches.preview(actor, from, to, after);
  }

  @Post(':id/work-match/undo')
  @RequirePermissions('inbox.read','inbox.write')
  async undoMatch(@Param('id') id:string,@CurrentUser() actor:AuthUser){
    await this.inboxService.requireThreadCapabilities(id,actor,['read','manage']);
    await this.workMatches.undo(id,actor);
    this.inboxService.invalidateCommittedThreadCache(id);
    return {restored:true};
  }

  @Get('metrics')
  @RequirePermissions('inbox.read')
  getThreadMetrics(@CurrentUser() actor: AuthUser) {
    return this.inboxService.getThreadMetrics(actor);
  }

  @Get(':id/workspace')
  @RequirePermissions('inbox.read')
  getThreadWorkspace(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.inboxService.getThreadWorkspace(id, actor);
  }

  @Post(':id/assign')
  @RequirePermissions('inbox.write')
  assignThread(
    @Param('id') id: string,
    @Body() body: AssignThreadRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.inboxService.assignThread(id, body.assignedUser, actor);
  }

  @Post(':id/link-company')
  @RequirePermissions('inbox.write')
  linkCompany(
    @Param('id') id: string,
    @Body() body: LinkCompanyRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.inboxService.linkCompany(id, body.companyId, actor);
  }

  @Patch(':id/archive')
  @RequirePermissions('inbox.write')
  async archiveThread(
    @Param('id') id: string,
    @Body() body: {
      disposition?: 'non_actionable';
      reason?: string;
      expectedVersion?: string;
    },
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const workspace = body.expectedVersion
      ? null
      : await this.inboxService.getThreadWorkspace(id, actor);
    return this.inboxOutcomeService.setOutcome(
      id,
      {
        outcome: 'no_action_required',
        expectedVersion: body.expectedVersion ?? workspace?.thread.version ?? '',
        reason: body.reason,
      },
      actor,
      idempotencyKey ?? `archive-${id}-${body.expectedVersion ?? workspace?.thread.version}`,
    );
  }

  @Post(':id/outcome')
  @RequirePermissions('inbox.write')
  setOutcome(
    @Param('id') id: string,
    @Body() body: SetInboxOutcomeRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.inboxOutcomeService.setOutcome(id, body, actor, idempotencyKey);
  }

  @Get(':id/company-search')
  @RequirePermissions('inbox.read')
  async searchCompanies(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
    @Query('q') q?: string,
  ) {
    await this.inboxService.requireThreadCapability(id, actor, 'read');
    return { items: await this.inboxService.searchCompanies(q ?? '') };
  }

  @Post(':id/reply')
  @RequirePermissions('inbox.write', 'communication.send')
  sendReply(
    @Param('id') id: string,
    @Body() body: ReplyRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.inboxService.sendReply(id, body, actor, idempotencyKey);
  }

  @Post(':id/note')
  @RequirePermissions('inbox.write')
  addNote(
    @Param('id') id: string,
    @Body() body: { text: string },
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.inboxService.sendReply(
      id,
      { text: body.text, kind: 'note' },
      actor,
      idempotencyKey,
    );
  }

  @Post(':id/ai-draft')
  @RequirePermissions('inbox.write', 'ai.use')
  generateDraft(
    @Param('id') id: string,
    @Body() body: DraftReplyRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.inboxDraftService.generateDraft(
      id,
      body.lang ?? 'ru',
      actor,
      body.channel ?? 'email',
    );
  }

  @Post(':id/drafts/:draftId/approve')
  @RequirePermissions('inbox.write', 'communication.approve')
  approveDraft(
    @Param('id') id: string,
    @Param('draftId') draftId: string,
    @Body() body: { expectedRevision: number },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.inboxService.approveCommunicationDraft(
      id,
      draftId,
      body.expectedRevision,
      actor,
    );
  }

  @Patch(':id/drafts/:draftId')
  @RequirePermissions('inbox.write', 'communication.send')
  updateDraft(
    @Param('id') id: string,
    @Param('draftId') draftId: string,
    @Body() body: { expectedRevision: number; text: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.inboxService.updateCommunicationDraft(
      id,
      draftId,
      body.expectedRevision,
      body.text,
      actor,
    );
  }

  @Get(':id/entity-search')
  @RequirePermissions('inbox.read')
  async searchEntities(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
    @Query('type') type: string,
    @Query('q') q: string,
  ) {
    await this.inboxService.requireThreadCapability(id, actor, 'read');
    const items = await this.entityLinkService.search(
      type as EntityRefType,
      q ?? '',
    );
    return { items };
  }

  @Post(':id/link-entity')
  @RequirePermissions('inbox.write')
  async linkEntity(
    @Param('id') id: string,
    @Body() body: LinkEntityRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    await this.inboxService.requireThreadCapabilities(id, actor, [
      'read',
      'manage',
    ]);
    await this.entityLinkService.linkEntity(id, body);
    return this.inboxService.getThreadWorkspace(id, actor);
  }

  @Delete(':id/link-entity')
  @RequirePermissions('inbox.write')
  async unlinkEntity(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    await this.inboxService.requireThreadCapabilities(id, actor, [
      'read',
      'manage',
    ]);
    await this.entityLinkService.unlinkEntity(id);
    return this.inboxService.getThreadWorkspace(id, actor);
  }

  @UseInterceptors(SupplierTierVisibilityInterceptor)
  @Get(':id/supplier-offer-context')
  @RequirePermissions('inbox.read', 'purchase_order.read')
  getSupplierOfferContext(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.supplierOfferWorkflow.getContext(id, actor);
  }

  @UseInterceptors(SupplierTierVisibilityInterceptor)
  @Get(':id/supplier-offer-parses')
  @RequirePermissions('inbox.read', 'purchase_order.read')
  getSupplierOfferParseHistory(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.supplierOfferWorkflow.getParseHistory(id, actor);
  }

  @UseInterceptors(SupplierTierVisibilityInterceptor)
  @Post(':id/supplier-offer-parses')
  @RequirePermissions('inbox.write', 'purchase_order.write')
  createSupplierOfferParse(
    @Param('id') id: string,
    @Body() body: CreateSupplierOfferParseRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.supplierOfferWorkflow.createParse(
      id,
      body,
      actor,
      idempotencyKey,
    );
  }
}

@Controller('inbox/control/cleanup')
@UseGuards(AuthGuard, PermissionsGuard)
export class InboxCleanupController {
  constructor(private readonly cleanup: InboxCleanupService) {}

  @Post('preview')
  @RequirePermissions('tasks.oversee', 'inbox.write')
  preview(
    @Body() body: { before?: string; limit?: number },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.cleanup.preview(body, actor);
  }

  @Post(':runId/apply')
  @RequirePermissions('tasks.oversee', 'inbox.write')
  apply(
    @Param('runId') runId: string,
    @Body() body: { previewToken: string; limit?: number; cursor?: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.cleanup.apply(runId, body, actor);
  }
}

@Controller('supplier-inquiries')
@UseGuards(AuthGuard, PermissionsGuard)
@UseInterceptors(SupplierTierVisibilityInterceptor)
export class SupplierResponseController {
  constructor(
    private readonly supplierOfferWorkflow: InboxSupplierOfferWorkflowService,
  ) {}

  @Post(':id/manual-responses')
  @RequirePermissions('inbox.write', 'purchase_order.write', 'tasks.write')
  createManualResponse(
    @Param('id') id: string,
    @Body() body: CreateManualSupplierResponseRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.supplierOfferWorkflow.createManualResponse(
      id,
      body,
      actor,
      idempotencyKey,
    );
  }

  @Post(':id/uploaded-responses')
  @RequirePermissions('inbox.write', 'purchase_order.write', 'tasks.write')
  @UseInterceptors(
    FilesInterceptor('files', 10, {
      ...UTF8_FILE_NAMES,
      limits: { fileSize: 25 * 1024 * 1024, files: 10 },
      storage: supplierResponseUploadStorage,
    }),
  )
  async createUploadedResponse(
    @Param('id') id: string,
    @UploadedFiles() files: Express.Multer.File[],
    @Body() body: CreateUploadedSupplierResponseRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    if (!files?.length) {
      throw new BadRequestException(
        'At least one supplier response file is required',
      );
    }
    try {
      files.forEach(assertSupplierEvidenceNameAndMime);
      return await this.supplierOfferWorkflow.createUploadedResponse(
        id,
        body,
        files,
        actor,
        idempotencyKey,
      );
    } finally {
      await cleanupSupplierUploadFiles(files);
    }
  }
}

@Controller('supplier-offer-revisions')
@UseGuards(AuthGuard, PermissionsGuard)
@UseInterceptors(SupplierTierVisibilityInterceptor)
export class SupplierOfferRevisionController {
  constructor(
    private readonly supplierOfferWorkflow: InboxSupplierOfferWorkflowService,
  ) {}

  @Patch(':id')
  @RequirePermissions('inbox.write', 'purchase_order.write')
  correctRevision(
    @Param('id') id: string,
    @Body() body: CorrectSupplierOfferRevisionRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.supplierOfferWorkflow.correctRevision(
      id,
      body,
      actor,
      idempotencyKey,
    );
  }

  @Post(':id/review')
  @RequirePermissions('inbox.write', 'purchase_order.write')
  reviewRevision(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.supplierOfferWorkflow.reviewRevision(id, actor, idempotencyKey);
  }
}

import { Controller, Get, Headers, Param, Post, Query, Body, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import type { AuthUser } from '../auth/auth.types';
import { paginateArray, parsePaginationParams } from '../common/pagination';
import { InboxOutcomeService } from '../inbox/inbox-outcome.service';
import { InboxService } from '../inbox/inbox.service';
import type { SetInboxOutcomeRequest } from '../inbox/inbox.types';
import { Throttle } from '@nestjs/throttler';
import { InboxExtractionActionsService } from '../inbox/inbox-extraction-actions.service';
import { parseExtractionActionPrepare, parseExtractionActionLookup, parseExtractionActionConfirm } from '../inbox/extraction/inbox-extraction-actions.contract';
import { InboxExtractionService } from '../inbox/inbox-extraction.service';
import { parseExtractionRequest } from '../inbox/extraction/inbox-extraction-evidence';
import { InboxExtractionReviewService } from '../inbox/inbox-extraction-review.service';
import { parseReviewCommand, parseReviewQuery } from '../inbox/extraction/inbox-extraction-review-contract';

@Controller('api/v1/inbox')
@UseGuards(AuthGuard, PermissionsGuard)
export class PublicInboxController {
  constructor(
    private readonly inbox: InboxService,
    private readonly outcomes: InboxOutcomeService,
    private readonly extraction: InboxExtractionService,
    private readonly review: InboxExtractionReviewService,
    private readonly actions: InboxExtractionActionsService,
  ) {}

  @Post(':threadId/messages/:messageId/extraction/actions/prepare')
  @RequirePermissions('inbox.read', 'products.read', 'inbox.write')
  prepare(
    @Param('threadId') threadId: string,
    @Param('messageId') messageId: string,
    @CurrentUser() actor: AuthUser,
    @Body() body: unknown,
  ) {
    return this.actions.prepare(threadId, messageId, actor, parseExtractionActionPrepare(body));
  }

  @Get(':threadId/messages/:messageId/extraction/actions')
  @RequirePermissions('inbox.read', 'products.read')
  lookup(
    @Param('threadId') threadId: string,
    @Param('messageId') messageId: string,
    @CurrentUser() actor: AuthUser,
    @Query() query: unknown,
  ) {
    return this.actions.lookup(threadId, messageId, actor, parseExtractionActionLookup(query));
  }

  @Post(':threadId/messages/:messageId/extraction/actions/confirm')
  @RequirePermissions('inbox.read', 'products.read', 'inbox.write')
  confirm(
    @Param('threadId') threadId: string,
    @Param('messageId') messageId: string,
    @CurrentUser() actor: AuthUser,
    @Body() body: unknown,
  ) {
    return this.actions.confirm(threadId, messageId, actor, parseExtractionActionConfirm(body));
  }

  @Get()
  @RequirePermissions('inbox.read')
  async list(
    @CurrentUser() actor: AuthUser,
    @Query('q') q?: string,
    @Query('status') status?: string,
    @Query('source') source?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    return paginateArray(await this.inbox.listThreads(actor, q, status, source), offset, limit);
  }

  @Get(':id')
  @RequirePermissions('inbox.read')
  get(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.inbox.getThreadWorkspace(id, actor);
  }

  @Get(':threadId/messages/:messageId/extraction')
  @RequirePermissions('inbox.read', 'products.read')
  getExtraction(
    @Param('threadId') threadId: string,
    @Param('messageId') messageId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.extraction.getExtraction(threadId, messageId, actor);
  }

  @Get(':threadId/messages/:messageId/extraction/review')
  @RequirePermissions('inbox.read', 'products.read')
  getReview(
    @Param('threadId') threadId: string,
    @Param('messageId') messageId: string,
    @CurrentUser() actor: AuthUser,
    @Query() query: unknown,
  ) {
    parseReviewQuery(query);
    return this.review.getReview(threadId, messageId, actor, query);
  }

  @Post(':threadId/messages/:messageId/extraction/review')
  @RequirePermissions('inbox.read', 'products.read', 'inbox.write')
  updateReview(
    @Body() body: unknown,
    @Param('threadId') threadId: string,
    @Param('messageId') messageId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.review.updateReview(threadId, messageId, actor, parseReviewCommand(body));
  }

  @Post(':threadId/messages/:messageId/extraction')
  @RequirePermissions('inbox.write', 'ai.use', 'products.read')
  @Throttle({ default: { limit: 10, ttl: 600_000 } })
  extractMessage(
    @Body() body: unknown,
    @Param('threadId') threadId: string,
    @Param('messageId') messageId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.extraction.extractMessage(
      threadId, messageId, actor, parseExtractionRequest(body),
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
    return this.outcomes.setOutcome(id, body, actor, idempotencyKey);
  }
}

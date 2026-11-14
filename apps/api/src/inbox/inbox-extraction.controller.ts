import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { InboxExtractionService } from './inbox-extraction.service';
import { parseExtractionRequest } from './extraction/inbox-extraction-evidence';
import { InboxExtractionReviewService } from './inbox-extraction-review.service';
import {
  parseReviewCommand,
  parseReviewQuery,
} from './extraction/inbox-extraction-review-contract';

@Controller('inbox/threads')
@UseGuards(AuthGuard, PermissionsGuard)
export class InboxExtractionController {
  constructor(
    private readonly extraction: InboxExtractionService,
    private readonly review: InboxExtractionReviewService,
  ) {}

  @Get(':threadId/messages/:messageId/extraction/review')
  @RequirePermissions('inbox.read', 'products.read')
  getReview(
    @Param('threadId') threadId: string,
    @Param('messageId') messageId: string,
    @CurrentUser() actor: AuthUser,
    @Query() query: unknown,
  ) {
    // Service performs the same parser for non-controller callers.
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
    return this.review.updateReview(
      threadId,
      messageId,
      actor,
      parseReviewCommand(body),
    );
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
      threadId,
      messageId,
      actor,
      parseExtractionRequest(body),
    );
  }
}

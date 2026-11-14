import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { InboxExtractionActionsService } from './inbox-extraction-actions.service';
import {
  parseExtractionActionPrepare,
  parseExtractionActionLookup,
  parseExtractionActionConfirm,
} from './extraction/inbox-extraction-actions.contract';

@Controller('inbox/threads/:threadId/messages/:messageId/extraction/actions')
@UseGuards(AuthGuard, PermissionsGuard)
export class InboxExtractionActionsController {
  constructor(private readonly actions: InboxExtractionActionsService) {}

  @Post('prepare')
  @RequirePermissions('inbox.read', 'products.read', 'inbox.write')
  prepare(
    @Param('threadId') threadId: string,
    @Param('messageId') messageId: string,
    @CurrentUser() actor: AuthUser,
    @Body() body: unknown,
  ) {
    return this.actions.prepare(threadId, messageId, actor, parseExtractionActionPrepare(body));
  }

  @Get()
  @RequirePermissions('inbox.read', 'products.read')
  lookup(
    @Param('threadId') threadId: string,
    @Param('messageId') messageId: string,
    @CurrentUser() actor: AuthUser,
    @Query() query: unknown,
  ) {
    return this.actions.lookup(threadId, messageId, actor, parseExtractionActionLookup(query));
  }

  @Post('confirm')
  @RequirePermissions('inbox.read', 'products.read', 'inbox.write')
  confirm(
    @Param('threadId') threadId: string,
    @Param('messageId') messageId: string,
    @CurrentUser() actor: AuthUser,
    @Body() body: unknown,
  ) {
    return this.actions.confirm(threadId, messageId, actor, parseExtractionActionConfirm(body));
  }
}

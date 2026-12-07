import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { RequirePermissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { InboxExtractionQueueService } from './extraction/inbox-extraction-queue.service';

@Controller('inbox/extraction-automation')
@UseGuards(AuthGuard, PermissionsGuard)
export class InboxExtractionAutomationController {
  constructor(private readonly queue: InboxExtractionQueueService) {}

  @Post('bulk')
  @RequirePermissions('inbox.read', 'inbox.write', 'ai.use', 'products.read')
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  bulk(@CurrentUser() actor: AuthUser, @Body() body: unknown) {
    return this.queue.enqueueBulk(actor, body);
  }

  @Get('threads/:threadId/messages/:messageId')
  @RequirePermissions('inbox.read', 'products.read')
  receipt(
    @CurrentUser() actor: AuthUser,
    @Param('threadId') threadId: string,
    @Param('messageId') messageId: string,
  ) {
    return this.queue.receipt(actor, threadId, messageId);
  }

  @Get('policy')
  @RequirePermissions('settings.manage')
  policy(@CurrentUser() actor: AuthUser) {
    return this.queue.policy(actor);
  }

  @Put('policy')
  @RequirePermissions('settings.manage')
  configure(@CurrentUser() actor: AuthUser, @Body() body: unknown) {
    return this.queue.configure(actor, body);
  }

  @Post('pause')
  @RequirePermissions('settings.manage')
  pause(@CurrentUser() actor: AuthUser) {
    return this.queue.pause(actor);
  }
}

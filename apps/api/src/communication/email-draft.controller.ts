import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { EmailDraftService } from './email-draft.service';
@Controller('communication')
@UseGuards(AuthGuard, PermissionsGuard)
export class EmailDraftController {
  constructor(private readonly drafts: EmailDraftService) {}
  @Post('ai-email-draft')
  @RequirePermissions('ai.use', 'inbox.write', 'communication.send')
  generate(@Body() body: unknown, @CurrentUser() actor: AuthUser) { return this.drafts.generate(body, actor); }
}

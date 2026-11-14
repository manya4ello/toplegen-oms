import { Body, Controller, Get, Headers, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import type { AuthUser } from '../auth/auth.types';
import { CommunicationPolicyService } from './communication-policy.service';
import { CommunicationService } from './communication.service';
import type {
  CommunicationPolicyInput,
  ComposeOperationalEmailInput,
} from './communication.types';

@Controller('communication')
@UseGuards(AuthGuard, PermissionsGuard)
export class CommunicationController {
  constructor(
    private readonly policies: CommunicationPolicyService,
    private readonly communication: CommunicationService,
  ) {}

  @Get('policies')
  @RequirePermissions('settings.read')
  async listPolicies() {
    return { items: await this.policies.list() };
  }

  @Put('policies')
  @RequirePermissions('settings.manage')
  upsertPolicy(
    @Body() body: CommunicationPolicyInput,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.policies.upsert(body, actor);
  }

  @Get('email-identities')
  @RequirePermissions('communication.send')
  listEmailIdentities(@CurrentUser() actor: AuthUser) {
    return this.communication.listEmailIdentities(actor).then((items) => ({ items }));
  }

  @Post('compose-email')
  @RequirePermissions('inbox.write', 'communication.send')
  composeOperationalEmail(
    @Body() body: ComposeOperationalEmailInput,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.communication.composeOperationalEmail(body, actor, idempotencyKey);
  }

  @Patch('transports/:id/disable')
  @RequirePermissions('settings.manage')
  disableTransport(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.communication.disableTransport(id, actor);
  }
}

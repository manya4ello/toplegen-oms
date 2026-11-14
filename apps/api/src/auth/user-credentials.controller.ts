import { Controller, Delete, Get, Param, UseGuards } from '@nestjs/common';
import { AuthGuard } from './auth.guard';
import { PermissionsGuard } from './permissions.guard';
import { RequirePermissions } from './permissions.decorator';
import { CurrentUser } from './current-user.decorator';
import type { AuthUser } from './auth.types';
import { UserCredentialsService } from './user-credentials.service';

@Controller('users')
@UseGuards(AuthGuard, PermissionsGuard)
@RequirePermissions('users.manage')
export class UserCredentialsController {
  constructor(private readonly credentials: UserCredentialsService) {}

  @Get(':id/credentials')
  list(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.credentials.list(id, actor);
  }

  @Delete(':id/credentials/personal-tokens/:credentialId')
  revokePersonalToken(@Param('id') id: string, @Param('credentialId') credentialId: string, @CurrentUser() actor: AuthUser) {
    return this.credentials.revoke(id, 'personal-tokens', credentialId, actor);
  }

  @Delete(':id/credentials/mcp-connections/:credentialId')
  revokeMcpConnection(@Param('id') id: string, @Param('credentialId') credentialId: string, @CurrentUser() actor: AuthUser) {
    return this.credentials.revoke(id, 'mcp-connections', credentialId, actor);
  }
}

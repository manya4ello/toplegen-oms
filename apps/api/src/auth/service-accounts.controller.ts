import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthenticatedRequest } from './auth.guard';
import { CurrentUser } from './current-user.decorator';
import { PermissionsGuard } from './permissions.guard';
import { RequirePermissions } from './permissions.decorator';
import type { CreateApiTokenRequest } from './api-token.types';
import type { AuthUser } from './auth.types';
import { isHumanPrincipal } from './auth.types';
import { ServiceAccountsService } from './service-accounts.service';
import type { CreateServiceAccountRequest } from './service-accounts.types';

/** A token is issued only from an administrator's own browser session. */
@Controller('service-accounts')
@UseGuards(AuthGuard, PermissionsGuard)
export class ServiceAccountsController {
  constructor(private readonly serviceAccounts: ServiceAccountsService) {}

  @Get()
  @RequirePermissions('users.manage')
  list(@CurrentUser() actor: AuthUser, @Req() request: AuthenticatedRequest) {
    this.requireAdministratorSession(actor, request);
    return this.serviceAccounts.list(actor);
  }

  @Post()
  @HttpCode(200)
  @RequirePermissions('users.manage')
  create(
    @CurrentUser() actor: AuthUser,
    @Body() body: CreateServiceAccountRequest,
    @Req() request: AuthenticatedRequest,
  ) {
    this.requireAdministratorSession(actor, request);
    return this.serviceAccounts.create(actor, body);
  }

  @Post(':id/active')
  @HttpCode(200)
  @RequirePermissions('users.manage')
  setActive(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body() body: { isActive: boolean },
    @Req() request: AuthenticatedRequest,
  ) {
    this.requireAdministratorSession(actor, request);
    return this.serviceAccounts.setActive(actor, id, body?.isActive);
  }

  @Post(':id/tokens')
  @HttpCode(200)
  @RequirePermissions('users.manage')
  issueToken(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body() body: CreateApiTokenRequest,
    @Req() request: AuthenticatedRequest,
  ) {
    this.requireAdministratorSession(actor, request);
    return this.serviceAccounts.issueToken(actor, id, body, request.authContext);
  }

  @Post(':id/tokens/:tokenId/rotate')
  @HttpCode(200)
  @RequirePermissions('users.manage')
  rotateToken(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Param('tokenId') tokenId: string,
    @Req() request: AuthenticatedRequest,
  ) {
    this.requireAdministratorSession(actor, request);
    return this.serviceAccounts.rotateToken(actor, id, tokenId, request.authContext);
  }

  @Delete(':id/tokens/:tokenId')
  @RequirePermissions('users.manage')
  revokeToken(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Param('tokenId') tokenId: string,
    @Req() request: AuthenticatedRequest,
  ) {
    this.requireAdministratorSession(actor, request);
    return this.serviceAccounts.revokeToken(actor, id, tokenId);
  }

  private requireAdministratorSession(
    actor: AuthUser,
    request: AuthenticatedRequest,
  ): void {
    if (
      request.authContext?.source !== 'session' ||
      !isHumanPrincipal(actor.principalType)
    ) {
      throw new ForbiddenException({
        message:
          'Only an administrator browser session can manage service accounts',
        code: 'API_TOKEN_CHAINING_FORBIDDEN',
      });
    }
  }
}

import { Body, Controller, Get, Headers, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from './auth.guard';
import { PermissionsGuard } from './permissions.guard';
import { RequirePermissions } from './permissions.decorator';
import { CurrentUser } from './current-user.decorator';
import type { AuthUser } from './auth.types';
import { AuthIdentityService } from './auth-identity.service';
import { SkipTenantGuard } from '../common/tenant.guard';
import { RequireClientIp } from '../security/client-ip';

@Controller('users')
@UseGuards(AuthGuard, PermissionsGuard)
@RequirePermissions('users.manage')
export class AuthIdentityAdminController {
  constructor(private readonly identities: AuthIdentityService) {}
  @Get(':id/identity')
  status(@Param('id') id: string, @CurrentUser() actor: AuthUser, @Headers('idempotency-key') key?: string, @Query('kind') kind?: string) {
    return this.identities.status(id, actor, key, kind);
  }
  @Patch(':id/identity/login')
  login(@Param('id') id: string, @CurrentUser() actor: AuthUser, @Body() body: unknown, @Headers('idempotency-key') key?: string) {
    return this.identities.change(id, 'login_change', body, key, actor);
  }
  @Post(':id/identity/email')
  email(@Param('id') id: string, @CurrentUser() actor: AuthUser, @Body() body: unknown, @Headers('idempotency-key') key?: string) {
    return this.identities.change(id, 'email_request', body, key, actor);
  }
  @Post(':id/identity/email/cancel')
  cancel(@Param('id') id: string, @CurrentUser() actor: AuthUser, @Body() body: unknown, @Headers('idempotency-key') key?: string) {
    return this.identities.change(id, 'email_cancel', body, key, actor);
  }
}

@Controller('auth/identity')
@SkipTenantGuard()
export class AuthIdentityConfirmationController {
  constructor(private readonly identities: AuthIdentityService) {}
  @Post('confirm-email')
  @RequireClientIp()
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  confirm(@Body() body: unknown) { return this.identities.confirm(body); }
}

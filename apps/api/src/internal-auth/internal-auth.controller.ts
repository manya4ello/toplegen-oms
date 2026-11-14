import { Body, Controller, Get, Optional, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { InternalAuthService } from './internal-auth.service';
import { InternalAuthGuard } from './internal-auth.guard';
import { CurrentInternalUser } from './current-internal-user.decorator';
import type { InternalLoginRequest, InternalStaffUser } from './internal-auth.types';
import { HelpService } from '../help/help.service';
import type { HelpAskRequest } from '../help/help.types';
import { SkipTenantGuard } from '../common/tenant.guard';
import { DeploymentProfileService } from '../common/deployment-profile.service';

@Controller('internal-auth')
@SkipTenantGuard()
export class InternalAuthController {
  constructor(
    private readonly internalAuthService: InternalAuthService,
    private readonly helpService: HelpService,
    @Optional()
    private readonly deploymentProfile: DeploymentProfileService =
      new DeploymentProfileService(),
  ) {}

  // 5 attempts per minute per IP — prevents brute-force.
  // Per-identifier account lockout is enforced in InternalAuthService.login (FEAT-089).
  @Post('login')
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  login(@Body() body: InternalLoginRequest, @Req() req: Request) {
    this.deploymentProfile.assertInternalPlatformAvailable();
    return this.internalAuthService.login(body, {
      ip: req.ip ?? null,
      userAgent: req.headers['user-agent'] ?? null,
    });
  }

  @Get('me')
  @UseGuards(InternalAuthGuard)
  getMe(@CurrentInternalUser() user: InternalStaffUser) {
    return { user };
  }

  @Patch('profile')
  @UseGuards(InternalAuthGuard)
  updateProfile(
    @CurrentInternalUser() user: InternalStaffUser,
    @Body() body: { displayName?: string },
  ) {
    return this.internalAuthService.updateProfile(user.id, body);
  }

  @Post('help/ask')
  @UseGuards(InternalAuthGuard)
  helpAsk(@Body() body: HelpAskRequest) {
    return this.helpService.ask(body);
  }

  @Post('change-password')
  @UseGuards(InternalAuthGuard)
  changePassword(
    @CurrentInternalUser() user: InternalStaffUser,
    @Body() body: { currentPassword: string; newPassword: string },
  ) {
    return this.internalAuthService.changePassword(user.id, body);
  }

  @Post('forgot-password')
  @Throttle({ default: { ttl: 60_000, limit: 3 } })
  async forgotPassword(@Body() body: { email: string }) {
    this.deploymentProfile.assertInternalPlatformAvailable();
    await this.internalAuthService.requestPasswordReset(body.email ?? '');
    return { ok: true };
  }

  @Post('reset-password')
  @Throttle({ default: { ttl: 60_000, limit: 3 } })
  resetPassword(@Body() body: { token: string; newPassword: string }) {
    this.deploymentProfile.assertInternalPlatformAvailable();
    return this.internalAuthService.resetPassword(body.token ?? '', body.newPassword ?? '');
  }
}

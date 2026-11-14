import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { ClaimCodeService } from './claim-code.service';
import { CurrentUser } from './current-user.decorator';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import type { AuthUser, LoginRequest } from './auth.types';
import type { RegisterRequest } from '../tenants/tenants.types';
import { SkipTenantGuard } from '../common/tenant.guard';
import { CaptchaGuard } from '../security/captcha.guard';
import { RequireClientIp, resolveClientIp } from '../security/client-ip';

@Controller('auth')
@SkipTenantGuard()
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly claimCodeService: ClaimCodeService,
  ) {}

  // 5 attempts per minute per IP — prevents brute-force.
  // Per-identifier account lockout is enforced in AuthService.login (FEAT-089).
  @Post('login')
  @RequireClientIp()
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  login(@Body() body: LoginRequest, @Req() req: Request) {
    return this.authService.login(body, {
      ip: resolveClientIp(req, true),
      userAgent: req.headers['user-agent'] ?? null,
    });
  }

  // 3 registrations per minute per IP + Cloudflare Turnstile (FEAT-089).
  // CaptchaGuard is a no-op when TURNSTILE_SECRET_KEY is unset, so this
  // route still works in dev and CI without provisioning.
  @Post('register')
  @RequireClientIp()
  @Throttle({ default: { ttl: 60_000, limit: 3 } })
  @UseGuards(CaptchaGuard)
  register(@Body() body: RegisterRequest) {
    return this.authService.register(body);
  }

  // BUG-207: a session in active use is extended without a password. The guard
  // is intentionally not used here — renewSession verifies the token and
  // revalidates the actor itself, and must be able to answer 401 for a session
  // that is past its absolute deadline rather than for a missing one.
  @Post('session/refresh')
  async refreshSession(@Req() req: Request) {
    const header = (req.headers as Record<string, string | undefined>)
      .authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing bearer token');
    }
    return this.authService.renewSession(header.slice('Bearer '.length).trim());
  }

  @Get('me')
  @UseGuards(AuthGuard)
  getMe(@CurrentUser() user: AuthUser) {
    return { user };
  }

  // Exchange a one-time claim code (issued by /auth/register) for a session
  // token. Single-use, 60-second TTL — see ClaimCodeService.
  @Post('claim/:code')
  @RequireClientIp()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  claim(@Param('code') code: string) {
    return { token: this.claimCodeService.consume(code) };
  }

  // 3 requests per minute per IP — rate-limited to prevent abuse, plus
  // Turnstile CAPTCHA (FEAT-089) so the brute-force protection holds even
  // against a botnet rotating IPs.
  @Post('forgot-password')
  @RequireClientIp()
  @Throttle({ default: { ttl: 60_000, limit: 3 } })
  @UseGuards(CaptchaGuard)
  async forgotPassword(@Body() body: { email: string }) {
    await this.authService.requestPasswordReset(body.email ?? '');
    return { ok: true };
  }

  // 3 attempts per minute per IP
  @Post('reset-password')
  @RequireClientIp()
  @Throttle({ default: { ttl: 60_000, limit: 3 } })
  resetPassword(
    @Body()
    body: {
      token: string;
      newPassword: string;
      requestLoginRecovery?: boolean;
    },
  ) {
    return this.authService.resetPassword(
      body.token ?? '',
      body.newPassword ?? '',
      body.requestLoginRecovery === true,
    );
  }
}

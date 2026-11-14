import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { TurnstileService } from './turnstile.service';
import { resolveClientIp } from './client-ip';

/**
 * Gate a route on a valid Cloudflare Turnstile token (FEAT-089).
 *
 * Reads the token from `body.captchaToken` first, then `x-captcha-token`
 * header for clients that prefer keeping it out of the JSON payload.
 * Delegates the verify decision to TurnstileService — when the secret is
 * unset the service returns `true` for everything and this guard becomes
 * a no-op.
 */
@Injectable()
export class CaptchaGuard implements CanActivate {
  constructor(private readonly turnstile: TurnstileService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const tokenFromBody =
      req.body && typeof (req.body as { captchaToken?: unknown }).captchaToken === 'string'
        ? ((req.body as { captchaToken?: string }).captchaToken ?? null)
        : null;
    const tokenFromHeader =
      typeof req.headers['x-captcha-token'] === 'string'
        ? (req.headers['x-captcha-token'] as string)
        : null;
    const token = tokenFromBody ?? tokenFromHeader;
    const ok = await this.turnstile.verify(token, resolveClientIp(req));
    if (!ok) throw new ForbiddenException('Captcha verification failed');
    return true;
  }
}

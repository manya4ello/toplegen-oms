import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { ThrottlerLimitDetail } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { REQUIRE_CLIENT_IP, resolveClientIp } from './client-ip';

export const SOURCE_THROTTLE_HEADER = 'X-Auth-Source-Throttled';

@Injectable()
export class ClientIpThrottlerGuard extends ThrottlerGuard {
  override async canActivate(context: ExecutionContext): Promise<boolean> {
    // Validate even when a throttler is skipped; identity is a separate requirement.
    if (this.reflector.getAllAndOverride<boolean>(REQUIRE_CLIENT_IP, [
      context.getHandler(), context.getClass(),
    ])) {
      resolveClientIp(context.switchToHttp().getRequest<Request>(), true);
    }
    return super.canActivate(context);
  }

  protected override async getTracker(req: Request): Promise<string> {
    return resolveClientIp(req) ?? 'unknown-socket';
  }

  protected override async throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    // Set only on this guard's own pre-controller rejection, never on generic 429s.
    context.switchToHttp().getResponse<Response>().setHeader(SOURCE_THROTTLE_HEADER, '1');
    return super.throwThrottlingException(context, detail);
  }
}

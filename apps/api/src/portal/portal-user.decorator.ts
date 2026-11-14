import { createParamDecorator, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import type { PortalRequest } from './portal-auth.guard';
import type { PortalPrincipal } from './portal-auth.service';

export const PortalUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): PortalPrincipal => {
    const request = ctx.switchToHttp().getRequest<PortalRequest>();
    if (!request.portalUser) throw new UnauthorizedException('Portal authentication required');
    return request.portalUser;
  },
);

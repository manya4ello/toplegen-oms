import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { InternalAuthenticatedRequest } from './internal-auth.guard';

export const CurrentInternalUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) => {
    const req = ctx.switchToHttp().getRequest<InternalAuthenticatedRequest>();
    return req.internalUser;
  },
);

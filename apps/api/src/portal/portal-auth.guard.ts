import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Request } from 'express';
import { PortalAuthService, PortalPrincipal } from './portal-auth.service';
import type { PortalApiTokenAuthContext } from './portal-api-token.types';

export interface PortalRequest extends Request {
  portalUser?: PortalPrincipal;
  portalAuthContext?: PortalApiTokenAuthContext;
}

@Injectable()
export class PortalAuthGuard implements CanActivate {
  constructor(private readonly portalAuth: PortalAuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<PortalRequest>();
    const authHeader = request.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing portal token');
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const result = await this.portalAuth.authenticateBearerToken(token);
    request.portalUser = result.principal;
    request.portalAuthContext = result.auth;
    return true;
  }
}

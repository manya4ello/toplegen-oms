import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Request } from 'express';
import { RequestAuthContext, RequestContextService } from '../common/request-context.service';
import { AuthService } from './auth.service';
import { AuthUser } from './auth.types';
import { SERVICE_PRINCIPAL_ALLOWED_KEY } from './service-principal.decorator';

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
  authContext?: RequestAuthContext;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly authService: AuthService,
    private readonly requestContext: RequestContextService,
  ) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authHeader = request.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing bearer token');
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const result = await this.authService.authenticateBearerToken(token);
    request.user = result.user;
    const boundAuth = { ...result.auth, actorUserId: result.user.id };
    request.authContext = boundAuth;
    this.requestContext.setAuth(boundAuth);

    if (result.user.principalType === 'service') {
      this.assertServicePrincipalRoute(context);
    }

    return true;
  }

  /** Default deny, reads included: a permission alone never opens a route to a service account. */
  private assertServicePrincipalRoute(context: ExecutionContext): void {
    const allowed = Reflect.getMetadata(
      SERVICE_PRINCIPAL_ALLOWED_KEY,
      context.getHandler(),
    ) as boolean | undefined;
    if (allowed === true) return;
    throw new ForbiddenException({
      message: 'This route is not available to service accounts',
      code: 'SERVICE_PRINCIPAL_ROUTE_FORBIDDEN',
    });
  }
}

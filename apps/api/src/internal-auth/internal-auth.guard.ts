import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Request } from 'express';
import { InternalAuthService } from './internal-auth.service';
import type { InternalStaffUser } from './internal-auth.types';
import { DeploymentProfileService } from '../common/deployment-profile.service';

export interface InternalAuthenticatedRequest extends Request {
  internalUser?: InternalStaffUser;
}

@Injectable()
export class InternalAuthGuard implements CanActivate {
  constructor(
    private readonly internalAuthService: InternalAuthService,
    @Optional()
    private readonly deploymentProfile: DeploymentProfileService =
      new DeploymentProfileService(),
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    this.deploymentProfile.assertInternalPlatformAvailable();
    const request = context.switchToHttp().getRequest<InternalAuthenticatedRequest>();
    const authHeader = request.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing bearer token');
    }

    const token = authHeader.slice('Bearer '.length).trim();
    request.internalUser = await this.internalAuthService.getCurrentStaff(token);

    return true;
  }
}

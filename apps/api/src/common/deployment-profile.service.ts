import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import {
  DeploymentProfile,
  readDeploymentProfile,
} from './deployment-profile';
import type { DeploymentEnvironment } from './deployment-profile';

export const DEPLOYMENT_ENVIRONMENT = Symbol('DEPLOYMENT_ENVIRONMENT');

@Injectable()
export class DeploymentProfileService {
  readonly profile: DeploymentProfile;
  private resolvedTenantId: string | null = null;

  constructor(
    @Optional()
    @Inject(DEPLOYMENT_ENVIRONMENT)
    private readonly environment: DeploymentEnvironment = process.env,
  ) {
    this.profile = readDeploymentProfile(environment);
  }

  get isSingleCompany(): boolean {
    return this.profile.kind === 'single_company';
  }

  get selectedTenantId(): string | null {
    return this.resolvedTenantId;
  }

  selectTenant(tenantId: string): void {
    if (!this.isSingleCompany) return;
    if (this.resolvedTenantId && this.resolvedTenantId !== tenantId) {
      throw new Error(
        `Single-company tenant is already resolved as ${this.resolvedTenantId}; refusing to switch to ${tenantId}`,
      );
    }
    this.resolvedTenantId = tenantId;
  }

  env(key: string): string | undefined {
    return this.environment[key]?.trim() || undefined;
  }

  assertPublicRegistrationAvailable(): void {
    if (this.isSingleCompany) {
      throw new NotFoundException(
        'Public registration is unavailable for a single-company deployment. Ask the company administrator for an invitation.',
      );
    }
  }

  assertTenantCreationAvailable(): void {
    if (this.isSingleCompany) {
      throw new BadRequestException(
        'Creating another organization is disabled for a single-company deployment.',
      );
    }
  }

  assertInternalPlatformAvailable(): void {
    if (this.isSingleCompany) {
      throw new NotFoundException(
        'The cross-customer platform administration surface is disabled for a single-company deployment.',
      );
    }
  }

  assertTenantAllowed(tenantId: string | null | undefined): void {
    if (!this.isSingleCompany) return;
    if (!this.resolvedTenantId) {
      throw new Error('Single-company tenant has not been resolved at startup');
    }
    if (tenantId !== this.resolvedTenantId) {
      throw new UnauthorizedException(
        'Credentials do not belong to this single-company deployment.',
      );
    }
  }
}

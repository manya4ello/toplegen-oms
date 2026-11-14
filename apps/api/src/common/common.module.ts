import { Global, Module } from '@nestjs/common';
import { ApiExceptionFilter } from './api-exception.filter';
import { IdempotencyService } from './idempotency.service';
import { RequestContextService } from './request-context.service';
import { TenantContextService } from './tenant-context.service';
import { DeploymentProfileService } from './deployment-profile.service';

@Global()
@Module({
  providers: [
    TenantContextService,
    RequestContextService,
    IdempotencyService,
    ApiExceptionFilter,
    DeploymentProfileService,
  ],
  exports: [
    TenantContextService,
    RequestContextService,
    IdempotencyService,
    ApiExceptionFilter,
    DeploymentProfileService,
  ],
})
export class CommonModule {}

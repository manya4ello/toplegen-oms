import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import {
  tenantGuardGlobalEnabled,
  wrapPrismaServiceWithTenantGuard,
} from './tenant-guard.proxy';
import { TenantGuardSmokeGate } from './tenant-guard-smoke.gate';

@Global()
@Module({
  providers: [
    {
      // BUG-131/U2: with TENANT_GUARD_GLOBAL=true every injection of
      // PrismaService receives the tenant-guard proxy (model delegates +
      // $transaction routed through the $tenant extension). Lifecycle hooks
      // (onApplicationShutdown) and custom members stay on the base instance;
      // TenantGuardSmokeGate verifies the chain at boot.
      provide: PrismaService,
      inject: [{ token: TenantContextService, optional: true }],
      useFactory: (tenantContext?: TenantContextService) => {
        const service = new PrismaService(tenantContext);
        return tenantGuardGlobalEnabled()
          ? wrapPrismaServiceWithTenantGuard(service)
          : service;
      },
    },
    TenantGuardSmokeGate,
  ],
  exports: [PrismaService],
})
export class DatabaseModule {}

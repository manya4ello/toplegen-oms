import { Test, TestingModule } from '@nestjs/testing';
import { CommonModule } from '../common/common.module';
import { TenantContextService } from '../common/tenant-context.service';
import { DatabaseModule } from './database.module';
import { PrismaService } from './prisma.service';

describe('DatabaseModule tenant-guard wiring', () => {
  const originalFlag = process.env.TENANT_GUARD_GLOBAL;
  let module: TestingModule;

  beforeAll(async () => {
    process.env.TENANT_GUARD_GLOBAL = 'true';
    module = await Test.createTestingModule({
      imports: [CommonModule, DatabaseModule],
    }).compile();
  });

  afterAll(async () => {
    await module.close();
    if (originalFlag === undefined) delete process.env.TENANT_GUARD_GLOBAL;
    else process.env.TENANT_GUARD_GLOBAL = originalFlag;
  });

  it('injects the same request context into Prisma and request consumers', () => {
    const tenantContext = module.get(TenantContextService);
    const prisma = module.get(PrismaService);
    const prismaContext = (
      prisma as unknown as { tenantContext?: TenantContextService }
    ).tenantContext;

    expect(prismaContext).toBe(tenantContext);
  });

  it('records an injection through the actual DI proxy', () => {
    const tenantContext = module.get(TenantContextService);
    const prisma = module.get(PrismaService);
    const inject = (
      prisma as unknown as {
        injectTenantId: (
          model: string,
          operation: string,
          args: Record<string, unknown>,
        ) => Record<string, unknown>;
      }
    ).injectTenantId;

    const args = tenantContext.run('tenant-wiring-proof', () =>
      inject('AuthUser', 'count', {}),
    );

    expect(args.where).toEqual({ tenantId: 'tenant-wiring-proof' });
    expect(prisma.lastGuardInjection).toEqual({
      model: 'AuthUser',
      operation: 'count',
      tenantId: 'tenant-wiring-proof',
    });
  });
});

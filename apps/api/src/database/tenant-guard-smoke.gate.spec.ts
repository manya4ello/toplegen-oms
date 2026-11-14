import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService, TenantGuardInjection } from './prisma.service';
import { SMOKE_TENANT_ID, TenantGuardSmokeGate } from './tenant-guard-smoke.gate';

interface FakePrisma {
  connectionEnabled: boolean;
  lastGuardInjection: TenantGuardInjection | null;
  authUser: { count: jest.Mock };
}

function makePrisma(overrides: Partial<FakePrisma> = {}): FakePrisma {
  return {
    connectionEnabled: true,
    lastGuardInjection: null,
    authUser: { count: jest.fn().mockResolvedValue(0) },
    ...overrides,
  };
}

const asPrisma = (fake: FakePrisma) => fake as unknown as PrismaService;

describe('TenantGuardSmokeGate', () => {
  const originalFlag = process.env.TENANT_GUARD_GLOBAL;
  let exitSpy: jest.SpyInstance;

  beforeEach(() => {
    exitSpy = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
  });

  afterEach(() => {
    exitSpy.mockRestore();
    if (originalFlag === undefined) delete process.env.TENANT_GUARD_GLOBAL;
    else process.env.TENANT_GUARD_GLOBAL = originalFlag;
  });

  it('no-ops when the flag is off', async () => {
    delete process.env.TENANT_GUARD_GLOBAL;
    const prisma = makePrisma();
    const gate = new TenantGuardSmokeGate(asPrisma(prisma), new TenantContextService());

    await gate.onApplicationBootstrap();

    expect(prisma.authUser.count).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('skips (without exiting) when the database is not connected', async () => {
    process.env.TENANT_GUARD_GLOBAL = 'true';
    const prisma = makePrisma({ connectionEnabled: false });
    const gate = new TenantGuardSmokeGate(asPrisma(prisma), new TenantContextService());

    await gate.onApplicationBootstrap();

    expect(prisma.authUser.count).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('passes when the guard injected the smoke tenant and count is 0', async () => {
    process.env.TENANT_GUARD_GLOBAL = 'true';
    const ctx = new TenantContextService();
    const prisma = makePrisma();
    prisma.authUser.count.mockImplementation(async () => {
      // Simulate what the real guard does: the query ran inside the smoke
      // tenant context and injectTenantId recorded the scoped injection.
      prisma.lastGuardInjection = {
        model: 'AuthUser',
        operation: 'count',
        tenantId: ctx.getTenantId(),
      };
      return 0;
    });
    const gate = new TenantGuardSmokeGate(asPrisma(prisma), ctx);

    await gate.onApplicationBootstrap();

    expect(prisma.lastGuardInjection?.tenantId).toBe(SMOKE_TENANT_ID);
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('exits(1) when the guard never injected tenantId', async () => {
    process.env.TENANT_GUARD_GLOBAL = 'true';
    const prisma = makePrisma(); // lastGuardInjection stays null
    const gate = new TenantGuardSmokeGate(asPrisma(prisma), new TenantContextService());

    await gate.onApplicationBootstrap();

    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('exits(1) when the scoped count is non-zero', async () => {
    process.env.TENANT_GUARD_GLOBAL = 'true';
    const ctx = new TenantContextService();
    const prisma = makePrisma();
    prisma.authUser.count.mockImplementation(async () => {
      prisma.lastGuardInjection = {
        model: 'AuthUser',
        operation: 'count',
        tenantId: ctx.getTenantId(),
      };
      return 7;
    });
    const gate = new TenantGuardSmokeGate(asPrisma(prisma), ctx);

    await gate.onApplicationBootstrap();

    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('exits(1) when the smoke query throws', async () => {
    process.env.TENANT_GUARD_GLOBAL = 'true';
    const prisma = makePrisma();
    prisma.authUser.count.mockRejectedValue(new Error('db down'));
    const gate = new TenantGuardSmokeGate(asPrisma(prisma), new TenantContextService());

    await gate.onApplicationBootstrap();

    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('exits(1) when TenantContextService is missing while the flag is on', async () => {
    process.env.TENANT_GUARD_GLOBAL = 'true';
    const gate = new TenantGuardSmokeGate(asPrisma(makePrisma()), undefined);

    await gate.onApplicationBootstrap();

    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});

import { AuthService } from './auth.service';
import { cloneDefaultAuthRoles } from './auth.seed';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';

function createHarness(options?: {
  existingRole?: (code: string) => Record<string, unknown> | null;
  isSingleCompany?: boolean;
}) {
  const createdRoles: Array<Record<string, unknown>> = [];
  const prisma = {
    connectionEnabled: true,
    connectIfConfigured: jest.fn().mockResolvedValue(true),
    authRole: {
      findUnique: jest.fn(async ({ where }: { where: { code: string } }) =>
        options?.existingRole?.(where.code) ?? null,
      ),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        createdRoles.push(data);
        return data;
      }),
      update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
    },
    authUser: {
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const bootstrap = {
    initializeTenant: jest.fn(),
    ensureInitialAdministrator: jest.fn().mockResolvedValue(true),
  };
  const deploymentProfile = {
    isSingleCompany: options?.isSingleCompany ?? true,
    selectedTenantId: options?.isSingleCompany === false ? null : TENANT_ID,
  };
  const tenantContext = {
    getTenantId: jest.fn().mockReturnValue(
      options?.isSingleCompany === false ? 'default' : TENANT_ID,
    ),
  };
  const service = new AuthService(
    prisma as never,
    {} as never,
    {} as never,
    tenantContext as never,
    {} as never,
    {} as never,
    bootstrap as never,
    deploymentProfile as never,
  );

  return { service, prisma, bootstrap, createdRoles };
}

describe('AuthService system-role baseline seed', () => {
  beforeEach(() => {
    process.env.AUTH_SESSION_SECRET =
      'test-secret-for-unit-tests-min-32-chars!!';
  });

  it('creates every clean single-company system role under the selected tenant', async () => {
    const { service, prisma, bootstrap } = createHarness();

    await service.onModuleInit();

    expect(prisma.authRole.create).toHaveBeenCalledTimes(
      cloneDefaultAuthRoles().length,
    );
    for (const [args] of prisma.authRole.create.mock.calls) {
      expect(args.data.tenantId).toBe(TENANT_ID);
    }
    expect(bootstrap.ensureInitialAdministrator).toHaveBeenCalledTimes(1);
  });

  it('rejects foreign ownership before any role or administrator mutation', async () => {
    const firstCode = cloneDefaultAuthRoles()[0]!.code;
    const { service, prisma, bootstrap } = createHarness({
      existingRole: (code) =>
        code === firstCode
          ? {
              code,
              tenantId: 'foreign-tenant',
              isSystem: true,
              permissionsJson: [],
            }
          : null,
    });

    await expect(service.onModuleInit()).rejects.toThrow(/foreign-tenant/);

    expect(prisma.authRole.create).not.toHaveBeenCalled();
    expect(prisma.authRole.update).not.toHaveBeenCalled();
    expect(bootstrap.ensureInitialAdministrator).not.toHaveBeenCalled();
  });

  it('updates stale system-role permissions owned by the selected tenant', async () => {
    const { service, prisma } = createHarness({
      existingRole: (code) => ({
        code,
        tenantId: TENANT_ID,
        isSystem: true,
        permissionsJson: [],
      }),
    });

    await service.onModuleInit();

    expect(prisma.authRole.create).not.toHaveBeenCalled();
    expect(prisma.authRole.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { code: 'system_admin' },
        data: expect.objectContaining({
          permissionsJson: expect.arrayContaining(['admin.write']),
        }),
      }),
    );
  });

  it('keeps the legacy/test seed owner explicitly defined as the context tenant', async () => {
    const { service, prisma } = createHarness({ isSingleCompany: false });

    await service.onModuleInit();

    for (const [args] of prisma.authRole.create.mock.calls) {
      expect(args.data.tenantId).toBe('default');
    }
  });
});

import { AuthService } from './auth.service';

function createService(options: { selectedTenantId: string | null }) {
  const prisma = {
    connectionEnabled: false,
    connectIfConfigured: jest.fn().mockResolvedValue(false),
  };
  const singleCompanyBootstrap = {
    initializeTenant: jest.fn().mockResolvedValue('tenant-1'),
    ensureInitialAdministrator: jest.fn(),
  };
  const deploymentProfile = {
    isSingleCompany: true,
    selectedTenantId: options.selectedTenantId,
  };
  const service = new AuthService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    singleCompanyBootstrap as never,
    deploymentProfile as never,
  );

  return { service, prisma, singleCompanyBootstrap };
}

describe('AuthService startup tenant fallback', () => {
  beforeEach(() => {
    process.env.AUTH_SESSION_SECRET = 'test-secret-for-unit-tests-min-32-chars!!';
  });

  it('does not reinitialize a tenant already selected before module hooks', async () => {
    const { service, prisma, singleCompanyBootstrap } = createService({
      selectedTenantId: 'tenant-1',
    });

    await service.onModuleInit();

    expect(prisma.connectIfConfigured).toHaveBeenCalledTimes(1);
    expect(singleCompanyBootstrap.initializeTenant).not.toHaveBeenCalled();
  });

  it('initializes the tenant as a safe fallback when startup runs outside main', async () => {
    const { service, singleCompanyBootstrap } = createService({
      selectedTenantId: null,
    });

    await service.onModuleInit();

    expect(singleCompanyBootstrap.initializeTenant).toHaveBeenCalledTimes(1);
  });
});

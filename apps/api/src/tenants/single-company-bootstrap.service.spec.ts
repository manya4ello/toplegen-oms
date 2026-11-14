import { DeploymentProfileService } from '../common/deployment-profile.service';
import { PrismaService } from '../database/prisma.service';
import { SingleCompanyBootstrapService } from './single-company-bootstrap.service';

function configuredProfile(extra: Record<string, string> = {}) {
  return new DeploymentProfileService({
    NODE_ENV: 'production',
    DEPLOYMENT_PROFILE: 'single_company',
    SINGLE_COMPANY_TENANT_NAME: 'Acme Industrial',
    SINGLE_COMPANY_TENANT_SLUG: 'acme-industrial',
    SINGLE_COMPANY_TENANT_COUNTRY: 'US',
    SINGLE_COMPANY_TENANT_LOCALE: 'en',
    SINGLE_COMPANY_TENANT_CURRENCY: 'USD',
    AUTH_BOOTSTRAP_LOGIN: 'owner@acme.test',
    AUTH_BOOTSTRAP_EMAIL: 'owner@acme.test',
    AUTH_BOOTSTRAP_PASSWORD: 'a-strong-bootstrap-password',
    ...extra,
  });
}

interface TenantRow {
  id: string;
  name: string;
  slug: string;
  status: string;
  plan: string;
}

interface WriteArgs {
  data: Record<string, unknown>;
}

function tenantRow(overrides: Partial<TenantRow> = {}): TenantRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Acme Industrial',
    slug: 'acme-industrial',
    status: 'active',
    plan: 'self_hosted',
    ...overrides,
  };
}

function prismaMock(tenants: ReturnType<typeof tenantRow>[]) {
  return {
    connectionEnabled: true,
    tenant: {
      findMany: jest
        .fn<Promise<TenantRow[]>, [Record<string, unknown>]>()
        .mockResolvedValue(tenants),
      create: jest
        .fn<Promise<TenantRow>, [WriteArgs]>()
        .mockResolvedValue(tenantRow()),
      update: jest
        .fn<Promise<TenantRow>, [WriteArgs]>()
        .mockImplementation(({ data }) =>
          Promise.resolve({ ...tenantRow(), ...data } as TenantRow),
        ),
    },
    authUser: {
      count: jest
        .fn<Promise<number>, [Record<string, unknown>]>()
        .mockResolvedValue(0),
      create: jest
        .fn<Promise<Record<string, never>>, [WriteArgs]>()
        .mockResolvedValue({}),
    },
  };
}

describe('SingleCompanyBootstrapService', () => {
  it('is a no-op for the legacy profile even when the database is disconnected', async () => {
    const profile = new DeploymentProfileService({
      NODE_ENV: 'test',
      DEPLOYMENT_PROFILE: 'legacy_saas',
    });
    const prisma = prismaMock([]);
    prisma.connectionEnabled = false;
    const service = new SingleCompanyBootstrapService(
      prisma as unknown as PrismaService,
      profile,
    );

    await expect(service.initializeTenant()).resolves.toBeNull();
    expect(prisma.tenant.findMany).not.toHaveBeenCalled();
    expect(prisma.tenant.create).not.toHaveBeenCalled();
  });

  it('creates one active self-hosted tenant and its initial administrator on a clean runtime', async () => {
    const profile = configuredProfile();
    const prisma = prismaMock([]);
    const service = new SingleCompanyBootstrapService(
      prisma as unknown as PrismaService,
      profile,
    );

    await expect(service.initializeTenant()).resolves.toBe(tenantRow().id);
    const tenantCreate = prisma.tenant.create.mock.calls[0]?.[0];
    expect(tenantCreate?.data).toMatchObject({
      name: 'Acme Industrial',
      slug: 'acme-industrial',
      country: 'US',
      status: 'active',
      plan: 'self_hosted',
    });
    expect(profile.selectedTenantId).toBe(tenantRow().id);

    await expect(service.ensureInitialAdministrator()).resolves.toBe(true);
    const userCreate = prisma.authUser.create.mock.calls[0]?.[0];
    expect(userCreate?.data).toMatchObject({
      tenantId: tenantRow().id,
      login: 'owner@acme.test',
      email: 'owner@acme.test',
      rolesJson: ['system_admin'],
      isActive: true,
    });
  });

  it('resolves the explicitly configured existing tenant without creating another', async () => {
    const profile = configuredProfile({
      SINGLE_COMPANY_TENANT_ID: tenantRow().id,
    });
    const prisma = prismaMock([tenantRow()]);
    prisma.authUser.count.mockResolvedValue(1);
    const service = new SingleCompanyBootstrapService(
      prisma as unknown as PrismaService,
      profile,
    );

    await expect(service.initializeTenant()).resolves.toBe(tenantRow().id);
    expect(prisma.tenant.create).not.toHaveBeenCalled();
    await expect(service.ensureInitialAdministrator()).resolves.toBe(false);
    expect(prisma.authUser.create).not.toHaveBeenCalled();
  });

  it('uses an explicitly configured tenant UUID when bootstrapping a clean database', async () => {
    const configuredId = '33333333-3333-4333-8333-333333333333';
    const profile = configuredProfile({
      SINGLE_COMPANY_TENANT_ID: configuredId,
    });
    const prisma = prismaMock([]);
    prisma.tenant.create.mockImplementation(({ data }) =>
      Promise.resolve(tenantRow({ ...data, id: configuredId } as TenantRow)),
    );
    const service = new SingleCompanyBootstrapService(
      prisma as unknown as PrismaService,
      profile,
    );

    await expect(service.initializeTenant()).resolves.toBe(configuredId);
    const tenantCreate = prisma.tenant.create.mock.calls[0]?.[0];
    expect(tenantCreate?.data).toMatchObject({ id: configuredId });
  });

  it('refuses a multi-tenant database and reports the tenant inventory', async () => {
    const profile = configuredProfile();
    const prisma = prismaMock([
      tenantRow(),
      tenantRow({
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Other Company',
        slug: 'other-company',
      }),
    ]);
    const service = new SingleCompanyBootstrapService(
      prisma as unknown as PrismaService,
      profile,
    );

    await expect(service.initializeTenant()).rejects.toThrow(
      'Acme Industrial [acme-industrial] (11111111-1111-4111-8111-111111111111)',
    );
    await expect(service.initializeTenant()).rejects.toThrow(
      'Other Company [other-company] (22222222-2222-4222-8222-222222222222)',
    );
    expect(prisma.tenant.create).not.toHaveBeenCalled();
    expect(prisma.tenant.update).not.toHaveBeenCalled();
  });

  it('refuses to start single-company mode without a database connection', async () => {
    const profile = configuredProfile();
    const prisma = prismaMock([]);
    prisma.connectionEnabled = false;
    const service = new SingleCompanyBootstrapService(
      prisma as unknown as PrismaService,
      profile,
    );

    await expect(service.initializeTenant()).rejects.toThrow(
      'requires an active database connection',
    );
  });

  it('validates bootstrap administrator credentials before creating a clean tenant', async () => {
    const profile = configuredProfile({
      AUTH_BOOTSTRAP_PASSWORD: 'CHANGE_ME_set_strong_password',
    });
    const prisma = prismaMock([]);
    const service = new SingleCompanyBootstrapService(
      prisma as unknown as PrismaService,
      profile,
    );

    await expect(service.initializeTenant()).rejects.toThrow(
      'AUTH_BOOTSTRAP_PASSWORD',
    );
    expect(prisma.tenant.create).not.toHaveBeenCalled();
  });

  it('rejects bootstrap passwords below the shared minimum before creating a tenant', async () => {
    const profile = configuredProfile({ AUTH_BOOTSTRAP_PASSWORD: 'short' });
    const prisma = prismaMock([]);
    const service = new SingleCompanyBootstrapService(
      prisma as unknown as PrismaService,
      profile,
    );

    await expect(service.initializeTenant()).rejects.toThrow(
      'at least 15 Unicode code points',
    );
    expect(prisma.tenant.create).not.toHaveBeenCalled();
  });
});

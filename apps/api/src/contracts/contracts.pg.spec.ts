import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { ContractsService } from './contracts.service';

jest.setTimeout(90_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres = testPostgresUrl ? describe : describe.skip;

describePostgres('contracts PostgreSQL contract (FEAT-143 step B)', () => {
  const tenantId = randomUUID();
  const companyId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: `contracts-pg-${tenantId}@example.test`,
    displayName: 'Contracts PG User',
    roles: ['commercial_director'],
    permissions: ['companies.read', 'companies.write'],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  let prisma: PrismaService;
  let service: ContractsService;

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: 'Contracts PG Tenant',
        slug: `contracts-pg-${tenantId}`,
        defaultCurrency: 'EUR',
        trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
        isTestTenant: true,
      },
    });
    await prisma.authUser.create({
      data: {
        id: actor.id,
        tenantId,
        login: actor.login,
        email: actor.login,
        displayName: actor.displayName,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
      },
    });
    await prisma.crmCompany.create({
      data: {
        id: companyId,
        tenantId,
        legalName: 'Contracts PG Company Ltd',
        displayName: 'Contracts PG Company',
        roles: { create: { roleType: 'customer' } },
      },
    });
    const audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => null } as never,
    );
    service = new ContractsService(prisma, tenantContext as never, audit);
  });

  afterAll(async () => {
    if (prisma?.connectionEnabled) {
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.crmContract.deleteMany({ where: { tenantId } });
      await prisma.crmCompany.deleteMany({ where: { tenantId } });
      await prisma.authUser.deleteMany({ where: { tenantId } });
      await prisma.emailSecurityState.deleteMany({ where: { tenantId } });
      await expect(
        prisma.emailSecurityState.count({ where: { tenantId } }),
      ).resolves.toBe(0);
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
      await prisma.$disconnect();
    }
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalDatabaseAutoConnect === undefined) {
      delete process.env.DATABASE_AUTO_CONNECT;
    } else {
      process.env.DATABASE_AUTO_CONNECT = originalDatabaseAutoConnect;
    }
  });

  it('serializes two concurrent creates of the same normalized number under one company: one row, one 409 (D2)', async () => {
    const number = `PG-DUP-${randomUUID().slice(0, 8)}`;
    const [first, second] = await Promise.allSettled([
      service.create({ companyId, number, kind: 'sales' }, actor),
      service.create(
        { companyId, number: `  ${number.toLowerCase()}  `, kind: 'sales' },
        actor,
      ),
    ]);

    const results = [first, second];
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const rejection = (rejected[0] as PromiseRejectedResult).reason as {
      response?: { code?: string };
    };
    expect(rejection.response?.code).toBe('CONTRACT_NUMBER_DUPLICATE');

    await expect(
      prisma.crmContract.count({
        where: {
          tenantId,
          companyId,
          numberNormalized: number.toLowerCase(),
        },
      }),
    ).resolves.toBe(1);
  });

  it('gives concurrent creates with different numbers distinct, consecutive contractNo values (D1)', async () => {
    const [a, b] = await Promise.all([
      service.create(
        { companyId, number: `PG-A-${randomUUID().slice(0, 8)}`, kind: 'sales' },
        actor,
      ),
      service.create(
        {
          companyId,
          number: `PG-B-${randomUUID().slice(0, 8)}`,
          kind: 'purchase',
        },
        actor,
      ),
    ]);

    expect(a.contractNo).not.toBe(b.contractNo);
    const seqA = Number(a.contractNo.split('-')[2]);
    const seqB = Number(b.contractNo.split('-')[2]);
    expect(Number.isFinite(seqA)).toBe(true);
    expect(Number.isFinite(seqB)).toBe(true);
    expect(Math.abs(seqA - seqB)).toBe(1);
  });

  it('refuses to delete a company while a contract still references it (D6 backstop FK)', async () => {
    const created = await service.create(
      { companyId, number: `PG-DEL-${randomUUID().slice(0, 8)}`, kind: 'sales' },
      actor,
    );
    expect(created.companyId).toBe(companyId);

    await expect(
      prisma.crmCompany.delete({ where: { id: companyId } }),
    ).rejects.toThrow();
  });
});

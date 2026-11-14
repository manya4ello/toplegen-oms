import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuditService } from '../users/audit.service';
import { CompaniesService } from './companies.service';
import type { AuthUser } from '../auth/auth.types';

const describePg = process.env.FEAT066_INBOX_EXTRACTION_ACTIONS_PG_TESTS === 'true' ? describe : describe.skip;
describePg('U2 native reviewed company create PostgreSQL', () => {
  const tenantId = randomUUID(), context = new TenantContextService();
  const run = <T>(work: () => T) => context.run(tenantId, work);
  const actor: AuthUser = { id: randomUUID(), tenantId, login: 'synthetic', displayName: 'Synthetic', roles: ['system_admin'], permissions: ['companies.read', 'companies.write'] };
  let prisma: PrismaService, audit: AuditService, service: CompaniesService;
  const fields = () => ({ legalName: `Reviewed company ${randomUUID()}`, displayName: '', countryCode: 'il', taxId: '000123', manager: '', city: '', roles: ['customer', 'supplier'], isActive: true });
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true')
      throw new Error('Requires explicit disposable DATABASE_URL=TEST_POSTGRES_URL');
    prisma = new PrismaService(context);
    await prisma.connectIfConfigured();
    await prisma.tenant.create({ data: { id: tenantId, slug: `reviewed-company-${tenantId}`, name: 'Synthetic company proof', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    audit = new AuditService(prisma, context, new RequestContextService());
    service = new CompaniesService(prisma, audit, context);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => prisma?.$disconnect());

  it('rolls back the caller company and roles without publishing to a warm or cold cache', async () => {
    await run(() => service.listCompanies());
    let candidateId = '';
    await expect(run(() => prisma.$transaction(async (tx) => {
      const candidate = await service.createCompanyInTransaction(fields(), tx);
      candidateId = candidate.company.id;
      expect(await tx.crmCompanyRole.count({ where: { companyId: candidateId } })).toBe(2);
      throw new Error('Caller receipt/audit failed');
    }))).rejects.toThrow('Caller receipt/audit failed');
    await run(async () => {
      expect(await prisma.crmCompany.count({ where: { tenantId, id: candidateId } })).toBe(0);
      expect(await prisma.crmCompanyRole.count({ where: { companyId: candidateId } })).toBe(0);
      expect((await service.listCompanies()).some((row) => row.id === candidateId)).toBe(false);
      expect((await new CompaniesService(prisma, audit, context).listCompanies()).some((row) => row.id === candidateId)).toBe(false);
    });
  });
  it('uses one caller transaction for company plus roles and publishes only after commit', async () => {
    const input = fields();
    const before = await run(() => service.listCompanies());
    const candidate = await run(() => prisma.$transaction(async (tx) => {
      const candidate = await service.createCompanyInTransaction(input, tx);
      expect((await service.listCompanies()).map((row) => row.id)).toEqual(before.map((row) => row.id));
      return candidate;
    }));
    service.publishCommittedCompany(candidate);
    await run(async () => {
      expect((await service.listCompanies()).find((row) => row.id === candidate.company.id)).toMatchObject({ legalName: input.legalName, displayName: input.legalName, taxId: '000123', countryCode: 'IL', roles: expect.arrayContaining(['customer', 'supplier']) });
      expect(await prisma.crmCompanyChannel.count({ where: { companyId: candidate.company.id } })).toBe(0);
      expect(await prisma.crmContact.count({ where: { companyId: candidate.company.id } })).toBe(0);
      expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: candidate.company.id } })).toBe(0);
    });
  });
  it('retains normal name mirroring and role normalization without inferring duplicate tax identity', async () => {
    const input = fields();
    const first = await run(() => service.createCompany({ ...input, roles: [' Customer ', 'supplier', 'customer'] }, actor));
    const second = await run(() => service.createCompany(input, actor));
    expect(first.company.id).not.toBe(second.company.id);
    await run(async () => {
      expect((await service.listCompanies()).filter((row) => [first.company.id, second.company.id].includes(row.id))).toHaveLength(2);
      expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: { in: [first.company.id, second.company.id] }, action: 'company.created' } })).toBe(2);
    });
  });
});

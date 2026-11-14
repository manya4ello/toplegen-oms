import { RetentionSweepService } from './retention-sweep.service';
import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { RetentionPolicyService } from './retention-policy.service';
import { RETENTION_POLICY_VERSION } from './retention-category-policy';

const url = process.env.TEST_POSTGRES_URL;
const describePg = process.env.RETENTION_POLICY_PG_TESTS === 'true' && url ? describe : describe.skip;
jest.setTimeout(30000);

describePg('retention foundation PostgreSQL contract (synthetic only)', () => {
  const tenantA = `retention-u1-${randomUUID()}`;
  const tenantB = `retention-u1-${randomUUID()}`;
  const actor = (tenantId: string): AuthUser => ({ id: randomUUID(), tenantId, login: 'synthetic', displayName: 'Synthetic', roles: ['admin'], permissions: ['compliance.manage'] });
  const a = actor(tenantA), b = actor(tenantB);
  const context = new TenantContextService();
  const previous = { database: process.env.DATABASE_URL, auto: process.env.DATABASE_AUTO_CONNECT, guard: process.env.TENANT_GUARD_GLOBAL };
  let prisma: PrismaService;
  let service: RetentionPolicyService;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    process.env.TENANT_GUARD_GLOBAL = 'true';
    const base = new PrismaService(context);
    await base.connectIfConfigured();
    prisma = wrapPrismaServiceWithTenantGuard(base);
    const empty = { preview: async () => ({ items: [], nextCursor: null }) };
    const sweep = new RetentionSweepService(prisma, context, empty as never, empty as never, empty as never, empty as never, { readiness: async () => ({ ready: false, reasonCodes: ['journal_not_configured'] }) } as never);
    service = new RetentionPolicyService(prisma, sweep);
  });
  afterAll(async () => {
    if (prisma) {
      const where = { tenantId: { in: [tenantA, tenantB] } };
      await prisma.retentionRun.deleteMany({ where });
      await prisma.retentionHold.deleteMany({ where });
      await prisma.retentionExecutionState.deleteMany({ where });
      await prisma.retentionPolicy.deleteMany({ where });
      await prisma.$disconnect();
    }
    for (const [key, value] of Object.entries({ DATABASE_URL: previous.database, DATABASE_AUTO_CONNECT: previous.auto, TENANT_GUARD_GLOBAL: previous.guard })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  it('legacy active settings never activate cleanup; unsupported scans are not zero candidates', async () => {
    await service.upsert(tenantA, { entityType: 'auth_user', retentionDays: 1, retentionTrigger: 'last_login', legalBasis: 'gdpr_contract' });
    expect((await service.list(tenantA))[0].isActive).toBe(true);
    expect((await service.getExecutionState(a)).mode).toBe('preview_only');
    const report = await service.preview(a, RETENTION_POLICY_VERSION);
    expect(report.status).toBe('blocked');
    const summary = report.summaryJson as { categories: { status: string; candidateCount: number | null }[] };
    expect(summary.categories.some(c => c.status === 'blocked' && c.candidateCount === null)).toBe(true);
    expect(summary.categories.some(c => c.candidateCount === 0)).toBe(true);
    await expect(service.activate(a, { policyVersion: RETENTION_POLICY_VERSION, reportId: report.id, ownerConfirmed: true })).rejects.toThrow('Incomplete');
    expect((await service.getExecutionState(a)).mode).not.toBe('active');
  });

  it('tenant guards and explicit report/hold ownership deny cross-tenant access', async () => {
    const report = await service.preview(a, RETENTION_POLICY_VERSION);
    await expect(service.getReport(b, report.id)).rejects.toThrow('not found');
    const hold = await service.createHold(a, { policyVersion: RETENTION_POLICY_VERSION, reason: 'Synthetic dispute', categoryId: 'security_events', reviewAt: new Date(Date.now() + 86400000).toISOString() });
    await expect(service.releaseHold(b, hold.id, RETENTION_POLICY_VERSION, 'Synthetic release')).rejects.toThrow('not found');
    expect((await service.listHolds(b)).items).toHaveLength(0);
    expect(await context.run(tenantB, async () => await prisma.retentionHold.findMany({ where: { id: hold.id } }))).toHaveLength(0);
    expect(prisma.lastGuardInjection).toEqual({ model: 'RetentionHold', operation: 'findMany', tenantId: tenantB });
    expect(await service.hasHold(tenantB, 'security_events', 'event', 'synthetic')).toBe(false);
  });

  it('expired review does not expire protection; release invalidates earlier reports', async () => {
    const hold = await service.createHold(b, { policyVersion: RETENTION_POLICY_VERSION, reason: 'Synthetic investigation', categoryId: 'temporary_uploads', subjectType: 'attachment', subjectId: 'synthetic-file', reviewAt: new Date(Date.now() + 86400000).toISOString() });
    await prisma.retentionHold.update({ where: { id: hold.id }, data: { assignedAt: new Date(Date.now() - 2 * 86400000), reviewAt: new Date(Date.now() - 86400000) } });
    expect(await service.hasHold(tenantB, 'temporary_uploads', 'attachment', 'synthetic-file')).toBe(true);
    expect(await service.hasHold(tenantB, 'temporary_uploads', 'attachment', 'other-file')).toBe(false);
    expect((await service.listHolds(b)).items.find(h => h.id === hold.id)?.reviewOverdue).toBe(true);
    const report = await service.preview(b, RETENTION_POLICY_VERSION);
    await service.releaseHold(b, hold.id, RETENTION_POLICY_VERSION, 'Synthetic review complete');
    expect(await service.hasHold(tenantB, 'temporary_uploads', 'attachment', 'synthetic-file')).toBe(false);
    await expect(service.activate(b, { policyVersion: RETENTION_POLICY_VERSION, reportId: report.id, ownerConfirmed: true })).rejects.toThrow('stale');
  });

  it('rejects stale/version-mismatched reports and cannot bypass missing adapters with a complete row', async () => {
    const report = await service.preview(b, RETENTION_POLICY_VERSION);
    await prisma.retentionRun.update({ where: { id: report.id }, data: { status: 'complete', expiresAt: new Date(Date.now() - 1) } });
    await expect(service.activate(b, { policyVersion: RETENTION_POLICY_VERSION, reportId: report.id, ownerConfirmed: true })).rejects.toThrow('stale');
    await prisma.retentionRun.update({ where: { id: report.id }, data: { expiresAt: new Date(Date.now() + 60000), policyVersion: 'old' } });
    await expect(service.activate(b, { policyVersion: RETENTION_POLICY_VERSION, reportId: report.id, ownerConfirmed: true })).rejects.toThrow('stale');
    await prisma.retentionRun.update({ where: { id: report.id }, data: { policyVersion: RETENTION_POLICY_VERSION } });
    await expect(service.activate(b, { policyVersion: RETENTION_POLICY_VERSION, reportId: report.id, ownerConfirmed: true })).rejects.toThrow('not configured');
  });

  it('serializes concurrent hold changes and keeps both protections', async () => {
    const before = (await service.getExecutionState(b)).revision;
    const holds = await Promise.all(['one', 'two'].map(subjectId => service.createHold(b, {
      policyVersion: RETENTION_POLICY_VERSION, categoryId: 'temporary_uploads', subjectType: 'attachment', subjectId, reason: 'Concurrent synthetic hold', reviewAt: new Date(Date.now() + 86400000).toISOString(),
    })));
    expect((await service.getExecutionState(b)).revision).toBe(before + 2);
    expect(await service.hasHold(tenantB, 'temporary_uploads', 'attachment', 'one')).toBe(true);
    expect(await service.hasHold(tenantB, 'temporary_uploads', 'attachment', 'two')).toBe(true);
    const page = await service.listHolds(b, undefined, '1');
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).not.toBeNull();
    expect(holds[0].ownerUserId).toBe(b.id);
  });

  it('refuses invalid hold review windows and returns database errors instead of a clean empty report', async () => {
    await expect(service.createHold(a, { policyVersion: RETENTION_POLICY_VERSION, reason: 'Synthetic', reviewAt: new Date(Date.now() + 91 * 86400000).toISOString() })).rejects.toThrow('90 days');
    const before = await prisma.retentionRun.count({ where: { tenantId: tenantA } });
    const failing = new RetentionPolicyService({} as never, { preview: async () => { throw new Error('Synthetic database unavailable'); } } as never);
    await expect(failing.preview(a, RETENTION_POLICY_VERSION)).rejects.toThrow('database unavailable');
    expect(await prisma.retentionRun.count({ where: { tenantId: tenantA } })).toBe(before);
  });
});

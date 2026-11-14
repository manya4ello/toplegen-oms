import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { RetentionReviewCandidatesService } from './retention-review-candidates.service';
import { RETENTION_POLICY_VERSION } from './retention-category-policy';
const describePg = process.env.RETENTION_REVIEW_PG_TESTS === 'true' && process.env.TEST_POSTGRES_URL ? describe : describe.skip;
jest.setTimeout(30000);
describePg('U5 reviewed retention PostgreSQL contract — synthetic only', () => {
  const tenant = randomUUID(), other = randomUUID(), userId = randomUUID(), companyId = randomUUID(), contactId = randomUUID();
  const actor = { id: randomUUID(), tenantId: tenant, login: 'synthetic', displayName: 'Synthetic', roles: ['admin'], permissions: ['compliance.manage'] } as AuthUser;
  const context = new TenantContextService();
  const previous = { DATABASE_URL: process.env.DATABASE_URL, DATABASE_AUTO_CONNECT: process.env.DATABASE_AUTO_CONNECT, TENANT_GUARD_GLOBAL: process.env.TENANT_GUARD_GLOBAL };
  let db: PrismaService, service: RetentionReviewCandidatesService;
  const balance = { getCompanyBalances: jest.fn(async () => ({ entries: [] as Array<{ status: string; openAmount: string }> })) };
  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_POSTGRES_URL; process.env.DATABASE_AUTO_CONNECT = 'true'; process.env.TENANT_GUARD_GLOBAL = 'true';
    const base = new PrismaService(context); await base.connectIfConfigured(); db = wrapPrismaServiceWithTenantGuard(base);
    service = new RetentionReviewCandidatesService(db, context, balance as never, { listSalesOrders: async () => [] } as never, { listRfqs: async () => [] } as never, {} as never, {} as never);
    await db.authUser.create({ data: { id: userId, tenantId: tenant, login: userId, displayName: 'Synthetic', isActive: false } });
    await db.crmCompany.create({ data: { id: companyId, tenantId: tenant, legalName: 'Synthetic', displayName: 'Synthetic' } });
    await db.crmContact.create({ data: { id: contactId, companyId, fullName: 'Synthetic', isActive: false } });
  });
  afterAll(async () => {
    if (db) {
      await db.retentionReviewEvidence.deleteMany({ where: { tenantId: tenant } }); await db.retentionHold.deleteMany({ where: { tenantId: tenant } });
      await db.retentionExecutionState.deleteMany({ where: { tenantId: tenant } }); await db.crmActivity.deleteMany({ where: { tenantId: tenant } });
      await db.crmContact.deleteMany({ where: { companyId } }); await db.crmCompany.deleteMany({ where: { tenantId: tenant } }); await db.authUser.deleteMany({ where: { tenantId: tenant } }); await db.$disconnect();
    }
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  it('unknown disable date is not eligible; reviewed dates allow separate review only', async () => {
    const initial = (await service.preview(tenant, 'auth_user')).items[0];
    expect(initial.reason).toBe('reviewed_dates_required'); expect(initial.reviewReady).toBe(false); expect(initial.eligible).toBe(false);
    await service.recordEvidence(actor, { policyVersion: RETENTION_POLICY_VERSION, source: 'auth_user', subjectId: userId, fingerprint: initial.fingerprint, revision: 0, eventAt: '2020-01-01', obligationsEndedAt: '2020-02-01', reason: 'Synthetic closure evidence', obligationsConfirmed: true });
    const ready = (await service.preview(tenant, 'auth_user')).items[0];
    expect(ready).toMatchObject({ eligible: false, reviewReady: true, reason: 'operator_review_due', deadline: '2020-05-01T00:00:00.000Z', selection: { kind: 'staff_contact/v1', family: 'auth_users', id: userId } });
    expect((await service.preview(other, 'auth_user')).items).toEqual([]);
    await expect(service.recordEvidence({ ...actor, tenantId: other }, { policyVersion: RETENTION_POLICY_VERSION, source: 'auth_user', subjectId: userId, fingerprint: initial.fingerprint, revision: 0, eventAt: '2020-01-01', obligationsEndedAt: '2020-02-01', reason: 'Foreign', obligationsConfirmed: true })).rejects.toThrow('not found');
  });
  it('real expired holds keep blocking, evidence revision fences and source changes invalidate review', async () => {
    const row = (await service.preview(tenant, 'auth_user')).items[0];
    const body = { policyVersion: RETENTION_POLICY_VERSION, source: 'auth_user' as const, subjectId: userId, fingerprint: row.fingerprint, revision: 1, eventAt: '2020-01-01', obligationsEndedAt: '2020-02-01', reason: 'Synthetic second review', obligationsConfirmed: true };
    await service.recordEvidence(actor, body); await expect(service.recordEvidence(actor, body)).rejects.toThrow('Evidence changed');
    const hold = await db.retentionHold.create({ data: { tenantId: tenant, categoryId: 'disabled_users', subjectType: 'auth_user', subjectId: userId, ownerUserId: actor.id, reason: 'Synthetic hold', assignedAt: new Date('2019-12-01'), reviewAt: new Date('2020-01-01') } });
    expect((await service.preview(tenant, 'auth_user')).items[0].reason).toBe('hold');
    await db.retentionHold.delete({ where: { id: hold.id } });
    await db.authUser.update({ where: { id: userId }, data: { displayName: 'Changed synthetic' } });
    expect((await service.preview(tenant, 'auth_user')).items[0].reason).toBe('source_changed');
    await db.authUser.update({ where: { id: userId }, data: { isActive: true } });
    expect((await service.preview(tenant, 'auth_user')).items[0].reason).toBe('active_subject');
  });
  it('captures future membership transitions and reviews only the exact tenant membership', async () => {
    const portalId = randomUUID(), memberId = randomUUID(), foreignId = randomUUID(), portalCompany = randomUUID();
    await db.crmCompany.create({ data: { id: portalCompany, tenantId: tenant, legalName: 'Synthetic portal', displayName: 'Synthetic portal' } });
    await db.portalUser.create({ data: { id: portalId, email: portalId + '@invalid.example', name: 'Synthetic shared identity' } });
    try {
      await db.portalUserTenant.create({ data: { id: memberId, portalUserId: portalId, tenantId: tenant, companyId: portalCompany, status: 'active' } });
      await db.portalUserTenant.create({ data: { id: foreignId, portalUserId: portalId, tenantId: other, status: 'active' } });
      const since = Date.now() - 1000;
      await db.portalUserTenant.update({ where: { id: memberId }, data: { status: 'suspended' } });
      const disabled = (await db.portalUserTenant.findUniqueOrThrow({ where: { id: memberId } })).disabledAt;
      expect(disabled!.getTime()).toBeGreaterThanOrEqual(since);
      await db.portalUserTenant.update({ where: { id: memberId }, data: { lang: 'he' } });
      expect((await db.portalUserTenant.findUniqueOrThrow({ where: { id: memberId } })).disabledAt).toEqual(disabled);
      await db.portalUserTenant.update({ where: { id: memberId }, data: { status: 'active' } });
      expect((await db.portalUserTenant.findUniqueOrThrow({ where: { id: memberId } })).disabledAt).toBeNull();
      expect((await service.preview(tenant, 'portal_membership')).items[0].reason).toBe('active_subject');
      await db.portalUserTenant.update({ where: { id: memberId }, data: { status: 'suspended' } });
      // Model a pre-migration row with an unknown legacy transition; never backfill from createdAt.
      await db.portalUserTenant.update({ where: { id: memberId }, data: { disabledAt: null } });
      const row = (await service.preview(tenant, 'portal_membership')).items[0];
      expect(row.reason).toBe('reviewed_dates_required'); expect(row.reviewReady).toBe(false);
      await service.recordEvidence(actor, { policyVersion: RETENTION_POLICY_VERSION, source: 'portal_membership', subjectId: memberId, fingerprint: row.fingerprint, revision: 0, eventAt: '2020-01-01', obligationsEndedAt: '2020-02-01', reason: 'Synthetic membership closure', obligationsConfirmed: true });
      const reviewed = (await service.preview(tenant, 'portal_membership')).items;
      expect(reviewed).toHaveLength(1);
      expect(reviewed[0]).toMatchObject({ id: memberId, eligible: false, reviewReady: true, categoryId: 'disabled_users', selection: { kind: 'portal_subject/v1', family: 'portal_user_tenants', id: portalId, membershipId: memberId } });
      expect((await service.preview(other, 'portal_membership')).items.map(item => item.id)).toEqual([foreignId]);
      expect((await db.portalUser.findUniqueOrThrow({ where: { id: portalId } })).name).toBe('Synthetic shared identity');
      expect((await db.portalUserTenant.findUniqueOrThrow({ where: { id: foreignId } })).status).toBe('active');
    } finally {
      await db.retentionReviewEvidence.deleteMany({ where: { tenantId: tenant, subjectId: memberId } });
      await db.portalUserTenant.deleteMany({ where: { portalUserId: portalId } });
      await db.portalUser.delete({ where: { id: portalId } });
      await db.crmCompany.delete({ where: { id: portalCompany } });
    }
  });
  it('old contact with debt is excluded; new activity invalidates closure evidence', async () => {
    const row = (await service.preview(tenant, 'crm_contact')).items[0];
    await service.recordEvidence(actor, { policyVersion: RETENTION_POLICY_VERSION, source: 'crm_contact', subjectId: contactId, fingerprint: row.fingerprint, revision: 0, eventAt: '2020-01-31', obligationsEndedAt: '2020-02-29', reason: 'Synthetic contact closure', obligationsConfirmed: true });
    balance.getCompanyBalances.mockResolvedValueOnce({ entries: [{ status: 'current', openAmount: '10' }] });
    expect((await service.preview(tenant, 'crm_contact')).items[0].reason).toBe('debt_or_financial_dispute');
    expect((await service.preview(tenant, 'crm_contact')).items[0]).toMatchObject({ reviewReady: true, deadline: '2022-02-28T00:00:00.000Z' });
    await db.crmActivity.create({ data: { tenantId: tenant, companyId, date: new Date(), type: 'note', title: 'Synthetic new contact', createdBy: 'Synthetic', createdAt: new Date(Date.now() + 1000) } });
    expect((await service.preview(tenant, 'crm_contact')).items[0].reason).toBe('source_changed');
  });
});

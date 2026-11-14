import * as diagnosticProof from './retention-diagnostics-proof';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { RetentionCredentialsService } from './retention-credentials.service';
import { RetentionSweepService } from './retention-sweep.service';
import { RetentionPolicyService } from './retention-policy.service';
import { RETENTION_POLICY_VERSION } from './retention-category-policy';
import type { AuthUser } from '../auth/auth.types';

const describePg = process.env.RETENTION_SWEEP_PG_TESTS === 'true' ? describe : describe.skip;
jest.setTimeout(60000);
describePg('U7 bounded scheduler and PostgreSQL lease fences (synthetic only)', () => {
  const tenant = randomUUID(), user = randomUUID(), context = new TenantContextService();
  const actor = { id: user, tenantId: tenant, principalType: 'human' } as AuthUser;
  let db: PrismaService, credentials: RetentionCredentialsService, sweep: RetentionSweepService, policy: RetentionPolicyService;
  const empty = { preview: async () => ({ items: [], nextCursor: null }) };
  const journal = { readiness: jest.fn(async () => ({ ready: true, reasonCodes: [] as string[], generation: 1, cursor: 0 })) };
  const scoped = <T>(work: () => T) => context.run(tenant, work);
  const old = new Date('2020-01-01');
  async function token() { return db.passwordResetToken.create({ data: { userId: user, token: randomUUID(), expiresAt: old, usedAt: old } }); }
  async function activateFixture() {
    await db.retentionExecutionState.upsert({ where: { tenantId: tenant }, create: { tenantId: tenant, policyVersion: RETENTION_POLICY_VERSION, mode: 'active', approvedRunId: randomUUID(), activatedBy: user, activatedAt: new Date() }, update: { mode: 'active', approvedRunId: randomUUID() } });
  }
  beforeAll(async () => {
    if (!process.env.TEST_POSTGRES_URL || process.env.TEST_POSTGRES_URL !== process.env.DATABASE_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Requires isolated PostgreSQL and tenant guard');
    const base = new PrismaService(context); await base.connectIfConfigured(); db = wrapPrismaServiceWithTenantGuard(base);
    credentials = new RetentionCredentialsService(db);
    sweep = new RetentionSweepService(db, context, credentials, empty as never, empty as never, empty as never, journal as never);
    policy = new RetentionPolicyService(db, sweep);
    await db.authUser.create({ data: { id: user, tenantId: tenant, login: `u7-${user}`, displayName: 'Synthetic' } });
  });
  afterEach(async () => {
    jest.restoreAllMocks(); journal.readiness.mockResolvedValue({ ready: true, reasonCodes: [], generation: 1, cursor: 0 });
    await db.passwordResetToken.deleteMany({ where: { userId: user } });
    await db.retentionHold.deleteMany({ where: { tenantId: tenant } });
    await db.retentionRun.deleteMany({ where: { tenantId: tenant } });
    await db.retentionExecutionState.deleteMany({ where: { tenantId: tenant } });
  });
  afterAll(async () => { if (db) { await db.authUser.delete({ where: { id: user } }); await db.$disconnect(); } });
  function readyFixture() {
    jest.spyOn(diagnosticProof, 'readDiagnosticProof').mockReturnValue({ ready: true, reasonCodes: [], proof: null } as never);
    jest.spyOn(sweep, 'readiness').mockResolvedValue({ ready: true, reasonCodes: [], journal: { ready: true, reasonCodes: [], generation: 1, cursor: 0 } } as never);
  }

  it('disabled default does not create a sweep or change personal rows', async () => {
    const row = await token();
    expect(await scoped(() => sweep.run(tenant, 'sweep', 'scheduler'))).toBeNull();
    expect(await db.retentionRun.count({ where: { tenantId: tenant } })).toBe(0);
    expect((await db.passwordResetToken.findUniqueOrThrow({ where: { id: row.id } })).token).toBe(row.token);
  });
  it('real readiness exposes the missing diagnostics prerequisite and denies activation', async () => {
    const report = await scoped(() => policy.preview(actor, RETENTION_POLICY_VERSION));
    expect(report.status).toBe('blocked');
    expect(JSON.stringify(report.summaryJson)).toContain('host_installation_and_candidate_review_required');
    expect((report.summaryJson as any).categories.find((c: any) => c.categoryId === 'diagnostic_logs').candidateCount).toBeNull();
    await expect(policy.activate(actor, { policyVersion: RETENTION_POLICY_VERSION, reportId: report.id, ownerConfirmed: true })).rejects.toThrow('Incomplete');
  });
  it('continues bounded preview and sweep without skipping the 101st row; restarts the next daily range', async () => {
    readyFixture();
    await db.passwordResetToken.createMany({ data: Array.from({ length: 125 }, () => ({ userId: user, token: randomUUID(), expiresAt: old, usedAt: old })) });
    let report = await scoped(() => policy.preview(actor, RETENTION_POLICY_VERSION));
    expect(report.status).toBe('incomplete');
    report = await scoped(() => policy.preview(actor, RETENTION_POLICY_VERSION, report.id));
    expect(report.status).toBe('complete');
    expect((report.summaryJson as any).categories.find((c: any) => c.categoryId === 'one_time_credentials').candidateCount).toBe(125);
    await scoped(() => policy.activate(actor, { policyVersion: RETENTION_POLICY_VERSION, reportId: report.id, ownerConfirmed: true }));
    expect((await scoped(() => sweep.run(tenant, 'sweep', 'scheduler')))?.status).toBe('incomplete');
    expect((await scoped(() => sweep.run(tenant, 'sweep', 'scheduler')))?.status).toBe('complete');
    expect(await db.passwordResetToken.count({ where: { userId: user, token: { startsWith: 'retired:' } } })).toBe(125);
    const later = await db.passwordResetToken.create({ data: { id: '00000000-0000-4000-8000-000000000001', userId: user, token: randomUUID(), expiresAt: old, usedAt: old } });
    await db.retentionExecutionState.update({ where: { tenantId: tenant }, data: { nextSweepAt: old } });
    await scoped(() => sweep.run(tenant, 'sweep', 'scheduler'));
    expect((await db.passwordResetToken.findUniqueOrThrow({ where: { id: later.id } })).token).toBe(`retired:${later.id}`);
  });
  it('active lease rejects overlap and reclaimed lease rejects old worker inside cleanup transaction', async () => {
    readyFixture(); await activateFixture(); const row = await token();
    const runId = randomUUID(), tokenId = randomUUID();
    await db.retentionExecutionState.update({ where: { tenantId: tenant }, data: { currentRunId: runId, leaseToken: tokenId, leaseEpoch: 2, leaseExpiresAt: new Date(Date.now() + 60000) } });
    await expect(scoped(() => sweep.run(tenant, 'sweep', 'scheduler'))).rejects.toThrow('already in progress');
    const candidate = (await credentials.preview(tenant, 'reset')).items.find(c => c.id === row.id)!;
    await expect(scoped(() => credentials.cleanup(tenant, candidate, 0, new Date(), { runId, token: tokenId, epoch: 1 }))).rejects.toThrow('lease lost');
    await db.$executeRaw`UPDATE retention_execution_states SET "leaseExpiresAt" = clock_timestamp() - interval '1 second' WHERE "tenantId" = ${tenant}`;
    await expect(scoped(() => credentials.cleanup(tenant, candidate, 0, new Date(), { runId, token: tokenId, epoch: 2 }))).rejects.toThrow('lease lost');
    expect((await db.passwordResetToken.findUniqueOrThrow({ where: { id: row.id } })).token).toBe(row.token);
  });
  it('resumes an unfinished sweep older than seven days rather than restarting the same prefix', async () => {
    readyFixture(); await activateFixture();
    await db.passwordResetToken.createMany({ data: Array.from({ length: 125 }, () => ({ userId: user, token: randomUUID(), expiresAt: old, usedAt: old })) });
    const first = (await scoped(() => sweep.run(tenant, 'sweep', 'scheduler')))!;
    expect(first.status).toBe('incomplete');
    await db.retentionRun.update({ where: { id: first.id }, data: { createdAt: new Date(Date.now() - 9 * 86400000), expiresAt: new Date(Date.now() - 2 * 86400000) } });
    const resumed = (await scoped(() => sweep.run(tenant, 'sweep', 'scheduler')))!;
    expect(resumed.id).toBe(first.id); expect(resumed.status).toBe('complete');
    expect(await db.passwordResetToken.count({ where: { userId: user, token: { startsWith: 'retired:' } } })).toBe(125);
  });
  it('recovers terminal checkpoint committed before process death and permits the next daily pass', async () => {
    readyFixture(); await activateFixture();
    const completed = (await scoped(() => sweep.run(tenant, 'sweep', 'scheduler')))!;
    expect(completed.status).toBe('complete');
    await db.retentionExecutionState.update({ where: { tenantId: tenant }, data: {
      currentRunId: completed.id, sweepRunId: completed.id, leaseToken: randomUUID(), leaseExpiresAt: old, nextSweepAt: null,
    } });
    expect((await scoped(() => sweep.run(tenant, 'sweep', 'scheduler')))?.id).toBe(completed.id);
    const recovered = await db.retentionExecutionState.findUniqueOrThrow({ where: { tenantId: tenant } });
    expect(recovered.sweepRunId).toBeNull(); expect(recovered.leaseToken).toBeNull(); expect(recovered.nextSweepAt).not.toBeNull();
    await db.retentionExecutionState.update({ where: { tenantId: tenant }, data: { nextSweepAt: old } });
    expect((await scoped(() => sweep.run(tenant, 'sweep', 'scheduler')))?.id).not.toBe(completed.id);
  });
  it('records source failure and resumes the failed source without a successful empty report', async () => {
    readyFixture(); const row = await token();
    const original = credentials.preview.bind(credentials);
    jest.spyOn(credentials, 'preview').mockRejectedValueOnce(new Error('private provider details')).mockImplementation(original);
    await expect(scoped(() => policy.preview(actor, RETENTION_POLICY_VERSION))).rejects.toThrow('interrupted');
    const report = await db.retentionRun.findFirstOrThrow({ where: { tenantId: tenant } });
    expect(report.status).toBe('failed'); expect(report.checkpointJson).toEqual({ source: 0, after: null });
    expect(JSON.stringify(report.summaryJson)).not.toContain('private provider details');
    const resumed = await scoped(() => policy.preview(actor, RETENTION_POLICY_VERSION, report.id));
    expect(resumed.status).toBe('complete');
    expect((resumed.summaryJson as any).categories.find((c: any) => c.categoryId === 'one_time_credentials').candidateCount).toBe(1);
    expect((await db.passwordResetToken.findUniqueOrThrow({ where: { id: row.id } })).token).toBe(row.token);
  });
  it('hold/revision change after preview invalidates approval and stops execution', async () => {
    readyFixture(); const row = await token();
    const report = await scoped(() => policy.preview(actor, RETENTION_POLICY_VERSION));
    await scoped(() => policy.createHold(actor, { policyVersion: RETENTION_POLICY_VERSION, categoryId: 'one_time_credentials', reason: 'Synthetic investigation', reviewAt: new Date(Date.now() + 60000).toISOString() }));
    await expect(policy.activate(actor, { policyVersion: RETENTION_POLICY_VERSION, reportId: report.id, ownerConfirmed: true })).rejects.toThrow('stale');
    expect(await scoped(() => sweep.run(tenant, 'sweep', 'scheduler'))).toBeNull();
    expect((await db.passwordResetToken.findUniqueOrThrow({ where: { id: row.id } })).token).toBe(row.token);
  });
  it('journal readiness loss records a blocked run and preserves payloads', async () => {
    await activateFixture(); const row = await token();
    const report = await scoped(() => sweep.run(tenant, 'sweep', 'scheduler'));
    expect(report?.status).toBe('blocked');
    expect((await db.passwordResetToken.findUniqueOrThrow({ where: { id: row.id } })).token).toBe(row.token);
  });
  it('diagnostic proof expiry after admission stops the next mutation under the run fence', async () => {
    readyFixture(); await activateFixture(); const row = await token();
    const original = credentials.preview.bind(credentials);
    jest.spyOn(credentials, 'preview').mockImplementation(async (...args) => {
      const page = await original(...args);
      jest.mocked(diagnosticProof.readDiagnosticProof).mockReturnValue({ ready: false, reasonCodes: ['host_installation_and_candidate_review_required'], proof: null });
      return page;
    });
    await expect(scoped(() => sweep.run(tenant, 'sweep', 'scheduler'))).rejects.toThrow('interrupted');
    expect((await db.passwordResetToken.findUniqueOrThrow({ where: { id: row.id } })).token).toBe(row.token);
    expect((await db.retentionRun.findFirstOrThrow({ where: { tenantId: tenant } })).status).toBe('failed');
  });
});

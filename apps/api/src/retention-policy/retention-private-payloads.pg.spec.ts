import { residualReplayDigest } from '../pii-erasure/pii-retained-receipt';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { RetentionPrivatePayloadsService, PrivatePayloadSource } from './retention-private-payloads.service';
import { RETENTION_POLICY_VERSION } from './retention-category-policy';
import { IdempotencyService } from '../common/idempotency.service';
import { PiiResidualErasureService } from '../pii-erasure/pii-residual-erasure.service';
import { AuditService } from '../users/audit.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { InboxService } from '../inbox/inbox.service';
import { residualDigest } from '../pii-erasure/pii-residual-erasure.types';
import { AuthUser } from '../auth/auth.types';

const suite = process.env.RETENTION_PRIVATE_PG_TESTS === 'true' ? describe : describe.skip;
jest.setTimeout(30000);
suite('U3 actual guarded PostgreSQL private payload retention', () => {
  const tenantId = randomUUID(), companyId = randomUUID(), jobId = randomUUID(), subjectId = randomUUID();
  const actor: AuthUser = { id: randomUUID(), tenantId, login: 'synthetic-u3', displayName: 'Synthetic', roles: ['system_admin'], permissions: ['compliance.manage', 'companies.read', 'companies.write'] };
  const context = new TenantContextService(), request = new RequestContextService();
  let base: PrismaService, db: PrismaService, adapter: RetentionPrivatePayloadsService, residual: PiiResidualErasureService;
  // Rows are stamped with the real clock, so the retention windows must be judged well after it.
  const old = new Date('2020-01-01'), now = new Date(Date.now() + 2 * 365 * 24 * 60 * 60 * 1000);
  const run = <T>(fn: () => T) => context.run(tenantId, () => request.run({ requestId: randomUUID(), auth: { source: 'session', actorUserId: actor.id, sessionId: randomUUID(), authorizationEpoch: 1 } }, fn));
  const candidate = async (source: PrivatePayloadSource, id: string) => {
    const found = (await run(() => adapter.preview(tenantId, source, null, 100, now))).items.find(v => v.id === id);
    if (!found) throw new Error('Missing synthetic candidate');
    return found;
  };
  beforeAll(async () => {
    if (!process.env.TEST_POSTGRES_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.TENANT_GUARD_GLOBAL !== 'true' || process.env.DATABASE_AUTO_CONNECT !== 'true') throw new Error('Requires isolated guarded PostgreSQL');
    base = new PrismaService(context); await base.connectIfConfigured(); db = wrapPrismaServiceWithTenantGuard(base);
    adapter = new RetentionPrivatePayloadsService(db);
    await base.tenant.create({ data: { id: tenantId, slug: `u3-${tenantId}`, name: 'Synthetic', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await base.authUser.create({ data: { id: actor.id, tenantId, login: `operator-${actor.id}`, displayName: 'Synthetic operator', rolesJson: actor.roles, permissionsJson: actor.permissions, authorizationEpoch: 1 } });
    await base.authUser.create({ data: { id: subjectId, tenantId, login: `synthetic-${subjectId}`, email: `${subjectId}@example.test`, displayName: 'Synthetic' } });
    await base.dataErasureJob.create({ data: { id: jobId, tenantId, targetUserId: subjectId, targetEmail: `${subjectId}@example.test`, requestedBy: 'synthetic', status: 'completed' } });
    await base.crmCompany.create({ data: { id: companyId, tenantId, displayName: 'Synthetic', legalName: 'Synthetic' } });
    await base.retentionExecutionState.create({ data: { tenantId, policyVersion: RETENTION_POLICY_VERSION, mode: 'active', revision: 1, approvedRunId: randomUUID(), activatedBy: actor.id, activatedAt: old } });
    residual = new PiiResidualErasureService(db, context, request, new AuditService(db, context, request), new EmailConnectorAccessService(db),
      { withRfqWriteLock: (_id: string, work: () => Promise<unknown>) => work(), reloadFromDb: async () => undefined } as unknown as RfqsService,
      { invalidateCommittedThreadCache: () => undefined } as unknown as InboxService);
  });
  afterAll(async () => { await base?.$disconnect(); });
  it('native completed erasure survives minimization and exact replay without a second effect', async () => {
    const activity = await base.crmActivity.create({ data: { tenantId, companyId, title: 'Synthetic', body: 'PRIVATE VALUE', date: old, type: 'note', createdBy: 'synthetic' } });
    const input = { idempotencyKey: randomUUID(), targets: [{ family: 'crm_activities', id: activity.id, subjectConfirmed: true, notEvidence: true, fields: [{ field: 'body', sourceDigest: residualDigest(activity.body), wholeField: true }] }] };
    const preview = await run(() => residual.preview(jobId, input, actor));
    await run(() => residual.confirm(jobId, preview.operationId, { previewDigest: preview.previewDigest }, actor));
    const original = await base.piiResidualOperation.findUniqueOrThrow({ where: { id: preview.operationId } });
    expect(original.completedAt).toBeInstanceOf(Date);
    expect((await candidate('residual', preview.operationId)).reason).toBe('restore_journal_not_acknowledged');
    // Synthetic fixture-only ACK; production U6 must export externally first.
    await base.piiResidualOperation.update({ where: { id: preview.operationId }, data: { replayJournalDigest: residualReplayDigest(original), replayJournalAckAt: new Date() } });
    const c = await candidate('residual', preview.operationId);
    expect(c.eligible).toBe(true);
    expect(await run(() => adapter.cleanup(tenantId, c, 1, now))).toMatchObject({ status: 'cleaned' });
    const receipt = await run(() => residual.get(jobId, preview.operationId, actor));
    expect(receipt).toMatchObject({ state: 'completed_with_exceptions', payloadMinimized: true });
    expect(await run(() => residual.confirm(jobId, preview.operationId, { previewDigest: preview.previewDigest }, actor))).toEqual(receipt);
    expect(await base.piiAnonymizationLog.count({ where: { tenantId, entityId: activity.id } })).toBe(1);
    const saved = await base.piiResidualOperation.findUniqueOrThrow({ where: { id: preview.operationId } });
    expect(JSON.stringify(saved.selectionJson)).not.toContain('sourceDigest');
    expect(saved.keyHash).toBe(original.keyHash);
    await expect(run(() => residual.get(jobId, preview.operationId, { ...actor, id: randomUUID() }))).rejects.toThrow();
  });
  it('expired preview remains expired; malformed versions and active outcomes are excluded', async () => {
    const row = await base.crmActivity.create({ data: { tenantId, companyId, title: 'Synthetic', body: 'PRIVATE', date: old, type: 'note', createdBy: 'synthetic' } });
    const p = await run(() => residual.preview(jobId, { idempotencyKey: randomUUID(), targets: [{ family: 'crm_activities', id: row.id, subjectConfirmed: true, notEvidence: true, fields: [{ field: 'body', sourceDigest: residualDigest(row.body), wholeField: true }] }] }, actor));
    const c = await candidate('residual', p.operationId);
    await run(() => adapter.cleanup(tenantId, c, 1, now));
    expect((await base.piiResidualOperation.findUniqueOrThrow({ where: { id: p.operationId } })).state).toBe('preview');
    expect(await run(() => residual.get(jobId, p.operationId, actor))).toMatchObject({ state: 'expired', payloadMinimized: true });
    await expect(run(() => residual.confirm(jobId, p.operationId, { previewDigest: p.previewDigest }, actor))).rejects.toThrow('expired');
    expect((await base.crmActivity.findUniqueOrThrow({ where: { id: row.id } })).body).toBe('PRIVATE');
    await base.piiResidualOperation.update({ where: { id: p.operationId }, data: { payloadClearedAt: null, selectionJson: { kind: 'unknown/v99' }, state: 'preview' } });
    expect((await candidate('residual', p.operationId)).reason).toBe('unsupported_payload_version');
  });
  it('private response cleanup keeps native key fencing; protected financial receipt never expires into another action', async () => {
    const service = new IdempotencyService(db), key = randomUUID();
    const command = { tenantId, userId: actor.id, key, method: 'POST', path: '/api/v1/companies', requestBody: { name: 'Synthetic' } };
    const effect = jest.fn(async () => ({ company: { id: companyId, name: 'PRIVATE' } }));
    await run(() => service.run(command, effect));
    const row = await base.apiIdempotencyKey.findFirstOrThrow({ where: { tenantId, userId: actor.id } });
    const c = await candidate('api_replay', row.id);
    await expect(run(() => adapter.cleanup(tenantId, c, 0, now))).rejects.toThrow('not activated');
    const hold = await base.retentionHold.create({ data: { tenantId, categoryId: c.categoryId, subjectType: c.source, subjectId: c.id, ownerUserId: actor.id, reason: 'Synthetic', assignedAt: new Date('2019-12-01'), reviewAt: old } });
    expect(await run(() => adapter.cleanup(tenantId, c, 1, now))).toMatchObject({ status: 'hold' });
    await base.retentionHold.delete({ where: { id: hold.id } });
    await run(() => adapter.cleanup(tenantId, c, 1, now));
    await expect(run(() => service.run(command, effect))).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_RESPONSE_REDACTED' } });
    expect(effect).toHaveBeenCalledTimes(1);
    expect((await adapter.preview(randomUUID(), 'api_replay', null, 100, now)).items).toEqual([]);
    expect((await run(() => adapter.preview(tenantId, 'portal_replay', null, 100, now))).items).toEqual([]);
    const finance = { ...command, key: randomUUID(), path: '/api/v1/balances/adjust' };
    const financialEffect = jest.fn(async () => ({ financialReceipt: 'preserved' }));
    await run(() => service.run(finance, financialEffect));
    const stored = await base.apiIdempotencyKey.findFirstOrThrow({ where: { tenantId, path: finance.path } });
    await base.apiIdempotencyKey.update({ where: { id: stored.id }, data: { expiresAt: old } });
    expect((await candidate('api_replay', stored.id)).reason).toBe('business_or_unknown_receipt_preserved');
    expect((await run(() => service.run(finance, financialEffect))).replayed).toBe(true);
    expect(financialEffect).toHaveBeenCalledTimes(1);
  });
});

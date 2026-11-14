import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuditService } from '../users/audit.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import type { RfqsService } from '../rfqs/rfqs.service';
import type { InboxService } from '../inbox/inbox.service';
import type { AuthUser } from '../auth/auth.types';
import { PiiResidualErasureService } from './pii-residual-erasure.service';
import { PiiFileErasureService } from './pii-file-erasure.service';
import { PiiErasureService } from './pii-erasure.service';
import { PiiErasureAssessmentService } from './pii-erasure-assessment.service';

const suite = process.env.BUG158_RESIDUAL_PG_TESTS === 'true' ? describe : describe.skip;
suite('erasure candidates: paging, evidence rules and visibility on PostgreSQL', () => {
  const tenantId = randomUUID(), otherTenant = randomUUID(), subjectId = randomUUID(), jobId = randomUUID(), companyId = randomUUID();
  const email = `${subjectId}@example.test`;
  const actor: AuthUser = { id: randomUUID(), tenantId, login: 'synthetic', displayName: 'Synthetic', roles: ['system_admin'], permissions: ['compliance.manage', 'companies.read', 'companies.write', 'rfq.read', 'inbox.read'] };
  const context = new TenantContextService(), request = new RequestContextService();
  const run = <T>(work: () => T, who = actor, source: 'session' | 'api_token' = 'session') => context.run(who.tenantId, () => request.run({ requestId: randomUUID(), auth: source === 'session' ? { source, actorUserId: who.id, sessionId: randomUUID(), authorizationEpoch: 1 } : { source, actorUserId: who.id } }, work));
  let base: PrismaService, db: PrismaService, audit: AuditService, residual: PiiResidualErasureService, files: PiiFileErasureService, assessment: PiiErasureAssessmentService;
  let contactId: string, activityId: string;
  const fileIds = Array.from({ length: 52 }, () => randomUUID()).sort();
  const rfqIds = Array.from({ length: 52 }, () => randomUUID()).sort();
  const quotationId = randomUUID();
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Isolated guarded PostgreSQL required');
    base = new PrismaService(context); await base.connectIfConfigured(); db = wrapPrismaServiceWithTenantGuard(base);
    for (const id of [tenantId, otherTenant]) await base.tenant.create({ data: { id, slug: `candidate-${id}`, name: 'Synthetic', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await base.authUser.create({ data: { id: subjectId, tenantId, login: email, email, displayName: 'Synthetic', rolesJson: [], permissionsJson: [] } });
    await base.dataErasureJob.create({ data: { id: jobId, tenantId, targetUserId: subjectId, targetEmail: email, erasureScope: ['crm_contacts'], requestedBy: 'synthetic', status: 'pending' } });
    await base.crmCompany.create({ data: { id: companyId, tenantId, displayName: 'Synthetic', legalName: 'Synthetic' } });
    contactId = (await base.crmContact.create({ data: { companyId, email, fullName: 'Synthetic private name' } })).id;
    activityId = (await base.crmActivity.create({ data: { tenantId, companyId, title: 'Synthetic', type: 'note', date: new Date(), createdBy: 'Synthetic' } })).id;
    for (const id of fileIds) {
      await base.crmActivityAttachment.create({ data: { id, activityId, fileName: 'PRIVATE.txt', fileSize: 0, mimeType: 'text/plain', storagePath: '/not-opened', uploadedBy: 'synthetic' } });
      await base.attachment.create({ data: { id, tenantId, entityType: 'activity', entityId: activityId, fileName: 'PRIVATE.txt', fileSize: 0, mimeType: 'text/plain', uploadedBy: 'synthetic', uploadedByUserId: subjectId } });
    }
    await base.salesRfq.createMany({ data: rfqIds.map(id => ({ id, tenantId, rfqNo: id, requesterCompanyId: companyId, requesterContactId: contactId, requesterCompanyName: 'Synthetic', responsibleUserName: 'Synthetic', status: 'new', receivedAt: new Date() })) });
    await base.salesQuotation.create({ data: { id: quotationId, tenantId, quotationNo: quotationId, linkedRfqId: rfqIds[51], status: 'draft', currentRevisionNo: 1, requesterCompanyName: 'Synthetic', responsibleUserName: 'Synthetic', currencyCode: 'USD', totalAmount: '0', validUntil: '2030-01-01', revisionsJson: [], timelineJson: [] } });
    audit = new AuditService(db, context, request);
    residual = new PiiResidualErasureService(db, context, request, audit, new EmailConnectorAccessService(db), {} as RfqsService, {} as InboxService);
    files = new PiiFileErasureService(db, residual, audit); assessment = new PiiErasureAssessmentService(db, context);
    await run(() => new PiiErasureService(db, audit).executeJob(tenantId, jobId, actor));
  });
  afterAll(async () => { await base?.$disconnect(); });

  it('retains genuine erased-contact association and quotations beyond the first fifty RFQs', async () => {
    expect((await base.crmContact.findUniqueOrThrow({ where: { id: contactId } })).email).toBeNull();
    expect((await run(() => residual.candidates(jobId, 'crm_activities', undefined, actor))).items).toEqual([{ id: activityId }]);
    const page = await run(() => residual.candidates(jobId, 'sales_rfqs', undefined, actor));
    expect(page.items.map(row => row.id)).toEqual(rfqIds.slice(0, 50));
    expect((await run(() => residual.candidates(jobId, 'sales_rfqs', page.nextCursor!, actor))).items.map(row => row.id)).toEqual(rfqIds.slice(50));
    const result = await run(() => assessment.assess(tenantId, jobId));
    expect(result.families.find(row => row.family === 'sales_quotations')?.candidateIds).toEqual([quotationId]);
    expect(result.sourceCoverage.every(row => !('candidateCount' in row))).toBe(true);
    expect(result.completeErasure).toBe(false);
    expect(JSON.stringify(result)).not.toContain(email);
  });

  it.each(['attachments', 'crm_activity_attachments'])('pages %s beyond a deleted cursor without exposing file metadata', async store => {
    const first = await run(() => files.candidates(jobId, store, undefined, actor));
    expect(first.items.map(row => row.id)).toEqual(fileIds.slice(0, 50));
    expect(JSON.stringify(first)).not.toContain('PRIVATE.txt'); expect(JSON.stringify(first)).not.toContain('/not-opened');
    if (store === 'attachments') await base.attachment.delete({ where: { id: first.nextCursor! } });
    else await base.crmActivityAttachment.delete({ where: { id: first.nextCursor! } });
    const next = await run(() => files.candidates(jobId, store, first.nextCursor!, actor));
    expect(next.items.map(row => row.id)).toEqual(fileIds.slice(50)); expect(next.nextCursor).toBeNull();
    expect(await base.piiResidualOperation.count({ where: { tenantId } })).toBe(0);
  });

  it('does not treat wrong job, tenant or erased field as contact evidence', async () => {
    const wrongJob = randomUUID();
    await base.dataErasureJob.create({ data: { id: wrongJob, tenantId, targetEmail: email, requestedBy: 'synthetic', status: 'completed' } });
    for (const evidence of [
      { tenantId, erasureJobId: wrongJob, fieldsErased: ['phone'] },
      { tenantId: otherTenant, erasureJobId: wrongJob, fieldsErased: ['email'] },
    ]) await base.piiAnonymizationLog.create({ data: { ...evidence, entityTable: 'crm_contacts', entityId: contactId } });
    expect((await run(() => residual.candidates(wrongJob, 'crm_activities', undefined, actor))).items).toEqual([]);
    expect((await run(() => files.candidates(wrongJob, 'crm_activity_attachments', undefined, actor))).items).toEqual([]);
  });

  it('filters native private Inbox threads before revealing candidates', async () => {
    const readable = await base.salesIntakeThread.create({ data: { tenantId, contactId, sourceType: 'email', status: 'new', ownerUserId: actor.id } });
    const denied = await base.salesIntakeThread.create({ data: { tenantId, contactId, sourceType: 'email', status: 'new', ownerUserId: randomUUID() } });
    const page = await run(() => residual.candidates(jobId, 'sales_intake_threads', undefined, actor));
    expect(page.items).toEqual([{ id: readable.id }]);
    expect(JSON.stringify(page)).not.toContain(denied.id);
  });

  it('hides denied companies and rejects nonhuman sessions and foreign jobs', async () => {
    const restricted = { ...actor, roles: ['sales_manager'] as AuthUser['roles'] };
    expect((await run(() => files.candidates(jobId, 'attachments', undefined, restricted), restricted)).items).toEqual([]);
    expect((await run(() => residual.candidates(jobId, 'sales_rfqs', undefined, restricted), restricted)).items).toEqual([]);
    await expect(run(() => files.candidates(jobId, 'attachments', undefined, actor), actor, 'api_token')).rejects.toThrow('Human compliance session');
    const ai = { ...actor, principalType: 'ai' as const };
    await expect(run(() => files.candidates(jobId, 'attachments', undefined, ai), ai)).rejects.toThrow('Human compliance session');
    const foreign = { ...actor, tenantId: otherTenant };
    await expect(run(() => files.candidates(jobId, 'attachments', undefined, foreign), foreign)).rejects.toThrow('not found');
  });
});

import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { TenantInjectionMiddleware } from '../common/tenant-injection.middleware';
import { AuditService } from '../users/audit.service';
import { AuthService } from '../auth/auth.service';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import type { AuthUser } from '../auth/auth.types';
import { PiiErasureService } from './pii-erasure.service';
import { PiiErasureAssessmentService } from './pii-erasure-assessment.service';
import { PiiErasureController } from './pii-erasure.controller';

const describePg = process.env.BUG158_ASSESSMENT_PG_TESTS === 'true' ? describe : describe.skip;
describePg('erasure assessment: read-only, tenant-bound and permission-gated over HTTP', () => {
  const tenantId = randomUUID(), otherTenant = randomUUID(), subjectId = randomUUID(), jobId = randomUUID(), foreignJob = randomUUID();
  const email = `subject-${randomUUID()}@example.test`;
  const context = new TenantContextService(), requestContext = new RequestContextService();
  const run = <T>(work: () => T) => context.run(tenantId, work);
  const actor: AuthUser = { id: randomUUID(), tenantId, login: `${randomUUID()}@example.test`, displayName: 'Synthetic operator', roles: [`bug158-${randomUUID()}`], permissions: ['compliance.manage'] };
  const reader: AuthUser = { ...actor, id: randomUUID(), login: `${randomUUID()}@example.test`, roles: [`bug158-${randomUUID()}`], permissions: [] };
  let base: PrismaService, prisma: PrismaService, app: INestApplication, erasure: PiiErasureService, token: string, readerToken: string;
  let originalSecret: string | undefined, ownedDirectory: string;
  beforeAll(async () => {
    originalSecret = process.env.AUTH_SESSION_SECRET;
    process.env.AUTH_SESSION_SECRET = 'bug158-synthetic-isolated-http-session-secret-only';
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Requires isolated PostgreSQL and tenant guard');
    base = new PrismaService(context); await base.connectIfConfigured(); prisma = wrapPrismaServiceWithTenantGuard(base);
    for (const id of [tenantId, otherTenant]) await base.tenant.create({ data: { id, slug: `bug158-${id}`, name: 'Synthetic assessment', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    for (const user of [actor, reader]) {
      await base.authRole.create({ data: { code: user.roles[0]!, tenantId, displayName: 'Synthetic', description: 'BUG158', permissionsJson: user.permissions } });
      await base.authUser.create({ data: { id: user.id, tenantId, login: user.login, email: user.login, displayName: user.displayName, rolesJson: user.roles, permissionsJson: user.permissions } });
    }
    await base.authUser.create({ data: { id: subjectId, tenantId, login: email, email, displayName: 'Synthetic subject', rolesJson: [], permissionsJson: [] } });
    for (const [id, tenant] of [[jobId, tenantId], [foreignJob, otherTenant]] as const) await base.dataErasureJob.create({ data: { id, tenantId: tenant, targetEmail: email, targetUserId: tenant === tenantId ? subjectId : null, requestedBy: 'synthetic', erasureScope: ['auth_user'] } });
    const company = await base.crmCompany.create({ data: { tenantId, legalName: 'Synthetic', displayName: 'Synthetic' } });
    const contact = await base.crmContact.create({ data: { companyId: company.id, fullName: 'Private contact', email } });
    const foreignCompany = await base.crmCompany.create({ data: { tenantId: otherTenant, legalName: 'Synthetic', displayName: 'Synthetic' } });
    await base.crmContact.create({ data: { companyId: foreignCompany.id, fullName: 'Private foreign', email } });
    const rfq = await base.salesRfq.create({ data: { tenantId, rfqNo: `TEST-${randomUUID()}`, requesterContactId: contact.id, requesterCompanyName: 'Synthetic', responsibleUserName: 'Private operator', status: 'new', receivedAt: new Date() } });
    await base.salesQuotation.create({ data: { tenantId, quotationNo: `TEST-${randomUUID()}`, status: 'draft', currentRevisionNo: 1, requesterCompanyName: 'Synthetic', responsibleUserName: 'Private operator', currencyCode: 'USD', totalAmount: '10', validUntil: '2030-01-01', linkedRfqId: rfq.id, revisionsJson: [], timelineJson: [] } });
    const thread = await base.salesIntakeThread.create({ data: { tenantId, contactId: contact.id, sourceType: 'email', status: 'new' } });
    await base.salesIntakeMessage.create({ data: { threadId: thread.id, direction: 'inbound', bodyText: 'Private other-party content', receivedAt: new Date() } });
    const activity = await base.crmActivity.create({ data: { tenantId, companyId: company.id, date: new Date(), type: 'note', title: 'Private title', body: 'Private other-party text', createdBy: 'Private creator' } });
    ownedDirectory = await mkdtemp(join(tmpdir(), 'bug158-assessment-'));
    const file = join(ownedDirectory, 'synthetic.txt'); await writeFile(file, 'Private synthetic file');
    await base.crmActivityAttachment.create({ data: { activityId: activity.id, fileName: 'Private.txt', fileSize: 22, mimeType: 'text/plain', storagePath: file, uploadedBy: 'Private uploader' } });
    await base.attachment.create({ data: { tenantId, entityType: 'company', entityId: company.id, fileName: 'Private.txt', fileSize: 22, uploadedBy: 'Private uploader', uploadedByUserId: subjectId, storageKey: file } });
    await base.aiInteractionLog.create({ data: { tenantId, userId: subjectId, source: 'help', question: 'Private question', answer: 'Private answer' } });
    await base.authAuditEvent.create({ data: { tenantId, actorUserId: subjectId, action: 'synthetic', entityType: 'AuthUser', entityId: subjectId, detailJson: { private: email } } });
    const version = await base.legalDocumentVersion.create({ data: { docType: `synthetic-${randomUUID()}`, version: '1', contentHash: 'synthetic', effectiveAt: new Date() } });
    await base.legalAcceptance.create({ data: { tenantId, userId: subjectId, versionId: version.id, ip: '192.0.2.1', userAgent: 'Private agent' } });
    const audit = new AuditService(prisma, context, requestContext);
    erasure = new PiiErasureService(prisma, audit);
    const assessment = new PiiErasureAssessmentService(prisma, context);
    const profile = new DeploymentProfileService({ NODE_ENV: 'test', DEPLOYMENT_PROFILE: 'legacy_saas' });
    const auth = new AuthService(prisma, audit, {} as never, context, {} as never, {} as never, undefined, profile);
    await run(() => auth.reloadFromDb());
    token = (await run(() => auth.createApiToken(actor, { name: 'Synthetic assessment' }, undefined, { source: 'session', actorUserId: (actor).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 }))).token;
    readerToken = (await run(() => auth.createApiToken(reader, { name: 'Synthetic denied' }, undefined, { source: 'session', actorUserId: (reader).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 }))).token;
    const module = await Test.createTestingModule({ controllers: [PiiErasureController], providers: [AuthGuard, PermissionsGuard,
      { provide: AuthService, useValue: { authenticateBearerToken: auth.authenticateBearerToken.bind(auth) } },
      { provide: RequestContextService, useValue: requestContext },
      { provide: PiiErasureService, useValue: erasure }, { provide: PiiErasureAssessmentService, useValue: assessment },
    ] }).compile();
    app = module.createNestApplication();
    const middleware = new TenantInjectionMiddleware(auth, context, prisma, profile);
    app.use((req: any, res: any, next: () => void) => requestContext.run({ requestId: randomUUID() }, () => middleware.use(req, res, next)));
    await app.init();
  });
  afterAll(async () => {
    try { await app?.close(); await base?.$disconnect(); if (ownedDirectory) await rm(ownedDirectory, { recursive: true, force: true }); }
    finally { if (originalSecret === undefined) delete process.env.AUTH_SESSION_SECRET; else process.env.AUTH_SESSION_SECRET = originalSecret; }
  });
  const path = (id = jobId) => `/pii-erasure/jobs/${id}/assessment`;
  it('requires a real API token, the compliance permission and the job tenant', async () => {
    await request(app.getHttpServer()).get(path()).expect(401);
    await request(app.getHttpServer()).get(path()).set('Authorization', 'Bearer invalid').expect(401);
    await request(app.getHttpServer()).get(path()).set('Authorization', `Bearer ${readerToken}`).expect(403);
    await request(app.getHttpServer()).get(path(foreignJob)).set('Authorization', `Bearer ${token}`).expect(404);
  });
  it('returns all family metadata with unchanged persistent records and file bytes', async () => {
    const snapshot = () => Promise.all([base.dataErasureJob.findMany({ where: { tenantId } }), base.authUser.findMany({ where: { tenantId } }),
      base.aiInteractionLog.findMany({ where: { tenantId } }), base.legalAcceptance.findMany({ where: { tenantId } }),
      base.authAuditEvent.findMany({ where: { tenantId } }), base.attachment.findMany({ where: { tenantId } }),
      base.piiAnonymizationLog.findMany({ where: { tenantId } }), base.salesRfq.findMany({ where: { tenantId } }),
      base.salesQuotation.findMany({ where: { tenantId } }), base.crmActivity.findMany({ where: { tenantId } }),
      base.salesIntakeMessage.findMany({ where: { thread: { tenantId } } })]);
    const before = await snapshot();
    const digest = async () => createHash('sha256').update(await readFile(join(ownedDirectory, 'synthetic.txt'))).digest('hex');
    const fileBefore = await digest();
    const result = await request(app.getHttpServer()).get(path()).set('Authorization', `Bearer ${token}`).expect(200);
    expect(result.body.families).toHaveLength(10);
    expect(result.body.families.every((family: any) => family.candidateCount === 1)).toBe(true);
    expect(JSON.stringify(result.body)).not.toMatch(/Private|192\.0\.2\.1|example\.test|synthetic\.txt/);
    expect(await snapshot()).toEqual(before); expect(await digest()).toBe(fileBefore);
  });
  it('assesses AI and legal residuals after real native erasure without revealing original email', async () => {
    await run(() => erasure.executeJob(tenantId, jobId, actor));
    const result = await request(app.getHttpServer()).get(path()).set('Authorization', `Bearer ${token}`).expect(200);
    expect(result.body.identity).toBe('erasure_log_verified');
    expect(result.body.families.find((row: any) => row.family === 'ai_interaction_logs').candidateCount).toBe(1);
    expect(result.body.families.find((row: any) => row.family === 'legal_acceptances').candidateCount).toBe(1);
    expect(JSON.stringify(result.body)).not.toContain(email);
    const noProofJob = await base.dataErasureJob.create({ data: { tenantId, targetEmail: email, targetUserId: subjectId, requestedBy: 'synthetic', erasureScope: ['auth_user'] } });
    await request(app.getHttpServer()).get(path(noProofJob.id)).set('Authorization', `Bearer ${token}`).expect(400);
  });
  it('rejects erasure evidence that belongs to another tenant, user, field set or job', async () => {
    const freshId = randomUUID(), freshEmail = `subject-${randomUUID()}@example.test`;
    await base.authUser.create({ data: { id: freshId, tenantId, login: freshEmail, email: freshEmail, displayName: 'Synthetic subject', rolesJson: [], permissionsJson: [] } });
    const fresh = await base.dataErasureJob.create({ data: { tenantId, targetEmail: freshEmail, targetUserId: freshId, requestedBy: 'synthetic', erasureScope: ['auth_user'] } });
    await run(() => erasure.executeJob(tenantId, fresh.id, actor));
    const evidence = await base.piiAnonymizationLog.findFirstOrThrow({ where: { tenantId, erasureJobId: fresh.id, entityTable: 'auth_users', entityId: freshId } });
    const variations = [{ tenantId: otherTenant }, { entityId: actor.id }, { fieldsErased: ['displayName'] }, { erasureJobId: foreignJob }];
    for (const variation of variations) {
      await base.piiAnonymizationLog.update({ where: { id: evidence.id }, data: variation });
      await request(app.getHttpServer()).get(path(fresh.id)).set('Authorization', `Bearer ${token}`).expect(400);
      await base.piiAnonymizationLog.update({ where: { id: evidence.id }, data: { tenantId, entityId: freshId, fieldsErased: evidence.fieldsErased, erasureJobId: fresh.id } });
    }
    const response = await request(app.getHttpServer()).get(path(fresh.id)).set('Authorization', `Bearer ${token}`).expect(200);
    expect(response.body.identity).toBe('erasure_log_verified');
  });
});

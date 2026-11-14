import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { AuditService } from '../users/audit.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { AuthService } from '../auth/auth.service';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { hashPassword } from '../auth/auth.seed';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { PortalService } from '../portal/portal.service';
import { PortalAuthService } from '../portal/portal-auth.service';
import { PortalAuthGuard } from '../portal/portal-auth.guard';
import { PortalController, PortalPublicApiController } from '../portal/portal.controller';
import { PortalIdempotencyService } from '../portal/portal-idempotency.service';
import { DocumentArtifactService } from './document-artifact.service';
import { DocumentArtifactController } from './document-artifact.controller';
import type { ArtifactSourceKind } from './document-artifact.dto';
import { PiiFileErasureService } from '../pii-erasure/pii-file-erasure.service';
import { PiiResidualErasureService } from '../pii-erasure/pii-residual-erasure.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';

jest.mock('../procurement/supplier-document-extraction.service', () => ({ SupplierDocumentExtractionService: class {} }));
jest.mock('../ai/ai-client.factory', () => ({ AiClientFactory: class {} }));
jest.mock('../inbox/inbox.service', () => ({ InboxService: class {} }));

const describePg = process.env.FEAT106_ARTIFACT_PG_TESTS === 'true' ? describe : describe.skip;
describePg('FEAT106 verified PDF native publication and portal credential contracts', () => {
  const tenantId = randomUUID(), companyId = randomUUID(), otherCompanyId = randomUUID(), portalUserId = randomUUID();
  const tenantSlug = `artifact-${tenantId.slice(0, 8)}`;
  const roleCode = `artifact-${tenantId}`;
  const context = new TenantContextService(), requestContext = new RequestContextService();
  const permissions: PermissionCode[] = ['balances.write', 'companies.read', 'companies.write', 'sales_order.read', 'sales_order.manage', 'compliance.manage', 'users.manage'];
  const actor: AuthUser = { id: randomUUID(), tenantId, login: `artifact-${randomUUID()}`, displayName: 'Synthetic operator', roles: [roleCode], permissions };
  const run = <T>(fn: () => T) => context.run(tenantId, fn);
  const bytes = Buffer.from('%PDF-1.4\n1 0 obj <</Type /Catalog>> endobj\ntrailer <</Root 1 0 R>>\n%%EOF');
  const oldUploads = process.env.UPLOADS_DIR, oldSecret = process.env.AUTH_SESSION_SECRET;
  let root: string, db: PrismaService, service: DocumentArtifactService, attachments: AttachmentsService, app: INestApplication;
  let auth: AuthService;
  let employeeToken: string, session: string, portalToken: string;
  const orderIds: string[] = [];
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Requires explicit isolated PostgreSQL and tenant guard');
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'feat106-artifacts-')); process.env.UPLOADS_DIR = root;
    process.env.AUTH_SESSION_SECRET = `synthetic-artifact-${randomUUID()}`;
    db = new PrismaService(context); await db.connectIfConfigured();
    await db.tenant.create({ data: { id: tenantId, slug: tenantSlug, name: 'Synthetic artifact tenant', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await db.authRole.create({ data: { tenantId, code: roleCode, displayName: 'Synthetic', description: 'Owned fixture', isSystem: false, permissionsJson: permissions } });
    await db.authUser.create({ data: { id: actor.id, tenantId, login: actor.login, email: `${actor.id}@example.invalid`, displayName: actor.displayName, rolesJson: actor.roles, permissionsJson: [] } });
    for (const id of [companyId, otherCompanyId]) await db.crmCompany.create({ data: { id, tenantId, legalName: 'Identical name', displayName: 'Identical name', managerUserId: actor.id } });
    const audit = new AuditService(db, context, requestContext);
    const guarded = wrapPrismaServiceWithTenantGuard(db);
    attachments = new AttachmentsService(guarded, audit, context);
    service = new DocumentArtifactService(guarded, context, attachments, audit);
    const profile = new DeploymentProfileService({ DEPLOYMENT_PROFILE: 'single_company', NODE_ENV: 'test', SINGLE_COMPANY_TENANT_SLUG: tenantSlug, SINGLE_COMPANY_TENANT_NAME: 'Synthetic' });
    profile.selectTenant(tenantId);
    auth = new AuthService(db, audit, {} as never, context, {} as never, {} as never, undefined, profile);
    await run(() => auth.reloadFromDb()); employeeToken = (await run(() => auth.createApiToken(actor, { name: 'Synthetic artifact' }, undefined, { source: 'session', actorUserId: (actor).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 }))).token;
    const password = 'Synthetic-artifact-proof-2026!';
    await db.portalUser.create({ data: { id: portalUserId, email: `${portalUserId}@example.invalid`, name: 'Synthetic customer', passwordHash: hashPassword(password) } });
    await db.portalUserTenant.create({ data: { portalUserId, tenantId, companyId, companyName: 'Identical name', status: 'active', lang: 'en' } });
    const portalAuth = new PortalAuthService(db, { check: async () => ({ locked: false }), record: async () => undefined } as never, profile);
    session = (await portalAuth.login(`${portalUserId}@example.invalid`, password)).token;
    const principal = (await portalAuth.authenticateBearerToken(session)).principal;
    portalToken = (await run(() => portalAuth.createApiToken(principal, { name: 'Synthetic artifact download' }))).token;
    const portal = new PortalService(guarded, portalAuth, {} as never, attachments, context, {} as never, service);
    const module = await Test.createTestingModule({ controllers: [DocumentArtifactController, PortalController, PortalPublicApiController],
      providers: [AuthGuard, PermissionsGuard, PortalAuthGuard,
        { provide: AuthService, useValue: { authenticateBearerToken: auth.authenticateBearerToken.bind(auth) } },
        { provide: RequestContextService, useValue: requestContext }, { provide: DocumentArtifactService, useValue: service },
        { provide: PortalAuthService, useValue: portalAuth }, { provide: PortalService, useValue: portal },
        { provide: PortalIdempotencyService, useValue: {} }],
    }).compile();
    app = module.createNestApplication();
    app.use((_req: unknown, _res: unknown, next: () => void) => context.run(tenantId, () => requestContext.run({ requestId: randomUUID() }, next)));
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.docPublishedArtifact.deleteMany({ where: { tenantId } });
      await db.piiResidualOperation.deleteMany({ where: { tenantId } });
      await db.dataErasureJob.deleteMany({ where: { tenantId } });
      await db.attachment.deleteMany({ where: { tenantId } });
      await db.docLinkedDocument.deleteMany({ where: { tenantId } });
      await db.fiscalDocument.deleteMany({ where: { tenantId } });
      await db.salesOrder.deleteMany({ where: { tenantId } });
      await db.portalApiToken.deleteMany({ where: { tenantId } });
      await db.portalUserTenant.deleteMany({ where: { tenantId } });
      await db.portalUser.deleteMany({ where: { id: portalUserId } });
      await db.crmCompany.deleteMany({ where: { tenantId } });
      await db.apiToken.deleteMany({ where: { tenantId } });
      await db.authAuditEvent.deleteMany({ where: { tenantId } });
      await db.authUser.deleteMany({ where: { tenantId } });
      await db.authRole.deleteMany({ where: { tenantId } });
      await db.emailSecurityState.deleteMany({ where: { tenantId } });
      await db.tenant.deleteMany({ where: { id: tenantId } });
      await db.$disconnect();
    }
    if (root) fs.rmSync(root, { recursive: true, force: true });
    if (oldUploads === undefined) delete process.env.UPLOADS_DIR; else process.env.UPLOADS_DIR = oldUploads;
    if (oldSecret === undefined) delete process.env.AUTH_SESSION_SECRET; else process.env.AUTH_SESSION_SECRET = oldSecret;
  });
  async function fixture(kind: ArtifactSourceKind = 'fiscal_document', companyOnly = false) {
    const order = companyOnly ? null : await db.salesOrder.create({ data: { tenantId, orderNo: `ART-${randomUUID()}`, status: 'confirmed', companyId,
      customerCompanyName: 'Identical name', responsibleUserName: 'Synthetic', currencyCode: 'ILS', totalAmount: '12.34', promisedDate: '',
      linkedQuotationNo: '', linkedRfqNo: '', paymentTerms: '', incoterm: '', balanceSummary: '', nextAction: '',
      linesJson: [], fulfillmentJson: [], linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [] } });
    if (order) orderIds.push(order.id);
    const source = kind === 'fiscal_document'
      ? await db.fiscalDocument.create({ data: { tenantId, provider: 'synthetic', externalId: randomUUID(), docType: 'tax_invoice', docNo: 'INV-1', companyId,
        companyName: 'Identical name', entityType: order ? 'sales_order' : null, entityId: order?.id ?? null, currencyCode: 'ILS', totalAmount: '12.34', vatAmount: '2.34', issuedAt: new Date('2026-10-23'), rawJson: {} } })
      : await db.docLinkedDocument.create({ data: { tenantId, entityType: 'sales_order', entityId: order!.id, documentType: 'invoice', documentNo: 'LINK-1', title: 'Invoice', status: 'issued', fileCount: 0, updatedAtText: '' } });
    const attachment = await run(() => attachments.uploadBinary({ entityType: order ? 'sales_order' : 'company', entityId: order?.id ?? companyId },
      { originalname: 'reviewed.pdf', mimetype: 'application/pdf', size: bytes.length, buffer: bytes } as Express.Multer.File, actor));
    return { kind, id: source.id, orderId: order?.id, attachmentId: attachment.id };
  }
  const url = (f: { kind: string; id: string }) => `/documents/artifacts/${f.kind}/${f.id}`;
  const post = (f: { kind: string; id: string }, verb: string, body: unknown, token = employeeToken) => request(app.getHttpServer()).post(`${url(f)}/${verb}`).set('Authorization', `Bearer ${token}`).send(body);
  async function publish(f: Awaited<ReturnType<typeof fixture>>) {
    const prepared = await post(f, 'prepare', { attachmentId: f.attachmentId }).expect(201);
    const body = { ...prepared.body.confirmation, operationId: randomUUID(), confirmed: true };
    const result = await post(f, 'confirm', body).expect(201);
    return { body, result: result.body };
  }
  function download(f: { kind: string; id: string }, token = session, publicApi = false) {
    return request(app.getHttpServer()).get(`/portal${publicApi ? '/api/v1' : ''}/documents/${f.kind}/${f.id}/download`).set('Authorization', `Bearer ${token}`);
  }
  it.each([['fiscal_document', false], ['fiscal_document', true], ['linked_document', false]] as const)('native upload→reviewed %s companyOnly=%s→actual session/token exact PDF', async (kind, companyOnly) => {
    const f = await fixture(kind, companyOnly), before = await db.attachment.count({ where: { tenantId } });
    expect((await db.attachment.findUniqueOrThrow({ where: { id: f.attachmentId } })).contentHash).toBe(createHash('sha256').update(bytes).digest('hex'));
    const quotaBefore = (await db.tenant.findUniqueOrThrow({ where: { id: tenantId } })).storageUsedBytes;
    await publish(f);
    for (const [token, publicApi] of [[session, false], [portalToken, true]] as const) {
      const response = await download(f, token, publicApi).expect(200);
      expect(response.headers['cache-control']).toContain('no-store'); expect(response.body).toEqual(bytes);
    }
    expect(await db.attachment.count({ where: { tenantId } })).toBe(before);
    expect((await db.tenant.findUniqueOrThrow({ where: { id: tenantId } })).storageUsedBytes).toBe(quotaBefore);
    const reloaded = new DocumentArtifactService(db, context, attachments, new AuditService(db, context, requestContext));
    expect((await run(() => reloaded.read(f.kind, f.id, actor))).revision).toBe(1);
    await post(f, 'prepare', { attachmentId: f.attachmentId }, session).expect(401);
  });
  it('explicit unpublish and replacement reject old replay without resurrection, GET recovers result', async () => {
    const f = await fixture(), { body, result } = await publish(f);
    await post(f, 'confirm', body).expect(201);
    const unpublish = { operationId: randomUUID(), expectedRevision: result.revision, sourceUpdatedAt: result.source.updatedAt, sourceFingerprint: result.source.fingerprint, confirmed: true };
    await post(f, 'unpublish', unpublish).expect(201); await download(f).expect(404);
    await post(f, 'confirm', body).expect(409);
    const recovered = await request(app.getHttpServer()).get(url(f)).query({ operationId: body.operationId }).set('Authorization', `Bearer ${employeeToken}`).expect(200);
    expect(recovered.body.operationState).toBe('unknown_or_superseded');
    await publish(f); await post(f, 'unpublish', unpublish).expect(409);
    expect((await db.docPublishedArtifact.findFirst({ where: { tenantId, sourceId: f.id } }))?.revision).toBe(3);
  });
  it('explicitly reviews legacy hash-null PDF and pins bytes without GET backfill or silent integrity repair', async () => {
    const f = await fixture('fiscal_document', true);
    // Faithful pre-change metadata, not a fabricated hash to bypass native upload.
    await db.attachment.update({ where: { id: f.attachmentId }, data: { contentHash: null } });
    await publish(f); await download(f).expect(200);
    const row = await db.attachment.findUniqueOrThrow({ where: { id: f.attachmentId } });
    expect(row.contentHash).toBeNull();
    const changed = Buffer.from(bytes); changed[15] ^= 1; fs.writeFileSync(row.storageKey!, changed);
    await download(f).expect(409);
    expect((await db.attachment.findUniqueOrThrow({ where: { id: f.attachmentId } })).contentHash).toBeNull();
  });
  it('canonicalizes uppercase UUIDs so an identical confirmed retry returns its current publication', async () => {
    const f = await fixture(), prepared = await post(f, 'prepare', { attachmentId: f.attachmentId.toUpperCase() }).expect(201);
    const body = { ...prepared.body.confirmation, attachmentId: f.attachmentId.toUpperCase(), operationId: randomUUID().toUpperCase(), confirmed: true };
    const first = await post(f, 'confirm', body).expect(201);
    const retry = await post(f, 'confirm', body).expect(201);
    expect(retry.body).toEqual(first.body);
    expect(retry.body.operationId).toBe(body.operationId.toLowerCase());
  });
  it('concurrent confirmations have one revision winner and stale source review fails', async () => {
    const f = await fixture(); const prepared = await post(f, 'prepare', { attachmentId: f.attachmentId }).expect(201);
    const calls = [randomUUID(), randomUUID()].map(operationId => post(f, 'confirm', { ...prepared.body.confirmation, operationId, confirmed: true }));
    expect((await Promise.all(calls)).map(response => response.status).sort()).toEqual([201, 409]);
    const next = await post(f, 'prepare', { attachmentId: f.attachmentId }).expect(201);
    await db.fiscalDocument.update({ where: { id: f.id }, data: { docNo: 'CHANGED' } });
    await post(f, 'confirm', { ...next.body.confirmation, operationId: randomUUID(), confirmed: true }).expect(409);
    await download(f).expect(404);
  });
  it('all monetary/document identity changes revoke while unrelated timestamp changes remain downloadable', async () => {
    const f = await fixture('fiscal_document', true); await publish(f);
    await db.fiscalDocument.update({ where: { id: f.id }, data: { updatedAt: new Date('2030-01-01') } }); await download(f).expect(200);
    for (const patch of [{ docNo: 'INV-2' }, { docType: 'receipt' }, { currencyCode: 'USD' }, { totalAmount: '12.35' }, { vatAmount: '2.35' }, { issuedAt: new Date('2026-10-24') }, { companyName: 'Changed recipient' }]) {
      await db.fiscalDocument.update({ where: { id: f.id }, data: patch }); await download(f).expect(404); await publish(f);
    }
  });
  it('canonical reassignment, cancellation and suspended portal membership revoke delivery', async () => {
    const f = await fixture(); await publish(f);
    await db.salesOrder.update({ where: { id: f.orderId! }, data: { companyId: otherCompanyId } }); await download(f).expect(404);
    await db.salesOrder.update({ where: { id: f.orderId! }, data: { companyId } });
    await db.fiscalDocument.update({ where: { id: f.id }, data: { status: 'cancelled' } }); await download(f).expect(404);
    await db.fiscalDocument.update({ where: { id: f.id }, data: { status: 'issued' } });
    await db.portalUserTenant.update({ where: { portalUserId_tenantId: { portalUserId, tenantId } }, data: { status: 'suspended' } });
    await download(f, portalToken, true).expect(401);
    await db.portalUserTenant.update({ where: { portalUserId_tenantId: { portalUserId, tenantId } }, data: { status: 'active' } });
  });
  it('native file deletion preserves tenant tombstone, source deletion cascades, old confirmation cannot restore', async () => {
    const f = await fixture(), { body } = await publish(f);
    await run(() => attachments.deleteAttachment(f.attachmentId, actor));
    const row = await db.docPublishedArtifact.findFirst({ where: { tenantId, sourceId: f.id } });
    expect(row).toMatchObject({ tenantId, attachmentId: null }); await download(f).expect(404); await post(f, 'confirm', body).expect(409);
    await db.fiscalDocument.delete({ where: { id: f.id } });
    expect(await db.docPublishedArtifact.count({ where: { tenantId, sourceId: f.id } })).toBe(0);
  });
  it('missing bytes fail without retaining copies or rewriting hashes', async () => {
    const f = await fixture(); await publish(f);
    const file = await db.attachment.findFirstOrThrow({ where: { id: f.attachmentId, tenantId } });
    fs.unlinkSync(file.storageKey!); await download(f).expect(409);
    expect((await db.docPublishedArtifact.findFirstOrThrow({ where: { tenantId, sourceId: f.id } })).attachmentHash).toBe(file.contentHash);
  });
  it('actual privacy engine preserves a published operational fiscal PDF under existing policy', async () => {
    const f = await fixture(); await publish(f);
    const job = await db.dataErasureJob.create({ data: { tenantId, targetUserId: actor.id, targetEmail: `${actor.id}@example.invalid`, requestedBy: 'synthetic', status: 'completed' } });
    const guarded = wrapPrismaServiceWithTenantGuard(db), audit = new AuditService(guarded, context, requestContext);
    const residual = new PiiResidualErasureService(guarded, context, requestContext, audit, new EmailConnectorAccessService(guarded),
      {} as never, {} as never, undefined, undefined, undefined, undefined, auth);
    const files = new PiiFileErasureService(guarded, residual, audit);
    const human = <T>(fn: () => T) => run(() => requestContext.run({ requestId: randomUUID(), auth: { source: 'session', actorUserId: actor.id, authorizationEpoch: 0, sessionId: randomUUID() } }, fn));
    const prepared = await human(() => files.preview(job.id, { kind: 'local_files/v2', idempotencyKey: randomUUID(),
      files: [{ store: 'attachments', id: f.attachmentId, subjectConfirmed: true, notEvidence: true }] }, actor));
    expect(prepared.results[0]).toMatchObject({ state: 'preserved', reason: 'operational_or_unknown_parent_preserved' });
    const receipt = await human(() => files.confirm(job.id, prepared.operationId, { previewDigest: prepared.previewDigest }, actor));
    expect(receipt.results[0]).toMatchObject({ state: 'preserved', reason: 'operational_or_unknown_parent_preserved' });
    expect(await db.piiAnonymizationLog.count({ where: { tenantId, entityId: f.attachmentId } })).toBe(0);
    await download(f).expect(200);
  });
  it('database source exclusivity and tenant qualified references reject invalid associations', async () => {
    const f = await fixture(); await publish(f);
    const row = await db.docPublishedArtifact.findFirstOrThrow({ where: { tenantId, sourceId: f.id } });
    await expect(db.docPublishedArtifact.update({ where: { id: row.id }, data: { linkedDocumentId: randomUUID() } })).rejects.toThrow();
    await expect(db.docPublishedArtifact.update({ where: { id: row.id }, data: { tenantId: randomUUID() } })).rejects.toThrow();
    await expect(db.docPublishedArtifact.update({ where: { id: row.id }, data: { attachmentId: randomUUID() } })).rejects.toThrow();
  });
  it('rejects exact-parent mismatch, historical orders, foreign customer and employee permission loss', async () => {
    const f = await fixture(), foreign = await fixture();
    await post(f, 'prepare', { attachmentId: foreign.attachmentId }).expect(404);
    await publish(f);
    await db.fiscalDocument.update({ where: { id: f.id }, data: { companyId: otherCompanyId } });
    await post(f, 'prepare', { attachmentId: f.attachmentId }).expect(404); await download(f).expect(404);
    await db.fiscalDocument.update({ where: { id: f.id }, data: { companyId } });
    const historical = await db.salesOrder.create({ data: { tenantId, orderNo: `HIST-${randomUUID()}`, origin: 'external_history', status: 'historical_executed', companyId,
      customerCompanyName: 'Identical name', responsibleUserName: 'Synthetic', currencyCode: 'ILS', totalAmount: '12.34', promisedDate: '',
      linkedQuotationNo: '', linkedRfqNo: '', paymentTerms: '', incoterm: '', balanceSummary: '', nextAction: '',
      sourceType: 'customer_purchase_order', sourceIssuedAt: new Date('2020-01-01'), sourceDocumentHash: createHash('sha256').update(bytes).digest('hex'),
      sourceReference: `HIST-${randomUUID()}`, sourceReferenceNormalized: randomUUID(), historicalFactsJson: { executionAssessment: 'executed' },
      linesJson: [], fulfillmentJson: { reservedQty: 0, procuredQty: 0, deliveredQty: 0, openQty: 0 }, linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [] } });
    await db.fiscalDocument.update({ where: { id: f.id }, data: { entityId: historical.id } });
    await post(f, 'prepare', { attachmentId: f.attachmentId }).expect(404); await download(f).expect(404);
    await run(() => auth.updateRolePermissions(roleCode, { permissions: ['dashboard.read'] }, actor));
    try { await post(foreign, 'prepare', { attachmentId: foreign.attachmentId }).expect(403); }
    finally { await run(() => auth.updateRolePermissions(roleCode, { permissions }, actor)); }
  });
  it.each(['quotation', 'proforma_invoice', 'quotation_pdf'])('excludes linked %s instead of inferring aliases', async documentType => {
    const f = await fixture('linked_document'); await db.docLinkedDocument.update({ where: { id: f.id }, data: { documentType } });
    await post(f, 'prepare', { attachmentId: f.attachmentId }).expect(404); await download(f).expect(404);
  });
});

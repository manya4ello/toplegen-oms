import { randomUUID } from 'node:crypto';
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
import { PublicDocumentArtifactsController } from '../public-api/public-document-artifacts.controller';
import { AuthController } from '../auth/auth.controller';
import { ClaimCodeService } from '../auth/claim-code.service';
import { TurnstileService } from '../security/turnstile.service';
import { hashMcpOAuthSecret, mcpResourceUrl } from '../auth/mcp-oauth.constants';
import { artifactPreparedSchema, artifactStateSchema } from '../auth/document-artifact-api-contract';
import { spawn } from 'node:child_process';
import type { ArtifactSourceKind } from './document-artifact.dto';




jest.mock('../procurement/supplier-document-extraction.service', () => ({ SupplierDocumentExtractionService: class {} }));
jest.mock('../ai/ai-client.factory', () => ({ AiClientFactory: class {} }));
jest.mock('../inbox/inbox.service', () => ({ InboxService: class {} }));

jest.setTimeout(120_000);
const mcpScript = `
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createRemoteMcpApp } from './src/http.ts';
let raw = ''; for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw), nativeFetch = globalThis.fetch;
let writes = 0;
globalThis.fetch = async (url, init) => {
  const writing = String(url).startsWith(input.baseUrl + '/api/v1/') && init?.method === 'POST';
  if (writing) writes++;
  const response = await nativeFetch(url, init);
  if (writing && input.loseAcknowledgement) { await response.arrayBuffer(); throw new TypeError('Synthetic lost acknowledgement after native response'); }
  return response;
};
// Native HTTP transport, native registry and default OAuth validation against /auth/me.
const app = createRemoteMcpApp({ apiBaseUrl: input.baseUrl, resourceUrl: 'http://127.0.0.1/mcp' });
const listener = app.listen(0, '127.0.0.1');
await new Promise(resolve => listener.once('listening', resolve));
const caller = new Client({ name: 'artifact-parity', version: '1' });
try {
  await caller.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + listener.address().port + '/mcp'), { requestInit: { headers: { Authorization: 'Bearer ' + input.token } } }));
  const result = await caller.callTool({ name: input.name, arguments: input.arguments });
  process.stdout.write(JSON.stringify({ result, writes }));
} finally { await caller.close(); await new Promise(resolve => listener.close(resolve)); }
`;

const describePg = process.env.FEAT106_ARTIFACT_PUBLIC_PG_TESTS === 'true' ? describe : describe.skip;
describePg('FEAT106 public HTTP and genuine MCP SDK artifact parity', () => {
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
  let employeeToken: string, session: string, portalToken: string, oauth: string;
  const clientId = 'tpl_mcp_client_' + randomUUID();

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
    oauth = `tpl_mcp_at_${randomUUID()}`;
    await db.mcpOAuthClient.create({ data: { clientId, clientName: 'Synthetic artifact parity', redirectUris: ['http://127.0.0.1/callback'] } });
    await db.mcpOAuthGrant.create({ data: { clientId, tenantId, userId: actor.id,
      accessTokenHash: hashMcpOAuthSecret(oauth), refreshTokenHash: hashMcpOAuthSecret(randomUUID()), tokenPrefix: oauth.slice(0, 20),
      resource: mcpResourceUrl(), scope: 'mcp:tools', accessExpiresAt: new Date(Date.now() + 3600000), refreshExpiresAt: new Date(Date.now() + 86400000) } });
    const password = 'Synthetic-artifact-proof-2026!';
    await db.portalUser.create({ data: { id: portalUserId, email: `${portalUserId}@example.invalid`, name: 'Synthetic customer', passwordHash: hashPassword(password) } });
    await db.portalUserTenant.create({ data: { portalUserId, tenantId, companyId, companyName: 'Identical name', status: 'active', lang: 'en' } });
    const portalAuth = new PortalAuthService(db, { check: async () => ({ locked: false }), record: async () => undefined } as never, profile);
    session = (await portalAuth.login(`${portalUserId}@example.invalid`, password)).token;
    const principal = (await portalAuth.authenticateBearerToken(session)).principal;
    portalToken = (await run(() => portalAuth.createApiToken(principal, { name: 'Synthetic artifact download' }))).token;
    const portal = new PortalService(guarded, portalAuth, {} as never, attachments, context, {} as never, service);
    const module = await Test.createTestingModule({ controllers: [PublicDocumentArtifactsController, AuthController, PortalController, PortalPublicApiController],
      providers: [AuthGuard, PermissionsGuard, PortalAuthGuard,
        { provide: ClaimCodeService, useValue: {} }, { provide: TurnstileService, useValue: {} },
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
      await db.mcpOAuthGrant.deleteMany({ where: { tenantId } });
      await db.mcpOAuthClient.deleteMany({ where: { clientId } });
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

    const source = kind === 'fiscal_document'
      ? await db.fiscalDocument.create({ data: { tenantId, provider: 'synthetic', externalId: randomUUID(), docType: 'tax_invoice', docNo: 'INV-1', companyId,
        companyName: 'Identical name', entityType: order ? 'sales_order' : null, entityId: order?.id ?? null, currencyCode: 'ILS', totalAmount: '12.34', vatAmount: '2.34', issuedAt: new Date('2026-10-23'), rawJson: {} } })
      : await db.docLinkedDocument.create({ data: { tenantId, entityType: 'sales_order', entityId: order!.id, documentType: 'invoice', documentNo: 'LINK-1', title: 'Invoice', status: 'issued', fileCount: 0, updatedAtText: '' } });
    const attachment = await run(() => attachments.uploadBinary({ entityType: order ? 'sales_order' : 'company', entityId: order?.id ?? companyId },
      { originalname: 'reviewed.pdf', mimetype: 'application/pdf', size: bytes.length, buffer: bytes } as Express.Multer.File, actor));
    return { kind, id: source.id, orderId: order?.id, attachmentId: attachment.id };
  }
  const url = (f: { kind: string; id: string }) => `/api/v1/documents/artifacts/${f.kind}/${f.id}`;
  const post = (f: { kind: string; id: string }, verb: string, body: unknown, token = employeeToken) => request(app.getHttpServer()).post(`${url(f)}/${verb}`).set('Authorization', `Bearer ${token}`).send(body);
  async function publish(f: Awaited<ReturnType<typeof fixture>>) {
    const prepared = await post(f, 'prepare', { attachmentId: f.attachmentId }).expect(201);
    artifactPreparedSchema.parse(prepared.body);
    const body = { ...prepared.body.confirmation, operationId: randomUUID(), confirmed: true };
    const result = await post(f, 'confirm', body).expect(201);
    artifactStateSchema.parse(result.body);
    return { body, result: result.body };
  }
  function download(f: { kind: string; id: string }, token = session, publicApi = false) {
    return request(app.getHttpServer()).get(`/portal${publicApi ? '/api/v1' : ''}/documents/${f.kind}/${f.id}/download`).set('Authorization', `Bearer ${token}`);
  }
  async function mcp(name: string, args: Record<string, unknown>, loseAcknowledgement = false) {
    const baseUrl = await app.getUrl();
    return new Promise<{ result: { structuredContent?: any; isError?: boolean }; writes: number }>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', mcpScript], {
        cwd: path.resolve(__dirname, '../../../../packages/mcp'), env: { ...process.env, TSX_DISABLE_CACHE: '1' }, stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '', stderr = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('Artifact SDK child timed out')); }, 25000);
      child.stdout.on('data', chunk => { stdout += chunk.toString(); });
      child.stderr.on('data', chunk => { stderr += chunk.toString(); });
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0) reject(new Error(`Artifact SDK child failed (${code}): ${stderr}`));
        else { try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); } }
      });
      child.stdin.end(JSON.stringify({ baseUrl, token: oauth, name, arguments: args, loseAcknowledgement }));
    });
  }

  it('public PAT list/candidates/prepare/confirm → portal token exact bytes, GET and withdrawal', async () => {
    const f = await fixture();
    const listed = await request(app.getHttpServer()).get(`/api/v1/documents/artifacts/${f.kind}`).set('Authorization', `Bearer ${employeeToken}`).expect(200);
    expect(listed.body.items.some((row: any) => row.source.id === f.id)).toBe(true);
    const candidates = await request(app.getHttpServer()).get(`${url(f)}/candidates`).set('Authorization', `Bearer ${employeeToken}`).expect(200);
    expect(candidates.body.items.map((row: any) => row.id)).toContain(f.attachmentId);
    const p = await post(f, 'prepare', { attachmentId: f.attachmentId }).expect(201);
    expect(await db.docPublishedArtifact.count({ where: { tenantId, sourceId: f.id } })).toBe(0);
    await post(f, 'confirm', { ...p.body.confirmation, operationId: randomUUID() }).expect(400);
    const { body, result } = await publish(f);
    expect((await download(f, portalToken, true).expect(200)).body).toEqual(bytes);
    expect((await request(app.getHttpServer()).get(url(f)).query({ operationId: body.operationId }).set('Authorization', `Bearer ${employeeToken}`).expect(200)).body.operationState).toBe('applied_current');
    await post(f, 'confirm', { ...body, operationId: randomUUID() }).expect(409);
    await post(f, 'unpublish', { operationId: randomUUID(), expectedRevision: result.revision, sourceUpdatedAt: result.source.updatedAt, sourceFingerprint: result.source.fingerprint, confirmed: true }).expect(201);
    await download(f).expect(404); await post(f, 'confirm', body).expect(409);
    const row = await db.docPublishedArtifact.findFirstOrThrow({ where: { tenantId, sourceId: f.id } });
    expect(row.attachmentId).toBeNull(); expect(row.revision).toBe(2);
  });
  it('native OAuth SDK registry prepares/publishes linked document; lost acknowledgement recovers by GET only', async () => {
    const f = await fixture('linked_document'); const address = { kind: f.kind, sourceId: f.id };
    const p = await mcp('document_artifact_prepare', { ...address, selection: { attachmentId: f.attachmentId } });
    expect(p.result.isError).not.toBe(true); expect(p.writes).toBe(1);
    const prepared = artifactPreparedSchema.parse(p.result.structuredContent.result);
    expect(await db.docPublishedArtifact.count({ where: { tenantId, sourceId: f.id } })).toBe(0);
    const confirmation = { ...prepared.confirmation, operationId: randomUUID(), confirmed: true };
    const missing = await mcp('document_artifact_confirm', { ...address, confirmation: { ...confirmation, confirmed: false } });
    expect(missing.result.isError).toBe(true); expect(missing.writes).toBe(0);
    const applied = await mcp('document_artifact_confirm', { ...address, confirmation }, true);
    expect(applied.result.isError).toBe(true); expect(applied.writes).toBe(1);
    expect(applied.result.structuredContent.outcome).toBe('uncertain');
    const recovered = await mcp('document_artifact_get', { ...address, operationId: confirmation.operationId });
    expect(recovered.writes).toBe(0); expect(recovered.result.isError).not.toBe(true);
    const state = artifactStateSchema.parse(recovered.result.structuredContent.result);
    expect(state.operationState).toBe('applied_current'); expect(state.revision).toBe(1);
    expect((await download(f, portalToken, true).expect(200)).body).toEqual(bytes);
    const withdrawal = await mcp('document_artifact_unpublish', { ...address, confirmation: { operationId: randomUUID(), expectedRevision: state.revision, sourceUpdatedAt: state.source.updatedAt, sourceFingerprint: state.source.fingerprint, confirmed: true } });
    expect(withdrawal.result.isError).not.toBe(true); expect(withdrawal.writes).toBe(1);
    const replay = await mcp('document_artifact_confirm', { ...address, confirmation });
    expect(replay.result.isError).toBe(true); expect(replay.result.structuredContent.status).toBe(409);
    await download(f).expect(404);
  });
  it('current read-only role, foreign source and portal credentials cannot publish or discover candidates', async () => {
    const f = await fixture();
    for (const token of [session, portalToken]) {
      await post(f, 'prepare', { attachmentId: f.attachmentId }, token).expect(401);
      await post(f, 'confirm', {}, token).expect(401);
    }
    const foreignTenant = randomUUID(), foreignCompany = randomUUID(), foreignSource = randomUUID();
    await db.tenant.create({ data: { id: foreignTenant, slug: `artifact-foreign-${foreignTenant}`, name: 'Synthetic foreign', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    try {
      await db.crmCompany.create({ data: { id: foreignCompany, tenantId: foreignTenant, legalName: 'Foreign', displayName: 'Foreign' } });
      await db.fiscalDocument.create({ data: { id: foreignSource, tenantId: foreignTenant, provider: 'synthetic', externalId: randomUUID(), docType: 'tax_invoice', docNo: 'FOREIGN', companyId: foreignCompany, companyName: 'Foreign', currencyCode: 'ILS', totalAmount: '1', issuedAt: new Date('2026-10-23'), rawJson: {} } });
      await post({ ...f, id: foreignSource }, 'prepare', { attachmentId: f.attachmentId }).expect(404);
      const denied = await mcp('document_artifact_get', { kind: f.kind, sourceId: foreignSource });
      expect(denied.result.isError).toBe(true); expect(denied.result.structuredContent.status).toBe(404);
    } finally {
      await db.fiscalDocument.deleteMany({ where: { tenantId: foreignTenant } });
      await db.crmCompany.deleteMany({ where: { tenantId: foreignTenant } });
      await db.tenant.deleteMany({ where: { id: foreignTenant } });
    }
    await request(app.getHttpServer()).get(url(f)).query({ operationId: [randomUUID(), randomUUID()] }).set('Authorization', `Bearer ${employeeToken}`).expect(400);
    await run(() => auth.updateRolePermissions(roleCode, { permissions: ['dashboard.read'] }, actor));
    try {
      await post(f, 'prepare', { attachmentId: f.attachmentId }).expect(403);
      const denied = await mcp('document_artifact_prepare', { kind: f.kind, sourceId: f.id, selection: { attachmentId: f.attachmentId } });
      expect(denied.result.isError).toBe(true); expect(denied.result.structuredContent.status).toBe(403);
    } finally { await run(() => auth.updateRolePermissions(roleCode, { permissions }, actor)); }
    expect(await db.docPublishedArtifact.count({ where: { tenantId, sourceId: f.id } })).toBe(0);
  });
});


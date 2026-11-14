import { InboxExtractionActionsService } from '../src/inbox/inbox-extraction-actions.service';
import { createHmac, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { PublicInboxController } from '../src/public-api/public-inbox.controller';
import { InboxService } from '../src/inbox/inbox.service';
import { InboxOutcomeService } from '../src/inbox/inbox-outcome.service';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { AuthGuard } from '../src/auth/auth.guard';
import { PermissionsGuard } from '../src/auth/permissions.guard';
import { AuthService } from '../src/auth/auth.service';
import { signToken } from '../src/auth/auth.token';
import type { AuthUser, PermissionCode } from '../src/auth/auth.types';
import { TenantContextService } from '../src/common/tenant-context.service';
import { RequestContextService } from '../src/common/request-context.service';
import { DeploymentProfileService } from '../src/common/deployment-profile.service';
import { PrismaService } from '../src/database/prisma.service';
import { AuditService } from '../src/users/audit.service';
import { EmailConnectorAccessService } from '../src/email/email-connector-access.service';
import { AttachmentsService } from '../src/attachments/attachments.service';
import { InboxExtractionService } from '../src/inbox/inbox-extraction.service';
import { InboxExtractionController } from '../src/inbox/inbox-extraction.controller';
import { InboxExtractionReviewService } from '../src/inbox/inbox-extraction-review.service';
import { InboxExtractionSourceService } from '../src/inbox/extraction/inbox-extraction-source.service';
import { buildExtractionReviewBaseline } from '../src/inbox/extraction/inbox-extraction-review-snapshot';
import { senderMetadataHash } from '../src/inbox/extraction/inbox-candidates-receipt';
import { EmailExtractionSettingsService } from '../src/settings/email-extraction-settings.service';

// Genuine signed/PAT/portal guards + PostgreSQL. No guard/authority override.
// Fixtures directly seed synthetic bounded originals; this suite invokes no
// extraction/provider and makes no live quality/billing claim.
// Opt in with FEAT066_INBOX_EXTRACTION_REVIEW_PUBLIC_E2E=true,
// DATABASE_AUTO_CONNECT=true, TENANT_GUARD_GLOBAL=true and equal
// DATABASE_URL/TEST_POSTGRES_URL on an owned disposable all-migration DB.
// Existing packages/mcp tsx/SDK are required for real SDK→HTTP→service→PG proof.
const describePg =
  process.env.FEAT066_INBOX_EXTRACTION_REVIEW_PUBLIC_E2E === 'true'
    ? describe
    : describe.skip;
const mcpScript = `
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { registerToplegenTools } from './src/tools.ts';
import { ToplegenClient } from './src/client.ts';
let raw = ''; for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw);
const nativeFetch = globalThis.fetch;
let writes = 0;
globalThis.fetch = async (url, init) => {
  const writing = init?.method === 'POST' || init?.method === 'PATCH';
  if (writing) writes++;
  const response = await nativeFetch(url, init);
  if (writing && input.loseAcknowledgement) {
    await response.text();
    throw new TypeError('Synthetic response lost after server commit');
  }
  return response;
};
const server = new McpServer({ name: 'feat066-public-proof', version: '1' });
registerToplegenTools(server, new ToplegenClient({ baseUrl: input.baseUrl, token: input.token, authMode: input.authMode ?? 'tenant' }), input.authMode ?? 'tenant');
const client = new Client({ name: 'feat066-proof-client', version: '1' });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
try {
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const result = input.list ? await client.listTools() : await client.callTool({ name: input.name, arguments: input.arguments });
  process.stdout.write(JSON.stringify({ result, writes }));
} finally { await client.close(); await server.close(); }
`;

describePg('FEAT-066 public review actual credentials, MCP SDK and PostgreSQL', () => {
  jest.setTimeout(30_000);
  const tenantId = randomUUID(),
    foreignTenantId = randomUUID();
  const slug = (id: string) => `review-${id.replace(/-/g, '').slice(0, 22)}`;
  const operatorRole = `review-http-operator-${tenantId}`,
    readerRole = `review-http-reader-${tenantId}`,
    productRole = `review-http-product-${tenantId}`;
  const secret = `synthetic-review-${randomUUID()}`,
    oldSecret = process.env.AUTH_SESSION_SECRET;
  const profile = new DeploymentProfileService({
    DEPLOYMENT_PROFILE: 'single_company',
    NODE_ENV: 'test',
    SINGLE_COMPANY_TENANT_NAME: 'Synthetic',
    SINGLE_COMPANY_TENANT_SLUG: slug(tenantId),
  });
  const tenant = new TenantContextService(profile),
    context = new RequestContextService();
  const operator: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: `review-${tenantId}`,
    displayName: 'Review HTTP operator',
    roles: [operatorRole],
    permissions: [],
  };
  const reader: AuthUser = {
    ...operator,
    id: randomUUID(),
    login: `reader-${tenantId}`,
    roles: [readerRole],
  };
  const run = <T>(fn: () => T) => tenant.run(tenantId, fn);
  let prisma: PrismaService,
    audit: AuditService,
    source: InboxExtractionSourceService,
    auth: AuthService,
    app: INestApplication,
    pat: string,
    readerPat: string;
  const extraction = {
    extractMessage: jest.fn(() => {
      throw new Error('Review must not extract');
    }),
    getExtraction: jest.fn(),
  };
  beforeAll(async () => {
    if (
      !process.env.DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL ||
      process.env.DATABASE_AUTO_CONNECT !== 'true'
    )
      throw new Error(
        'Review HTTP proof requires explicit disposable DATABASE_URL/TEST_POSTGRES_URL',
      );
    process.env.AUTH_SESSION_SECRET = secret;
    profile.selectTenant(tenantId);
    prisma = new PrismaService(tenant);
    await prisma.connectIfConfigured();
    for (const id of [tenantId, foreignTenantId])
      await prisma.tenant.create({
        data: {
          id,
          slug: slug(id),
          name: 'Review HTTP synthetic',
          trialEndsAt: new Date('2030-01-01'),
          isTestTenant: true,
        },
      });
    const permissions: PermissionCode[] = [
      'inbox.read',
      'products.read',
      'inbox.write',
      'companies.read',
    ];
    await run(() =>
      prisma.authRole.createMany({
        data: [
          {
            tenantId,
            code: operatorRole,
            displayName: 'Manual reviewer',
            description: 'Synthetic',
            isSystem: false,
            permissionsJson: permissions,
          },
          {
            tenantId,
            code: readerRole,
            displayName: 'Reader',
            description: 'Synthetic',
            isSystem: false,
            permissionsJson: ['inbox.read', 'products.read'],
          },
          {
            tenantId,
            code: productRole,
            displayName: 'Product reviewer',
            description: 'Synthetic',
            isSystem: false,
            permissionsJson: ['inbox.read', 'products.read', 'inbox.write'],
          },
        ],
      }),
    );
    for (const actor of [operator, reader])
      await run(() =>
        prisma.authUser.create({
          data: {
            id: actor.id,
            tenantId,
            login: actor.login,
            displayName: actor.displayName,
            rolesJson: actor.roles,
            permissionsJson: ['ai.use'],
          },
        }),
      );
    audit = new AuditService(prisma, tenant, context);
    auth = new AuthService(
      prisma,
      audit,
      {} as never,
      tenant,
      {} as never,
      {} as never,
      undefined,
      profile,
    );
    await run(() => auth.reloadFromDb());
    const actual = await run(() =>
      auth.getCurrentUser(signToken(operator, secret)),
    );
    expect(actual.permissions).not.toContain('ai.use');
    operator.permissions = actual.permissions;
    reader.permissions = (
      await run(() => auth.getCurrentUser(signToken(reader, secret)))
    ).permissions;
    pat = (
      await run(() =>
        auth.createApiToken(actual, { name: 'Synthetic review proof' }, undefined, { source: 'session', actorUserId: (actual).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 }),
      )
    ).token;
    readerPat = (
      await run(() =>
        auth.createApiToken(reader, { name: 'Synthetic review reader' }, undefined, { source: 'session', actorUserId: (reader).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 }),
      )
    ).token;
    const access = new EmailConnectorAccessService(prisma),
      attachments = new AttachmentsService(
        prisma,
        audit,
        tenant,
        undefined,
        access,
      );
    source = new InboxExtractionSourceService(
      prisma,
      attachments,
      {} as never,
      access,
    );
    const review = new InboxExtractionReviewService(
      prisma,
      source,
      access,
      attachments,
      audit,
      new EmailExtractionSettingsService(prisma, tenant, audit),
    );
    const module = await Test.createTestingModule({
      controllers: [InboxExtractionController, PublicInboxController],
      providers: [
        { provide: InboxService, useValue: {} },
        { provide: InboxOutcomeService, useValue: {} },
        AuthGuard,
        PermissionsGuard,
        {
          provide: AuthService,
          useValue: {
            authenticateBearerToken: auth.authenticateBearerToken.bind(auth),
          },
        },
        { provide: RequestContextService, useValue: context },
        { provide: InboxExtractionService, useValue: extraction },
        { provide: InboxExtractionActionsService, useValue: {} },
        { provide: InboxExtractionReviewService, useValue: review },
      ],
    }).compile();
    app = module.createNestApplication();
    app.use((_req: unknown, _res: unknown, next: () => void) =>
      tenant.run(tenantId, () =>
        context.run({ requestId: `review-${randomUUID()}` }, next),
      ),
    );
    await app.listen(0, '127.0.0.1');
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await prisma?.$disconnect();
      if (oldSecret === undefined) delete process.env.AUTH_SESSION_SECRET;
      else process.env.AUTH_SESSION_SECRET = oldSecret;
    }
  });
  async function fixture() {
    return run(async () => {
      const connector = await prisma.emailConnector.create({
        data: {
          tenantId,
          provider: 'GOOGLE',
          providerMailboxId: randomUUID(),
          ownership: 'ORGANIZATION',
          lifecycle: 'ACTIVE',
          canonicalEmail: `review-${randomUUID()}@example.com`,
        },
      });
      const grants = [];
      for (const actor of [operator, reader])
        grants.push(
          await prisma.emailConnectorGrant.create({
            data: {
              tenantId,
              connectorId: connector.id,
              userId: actor.id,
              canRead: true,
            },
          }),
        );
      const thread = await prisma.salesIntakeThread.create({
        data: {
          tenantId,
          sourceType: 'email',
          subject: 'Review HTTP synthetic',
          status: 'new',
        },
      });
      const message = await prisma.salesIntakeMessage.create({
        data: {
          threadId: thread.id,
          direction: 'incoming',
          channel: 'email',
          connectorId: connector.id,
          senderText: 'sender@example.com',
          bodyText: 'SKU',
          receivedAt: new Date(),
          emailAttachmentDescriptorCount: 0,
          emailAttachmentDescriptorHash: 'empty',
          emailAttachmentDescriptorStatus: 'accepted',
          emailAttachmentDescriptorSealedAt: new Date(),
          emailAttachmentDeclaredTotalSize: 0n,
        },
      });
      const snapshot = await source.captureSnapshot(
        thread.id,
        message.id,
        operator,
      );
      const receipt = {
        ...source.toSnapshotJson(
          snapshot,
          {
            sourceHash: snapshot.sourceHash,
            sourceSchemaVersion: snapshot.sourceSchemaVersion,
            sourceCoverage: {
              status: 'complete',
              declaredAttachmentCount: 0,
              representedAttachmentCount: 0,
              unrepresentedAttachmentCount: 0,
              sources: [],
            },
            windows: [],
            inputCharCount: 3,
            inputTruncated: false,
            outcome: 'ready',
          },
          1,
        ),
        matching: {
          schemaVersion: 1,
          matcherVersion: 'inbox-candidates-v1',
          policy: null,
          policyStatus: 'unavailable',
          sender: {
            schemaVersion: 1,
            senderHash: senderMetadataHash('sender@example.com'),
            status: 'not_evaluated',
            reason: 'companies_permission_required',
          },
          rerank: { status: 'not_requested', reason: null },
        },
      };
      const job = await prisma.emailExtractionJob.create({
        data: {
          tenantId,
          threadId: thread.id,
          messageId: message.id,
          requestedByUserId: operator.id,
          generation: 1,
          sourceSchemaVersion: 2,
          sourceContentHash: snapshot.sourceHash,
          sourceSnapshotJson: receipt as Prisma.InputJsonObject,
          status: 'completed',
          completedAt: new Date(),
          promptVersion: 'synthetic-http-review',
          inputCharCount: 3,
        },
      });
      const item = await prisma.emailExtractedItem.create({
        data: {
          tenantId,
          jobId: job.id,
          ordinal: 0,
          rawText: 'SKU',
          sku: 'SKU',
          quantity: '2',
          confidence: '0.9',
          matchStatus: 'not_found',
          sourceEvidenceJson: {
            sourceId: 'body',
            windowId: 'body:w0',
            quote: 'SKU',
            start: 0,
            end: 3,
            segments: [],
          },
          matchCandidatesJson: {
            schemaVersion: 1,
            matcherVersion: 'inbox-candidates-v1',
            matching: {
              schemaVersion: 1,
              outcome: 'unknown',
              reason: 'policy_unavailable',
            },
            rerank: null,
            candidates: [],
            truncated: false,
          },
        },
      });
      const stored = await prisma.emailExtractionJob.findFirstOrThrow({
        where: { tenantId, id: job.id },
        include: { items: true },
      });
      const baseline = await prisma.emailExtractionReview.create({
        data: {
          tenantId,
          jobId: job.id,
          generation: 1,
          sourceSchemaVersion: 2,
          sourceContentHash: snapshot.sourceHash,
          completedAt: job.completedAt,
          ...buildExtractionReviewBaseline(stored),
        },
      });
      return {
        threadId: thread.id,
        messageId: message.id,
        jobId: job.id,
        itemId: item.id,
        reviewId: baseline.id,
        grants,
        sourceHash: snapshot.sourceHash,
      };
    });
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const url = (f: Pick<Fixture, 'threadId' | 'messageId'>) =>
    `/api/v1/inbox/${f.threadId}/messages/${f.messageId}/extraction/review`;
  const get = async (f: Fixture, token = pat, query = '') =>
    (
      await request(app.getHttpServer())
        .get(url(f) + query)
        .set('Authorization', `Bearer ${token}`)
        .expect(200)
    ).body;
  const command = (f: Fixture, extra = {}) => ({
    operationId: randomUUID(),
    expectedGeneration: 1,
    expectedSourceHash: f.sourceHash,
    expectedRevision: 0,
    command: 'item',
    itemId: f.itemId,
    expectedItemRevision: 0,
    action: 'accept',
    productChoice: { kind: 'unresolved' },
    ...extra,
  });
  const post = (f: Fixture, body: unknown, token = pat) =>
    request(app.getHttpServer())
      .post(url(f))
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  async function loseAcknowledgement(f: Fixture, body: unknown) {
    const response = await fetch((await app.getUrl()) + url(f), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pat}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    await response.arrayBuffer();
    // The client wrapper loses the response after the actual guarded HTTP
    // request finishes. It never issues a retry, matching the U3/U4 contract.
    throw new TypeError(
      'Synthetic acknowledgement lost after actual HTTP response',
    );
  }

  it('signed human and PAT share exact durable objects; saves without ai.use or paid work', async () => {
    const f = await fixture();
    const before = await get(f);
    const prepare = jest.spyOn(source, 'prepare');
    expect(await get(f, signToken(operator, secret))).toEqual(before);
    const saved = await post(
      f,
      command(f, {
        facts: {
          quantity: null,
          unitPrice: '999999999999.123456',
          description: null,
        },
      }),
      signToken(operator, secret),
    ).expect(201);
    expect(saved.body).toMatchObject({
      reviewId: f.reviewId,
      revision: 1,
      quality: { extracted: 1, corrected: 1, coverage: 1 },
    });
    expect((await get(f)).state.items[0]).toMatchObject({
      facts: { quantity: null, unitPrice: '999999999999.123456' },
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(extraction.extractMessage).not.toHaveBeenCalled();
  });
  it('enforces real read/write permissions and strict parser before mutations', async () => {
    const f = await fixture();
    await get(f, readerPat);
    await post(f, command(f), readerPat).expect(403);
    await post(f, { ...command(f), actorId: operator.id }).expect(400);
    await request(app.getHttpServer())
      .get(url(f) + '?limit=101')
      .set('Authorization', `Bearer ${pat}`)
      .expect(400);
    await request(app.getHttpServer()).get(url(f)).expect(401);
    expect((await get(f)).revision).toBe(0);
  });
  it('denies actual portal/foreign credentials and foreign/outgoing resources without mutation', async () => {
    const f = await fixture();
    const payload = Buffer.from(
      JSON.stringify({
        type: 'portal',
        sub: reader.id,
        activeTenantId: tenantId,
        exp: Math.floor(Date.now() / 1000) + 300,
      }),
    ).toString('base64url');
    const portal = `${payload}.${createHmac('sha256', `portal:${secret}`).update(payload).digest('base64url')}`;
    await post(f, command(f), portal).expect(401);
    await post(
      f,
      command(f),
      signToken({ ...operator, tenantId: foreignTenantId }, secret),
    ).expect(401);
    await request(app.getHttpServer())
      .get(url({ threadId: randomUUID(), messageId: randomUUID() }))
      .set('Authorization', `Bearer ${pat}`)
      .expect(404);
    const outgoing = await run(
      async () =>
        await prisma.salesIntakeMessage.create({
          data: {
            threadId: f.threadId,
            connectorId: f.grants[0]!.connectorId,
            channel: 'email',
            direction: 'outgoing',
            bodyText: 'Separate outgoing HTTP synthetic message',
            receivedAt: new Date(),
          },
        }),
    );
    await post({ ...f, messageId: outgoing.id }, command(f)).expect(404);
    expect(
      await run(() =>
        prisma.emailExtractionReviewRevision.count({
          where: { tenantId, reviewId: f.reviewId },
        }),
      ),
    ).toBe(0);
  });
  it('revalidates current mailbox grants and stale role authority for previously issued PATs', async () => {
    const f = await fixture();
    await run(() =>
      prisma.emailConnectorGrant.updateMany({
        where: { tenantId, id: f.grants[0]!.id },
        data: { isActive: false },
      }),
    );
    await post(f, command(f)).expect(403);
    await run(() =>
      prisma.emailConnectorGrant.updateMany({
        where: { tenantId, id: f.grants[0]!.id },
        data: { isActive: true },
      }),
    );
    await run(() =>
      prisma.authUser.updateMany({
        where: { tenantId, id: operator.id },
        data: { rolesJson: [readerRole] },
      }),
    );
    try {
      await post(f, command(f)).expect(403);
    } finally {
      await run(() =>
        prisma.authUser.updateMany({
          where: { tenantId, id: operator.id },
          data: { rolesJson: [operatorRole] },
        }),
      );
    }
    expect((await get(f)).revision).toBe(0);
  });
  it('recovers a discarded committed acknowledgement and exact replay once; distinguishes409 conflicts', async () => {
    const f = await fixture();
    const cmd = command(f);
    await expect(loseAcknowledgement(f, cmd)).rejects.toThrow(
      'Synthetic acknowledgement lost',
    );
    expect(
      (await get(f, pat, `?operationId=${cmd.operationId}`)).operation,
    ).toMatchObject({ status: 'committed', operationId: cmd.operationId });
    await post(f, cmd).expect(201);
    const changed = await post(f, { ...cmd, facts: { quantity: '3' } }).expect(
      409,
    );
    expect(changed.body.code).toBe('EMAIL_REVIEW_OPERATION_REUSED');
    const stale = await post(f, { ...cmd, operationId: randomUUID() }).expect(
      409,
    );
    expect(stale.body.code).toBe('EMAIL_REVIEW_REVISION_CHANGED');
    expect(
      await run(() =>
        prisma.emailExtractionReviewRevision.count({
          where: { tenantId, reviewId: f.reviewId },
        }),
      ),
    ).toBe(1);
  });
  it('projects history/state/receipt/quality through current CRM permissions and preserves unseen sender state', async () => {
    const f = await fixture();
    const company = await run(() =>
      prisma.crmCompany.create({
        data: {
          tenantId,
          legalName: 'PRIVATE-CRM-LABEL',
          displayName: 'PRIVATE-CRM-LABEL',
        },
      }),
    );
    const operationId = randomUUID();
    await post(f, {
      operationId,
      expectedGeneration: 1,
      expectedSourceHash: f.sourceHash,
      expectedRevision: 0,
      command: 'counterparty',
      expectedCounterpartyRevision: 0,
      expectedSenderHash: senderMetadataHash('sender@example.com'),
      choice: {
        kind: 'company',
        companyId: company.id,
        contactId: null,
        selection: 'manual',
      },
      reason: 'PRIVATE-CRM-NOTE',
    }).expect(201);
    const original = await run(() =>
      prisma.emailExtractionReview.findFirstOrThrow({
        where: { tenantId, id: f.reviewId },
      }),
    );
    await run(() =>
      prisma.authUser.updateMany({
        where: { tenantId, id: operator.id },
        data: { rolesJson: [productRole] },
      }),
    );
    try {
      const current = await get(f, pat, `?operationId=${operationId}`);
      const serialized = JSON.stringify(current);
      expect(serialized).not.toContain(company.id);
      expect(serialized).not.toContain('PRIVATE-CRM');
      expect(current.quality).not.toHaveProperty('counterpartyInterventions');
      await post(f, command(f, { expectedRevision: 1 })).expect(201);
      const after = await run(() =>
        prisma.emailExtractionReview.findFirstOrThrow({
          where: { tenantId, id: f.reviewId },
        }),
      );
      expect(
        (after.currentStateJson as Prisma.JsonObject).counterparty,
      ).toEqual((original.currentStateJson as Prisma.JsonObject).counterparty);
    } finally {
      await run(() =>
        prisma.authUser.updateMany({
          where: { tenantId, id: operator.id },
          data: { rolesJson: [operatorRole] },
        }),
      );
    }
  });
  it('503 preserves unknown operation identity after actual rollback and canonical absence stays not_observed', async () => {
    const f = await fixture();
    const cmd = command(f);
    jest
      .spyOn(audit, 'recordEventDurably')
      .mockRejectedValueOnce(new Error('Synthetic audit persistence failure'))
      .mockRejectedValueOnce(new Error('Synthetic SDK audit persistence failure'));
    const result = await post(f, cmd).expect(503);
    expect(result.body).toMatchObject({
      code: 'EMAIL_REVIEW_PERSISTENCE_UNAVAILABLE',
      acknowledgement: 'unknown',
      operationId: cmd.operationId,
    });
    const sdk = await mcp('inbox_extraction_review_update', { threadId: f.threadId, messageId: f.messageId, confirmed: true, reviewCommand: cmd });
    expect(sdk.writes).toBe(1);
    expect(sdk.result.isError).toBe(true);
    expect(sdk.result.structuredContent).toMatchObject({ status: 503, outcome: 'uncertain', operationId: cmd.operationId, reviewCommand: cmd,
      error: { code: 'EMAIL_REVIEW_PERSISTENCE_UNAVAILABLE', acknowledgement: 'unknown', operationId: cmd.operationId },
      recovery: { tool: 'inbox_extraction_review_get', method: 'GET', arguments: { threadId: f.threadId, messageId: f.messageId, operationId: cmd.operationId } } });
    const current = await get(f, pat, `?operationId=${cmd.operationId}`);
    expect(current.operation).toMatchObject({ status: 'not_observed' });
    expect(current.revision).toBe(0);
    expect(
      await run(() =>
        prisma.emailExtractionReviewRevision.count({
          where: { tenantId, reviewId: f.reviewId },
        }),
      ),
    ).toBe(0);
  });
  it('manual review creates no canonical/business records and never dispatches extraction', async () => {
    const f = await fixture();
    const before = await canonicalCounts();
    await post(f, command(f)).expect(201);
    await get(f);
    expect(await canonicalCounts()).toEqual(before);
    expect(extraction.extractMessage).not.toHaveBeenCalled();
  });
  async function mcp(name: string, args: Record<string, unknown>, options: { loseAcknowledgement?: boolean; authMode?: string; list?: boolean; token?: string } = {}) {
    const cwd = path.resolve(__dirname, '../../../packages/mcp');
    const baseUrl = await app.getUrl();
    return new Promise<{ result: { structuredContent?: Record<string, any>; isError?: boolean; tools?: Array<{ name: string }> }; writes: number }>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', mcpScript], { cwd, env: { ...process.env, TSX_DISABLE_CACHE: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = ''; let stderr = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('Review MCP child timed out')); }, 20_000);
      child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
      child.on('error', (error) => { clearTimeout(timer); reject(error); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) reject(new Error(`Review MCP child failed (${code}): ${stderr}`));
        else { try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); } }
      });
      child.stdin.end(JSON.stringify({ baseUrl, token: options.token ?? pat, name, arguments: args, ...options }));
    });
  }
  const internalGet = async (f: Fixture, operationId?: string) => (
    await request(app.getHttpServer())
      .get(`/inbox/threads/${f.threadId}/messages/${f.messageId}/extraction/review${operationId ? `?operationId=${operationId}` : ''}`)
      .set('Authorization', `Bearer ${pat}`).expect(200)
  ).body;
  const canonicalCounts = () => run(async () => [
    await prisma.catalogProduct.count({ where: { tenantId } }),
    await prisma.crmCompany.count({ where: { tenantId } }),
    await prisma.crmContact.count({ where: { company: { tenantId } } }),
    await prisma.salesRfq.count({ where: { tenantId } }),
    await prisma.salesQuotation.count({ where: { tenantId } }),
    await prisma.salesOrder.count({ where: { tenantId } }),
    await prisma.procPurchaseOrder.count({ where: { tenantId } }),
    await prisma.logShipment.count({ where: { tenantId } }),
  ]);
  it('actual MCP SDK shares internal/public durable identities; creates and edits only a stable proposal', async () => {
    const f = await fixture();
    const before = await canonicalCounts();
    const prepare = jest.spyOn(source, 'prepare');
    expect(await get(f)).toEqual(await internalGet(f));
    const read = await mcp('inbox_extraction_review_get', { threadId: f.threadId, messageId: f.messageId });
    expect(read.writes).toBe(0);
    expect(read.result.structuredContent?.result).toEqual(await internalGet(f));
    const { operationId, expectedGeneration, expectedSourceHash, expectedRevision } = command(f);
    const create = { operationId, expectedGeneration, expectedSourceHash, expectedRevision,
      command: 'proposal', action: 'create', itemId: f.itemId, expectedTargetRevision: 0,
      payload: { kind: 'product', value: { name: 'Proposed only', sku: 'NEW', mpn: null, brand: null, description: null, unit: null } } };
    const created = await mcp('inbox_extraction_review_update', { threadId: f.threadId, messageId: f.messageId, confirmed: true, reviewCommand: create });
    expect(created.writes).toBe(1);
    expect(created.result.isError).not.toBe(true);
    const state = created.result.structuredContent?.result;
    expect(state).toEqual(await internalGet(f, operationId));
    expect(state).toMatchObject({ reviewId: f.reviewId, revision: 1, quality: { extracted: 1, unreviewed: 1, reviewed: 0, coverage: 0, correctionRate: null, productProposals: 1 } });
    const proposal = state.proposals[0];
    const edit = { operationId: randomUUID(), expectedGeneration, expectedSourceHash, expectedRevision: state.revision,
      command: 'proposal', action: 'edit', proposalId: proposal.id, expectedProposalRevision: proposal.revision,
      expectedTargetRevision: state.state.items[0].revision, payload: { ...create.payload, value: { ...create.payload.value, name: 'Edited proposal' } } };
    const edited = await mcp('inbox_extraction_review_update', { threadId: f.threadId, messageId: f.messageId, confirmed: true, reviewCommand: edit });
    expect(edited.writes).toBe(1);
    expect(edited.result.isError).not.toBe(true);
    const current = await get(f, pat, `?operationId=${edit.operationId}`);
    expect(current).toEqual(edited.result.structuredContent?.result);
    expect(current.proposals).toEqual([expect.objectContaining({ id: proposal.id, revision: proposal.revision + 1, status: 'proposed', payload: { ...edit.payload } })]);
    expect(current.history).toHaveLength(2);
    expect(await canonicalCounts()).toEqual(before);
    expect(prepare).not.toHaveBeenCalled();
    expect(extraction.extractMessage).not.toHaveBeenCalled();
  });
  it('actual SDK uncertain save attempts once; canonical GET and exact replay keep one revision and audit', async () => {
    const f = await fixture();
    const args = { threadId: f.threadId, messageId: f.messageId, confirmed: true, reviewCommand: command(f, { facts: { quantity: '3' } }) };
    const beforeAudit = await run(() => prisma.authAuditEvent.count({ where: { tenantId } }));
    const lost = await mcp('inbox_extraction_review_update', args, { loseAcknowledgement: true });
    expect(lost.writes).toBe(1);
    expect(lost.result.isError).toBe(true);
    expect(lost.result.structuredContent).toMatchObject({ outcome: 'uncertain', operationId: args.reviewCommand.operationId, reviewCommand: args.reviewCommand });
    const recovered = await mcp('inbox_extraction_review_get', { threadId: f.threadId, messageId: f.messageId, operationId: args.reviewCommand.operationId });
    expect(recovered.writes).toBe(0);
    const current = recovered.result.structuredContent?.result;
    expect(current).toEqual(await internalGet(f, args.reviewCommand.operationId));
    expect(current).toMatchObject({ reviewId: f.reviewId, revision: 1, operation: { status: 'committed', operationId: args.reviewCommand.operationId }, quality: { corrected: 1, reviewed: 1, correctionRate: 1 } });
    const replay = await mcp('inbox_extraction_review_update', args);
    expect(replay.writes).toBe(1);
    expect(replay.result.structuredContent?.result).toEqual(current);
    expect(await run(() => prisma.emailExtractionReviewRevision.count({ where: { tenantId, reviewId: f.reviewId } }))).toBe(1);
    expect(await run(() => prisma.authAuditEvent.count({ where: { tenantId } }))).toBe(beforeAudit + 1);
  });
  it('actual SDK denies missing confirmation, reader writes and portal tool discovery before effects', async () => {
    const f = await fixture();
    const denied = await mcp('inbox_extraction_review_update', { threadId: f.threadId, messageId: f.messageId, reviewCommand: command(f) });
    expect(denied.result.isError).toBe(true);
    expect(denied.writes).toBe(0);
    const readerDenied = await mcp('inbox_extraction_review_update', { threadId: f.threadId, messageId: f.messageId, confirmed: true, reviewCommand: command(f) }, { token: readerPat });
    expect(readerDenied.result.structuredContent?.status).toBe(403);
    expect(readerDenied.writes).toBe(1);
    const portal = await mcp('', {}, { authMode: 'portal', list: true });
    expect(portal.result.tools?.map((tool) => tool.name)).not.toContain('inbox_extraction_review_get');
    expect(portal.result.tools?.map((tool) => tool.name)).not.toContain('inbox_extraction_review_update');
    expect(portal.writes).toBe(0);
    expect((await get(f)).revision).toBe(0);
  });
  it('rejects another message item and projects current CRM revocation from history/operation without mutation', async () => {
    const f = await fixture(), other = await fixture();
    await post(f, command(f, { itemId: other.itemId })).expect(404);
    const company = await run(() => prisma.crmCompany.create({ data: { tenantId, legalName: 'REVOKED-PRIVATE-CRM', displayName: 'REVOKED-PRIVATE-CRM' } }));
    const operationId = randomUUID();
    const cmd = { operationId, expectedGeneration: 1, expectedSourceHash: f.sourceHash, expectedRevision: 0,
      command: 'counterparty', expectedCounterpartyRevision: 0, expectedSenderHash: senderMetadataHash('sender@example.com'),
      choice: { kind: 'company', companyId: company.id, contactId: null, selection: 'manual' }, reason: 'REVOKED-PRIVATE-NOTE' };
    await post(f, cmd).expect(201);
    await run(() => prisma.crmCompany.updateMany({ where: { tenantId, id: company.id }, data: { isActive: false } }));
    const current = await get(f, pat, `?operationId=${operationId}`);
    expect(JSON.stringify(current)).not.toContain(company.id);
    expect(JSON.stringify(current)).not.toContain('REVOKED-PRIVATE');
    expect(current.state.counterparty).toEqual({ status: 'withheld', reason: 'current_company_access_required' });
    expect(current.operation.receipt).toEqual({ status: 'withheld' });
    await post(f, { ...cmd, operationId: randomUUID(), expectedRevision: 1, expectedCounterpartyRevision: 1 }).expect(404);
    expect((await get(f)).revision).toBe(1);
  });
  it('unavailable current generation retains accessible generations and historical operation recovery', async () => {
    const f = await fixture();
    const cmd = command(f);
    await post(f, cmd).expect(201);
    await run(() => prisma.emailExtractionJob.updateMany({ where: { tenantId, id: f.jobId }, data: { generation: 2, status: 'processing' } }));
    const current = await get(f, pat, `?operationId=${cmd.operationId}`);
    expect(current).toMatchObject({ status: 'unavailable', currentGeneration: 2,
      eligibility: { canReview: false, reason: 'completed_original_required' },
      generations: [{ generation: 1, revision: 1, historical: true }],
      operation: { status: 'committed', operationId: cmd.operationId, generation: 1, historical: true } });
    expect(current).not.toHaveProperty('quality');
    expect(current).not.toHaveProperty('state');
    const retained = await get(f, pat, '?generation=1');
    expect(retained).toMatchObject({ reviewId: f.reviewId, historical: true, revision: 1, quality: { generation: 1, extracted: 1 } });
  });
  it('public and actual SDK save and edit a stable company proposal with the exact sender fence', async () => {
    const f = await fixture();
    const before = await canonicalCounts();
    const create = { operationId: randomUUID(), expectedGeneration: 1, expectedSourceHash: f.sourceHash, expectedRevision: 0,
      command: 'proposal', action: 'create', itemId: null, expectedTargetRevision: 0, expectedSenderHash: senderMetadataHash('sender@example.com'),
      payload: { kind: 'company', value: { displayName: 'Proposed sender only', senderEmail: 'sender@example.com', senderDomain: 'example.com' } } };
    await post(f, { ...create, expectedSenderHash: 'b'.repeat(64) }).expect(409);
    const created = (await post(f, create).expect(201)).body;
    const proposal = created.proposals[0];
    expect(created).toEqual(await internalGet(f, create.operationId));
    const edit = { operationId: randomUUID(), expectedGeneration: 1, expectedSourceHash: f.sourceHash, expectedRevision: created.revision,
      command: 'proposal', action: 'edit', proposalId: proposal.id, expectedProposalRevision: proposal.revision,
      expectedTargetRevision: created.state.counterparty.revision, expectedSenderHash: senderMetadataHash('sender@example.com'),
      payload: { ...create.payload, value: { ...create.payload.value, displayName: 'Edited proposed sender only' } } };
    const edited = await mcp('inbox_extraction_review_update', { threadId: f.threadId, messageId: f.messageId, confirmed: true, reviewCommand: edit });
    expect(edited.writes).toBe(1);
    expect(edited.result.isError).not.toBe(true);
    const current = await get(f, pat, `?operationId=${edit.operationId}`);
    expect(edited.result.structuredContent?.result).toEqual(current);
    expect(current.proposals).toEqual([expect.objectContaining({ id: proposal.id, kind: 'company', status: 'proposed', revision: proposal.revision + 1, payload: edit.payload })]);
    expect(await canonicalCounts()).toEqual(before);
  });
});

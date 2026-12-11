import type { App } from 'supertest/types';
import { createHmac, randomUUID } from 'node:crypto';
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
const describePg =
  process.env.FEAT066_INBOX_EXTRACTION_REVIEW_E2E === 'true'
    ? describe
    : describe.skip;
describePg('FEAT-066 internal review actual credentials and PostgreSQL', () => {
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
    app: INestApplication<App>,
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
        auth.createApiToken(
          actual,
          { name: 'Synthetic review proof' },
          undefined,
          {
            source: 'session',
            actorUserId: actual.id,
            sessionId: 'synthetic-fixture-session',
            authorizationEpoch: 0,
          },
        ),
      )
    ).token;
    readerPat = (
      await run(() =>
        auth.createApiToken(
          reader,
          { name: 'Synthetic review reader' },
          undefined,
          {
            source: 'session',
            actorUserId: reader.id,
            sessionId: 'synthetic-fixture-session',
            authorizationEpoch: 0,
          },
        ),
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
      controllers: [InboxExtractionController],
      providers: [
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
        { provide: InboxExtractionReviewService, useValue: review },
      ],
    }).compile();
    app = module.createNestApplication<INestApplication<App>>();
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
    `/inbox/threads/${f.threadId}/messages/${f.messageId}/extraction/review`;
  const get = async (f: Fixture, token = pat, query = '') =>
    (
      await request(app.getHttpServer())
        .get(url(f) + query)
        .set('Authorization', `Bearer ${token}`)
        .expect(200)
    ).body as {
      state: { items: unknown[] };
      revision: number;
      operation: unknown;
      quality: unknown;
    };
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
  const post = (f: Fixture, body: object, token = pat) =>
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
    expect((changed.body as { code: string }).code).toBe(
      'EMAIL_REVIEW_OPERATION_REUSED',
    );
    const stale = await post(f, { ...cmd, operationId: randomUUID() }).expect(
      409,
    );
    expect((stale.body as { code: string }).code).toBe(
      'EMAIL_REVIEW_REVISION_CHANGED',
    );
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
      .mockRejectedValueOnce(new Error('Synthetic audit persistence failure'));
    const result = await post(f, cmd).expect(503);
    expect(result.body).toMatchObject({
      code: 'EMAIL_REVIEW_PERSISTENCE_UNAVAILABLE',
      acknowledgement: 'unknown',
      operationId: cmd.operationId,
    });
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
    const before = await run(async () => [
      await prisma.catalogProduct.count({ where: { tenantId } }),
      await prisma.crmCompany.count({ where: { tenantId } }),
    ]);
    await post(f, command(f)).expect(201);
    await get(f);
    expect(
      await run(async () => [
        await prisma.catalogProduct.count({ where: { tenantId } }),
        await prisma.crmCompany.count({ where: { tenantId } }),
      ]),
    ).toEqual(before);
    expect(extraction.extractMessage).not.toHaveBeenCalled();
  });
});

import { createHash, randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { TenantContextService } from '../common/tenant-context.service';
import { AuditService } from '../users/audit.service';
import { RequestContextService } from '../common/request-context.service';
import { AuthService } from '../auth/auth.service';
import type { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { InboxExtractionWorkerService } from './extraction/inbox-extraction-worker.service';
import { admitExtraction } from './extraction/inbox-extraction-admission';
import { InboxExtractionQueueService } from './extraction/inbox-extraction-queue.service';
import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { InboxEmailAttachmentService } from './inbox-email-attachment.service';
import { InboxExtractionService } from './inbox-extraction.service';
import { InboxExtractionSourceService } from './extraction/inbox-extraction-source.service';
import { ProductMatcherService } from './extraction/product-matcher.service';
import { CompanyMatcherService } from './extraction/company-matcher.service';
import { EmailExtractionSettingsService } from '../settings/email-extraction-settings.service';
import { InboxCandidateRerankProvider } from './extraction/inbox-candidate-rerank.provider';
jest.mock('../attachments/attachments.service', () => ({
  AttachmentsService: class {},
}));
jest.mock('../email/email-connector-access.service', () => ({
  EmailConnectorAccessService: class {},
}));
jest.mock('../procurement/supplier-document-extraction.service', () => ({
  SupplierDocumentExtractionService: class {},
}));
const BODY = 'Quote SYNTHETIC-1 WINNER LOSER 2';

// Keep provider and Inbox DI dependencies local: storage/locks use real Prisma.
jest.mock('../ai/ai-client.factory', () => ({ AiClientFactory: class {} }));
jest.mock('./inbox.service', () => ({ InboxService: class {} }));

const enabled = process.env.FEAT066_INBOX_EXTRACTION_PG_TESTS === 'true';
const describePostgres = enabled ? describe : describe.skip;
jest.setTimeout(30_000);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function completion(
  label = 'WINNER',
  empty = false,
  description: string | null = null,
) {
  return {
    id: `provider-${label}`,
    usage: { prompt_tokens: 21, completion_tokens: 7 },
    choices: [
      {
        message: {
          content: JSON.stringify({
            items: empty
              ? []
              : [
                  {
                    rawText: label,
                    sku: label,
                    description,
                    quantity: 2,
                    confidence: 0.9,
                    evidence: {
                      sourceId: 'body',
                      windowId: 'body:w0',
                      quote: BODY,
                      occurrence: 0,
                    },
                  },
                ],
          }),
        },
      },
    ],
  };
}

describePostgres('FEAT-066 inbox extraction PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const foreignTenantId = randomUUID();
  const actor = {
    id: randomUUID(),
    tenantId,
    permissions: ['inbox.read', 'inbox.write', 'ai.use', 'products.read'],
    roles: [],
  } as unknown as AuthUser;
  let prisma: PrismaService;
  const fixtures: Array<{
    tenantId: string;
    threadId: string;
    messageId: string;
  }> = [];

  beforeAll(async () => {
    if (
      !process.env.DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL ||
      process.env.DATABASE_AUTO_CONNECT !== 'true'
    ) {
      throw new Error(
        'FEAT-066 PG tests require one explicit disposable DATABASE_URL/TEST_POSTGRES_URL and auto-connect',
      );
    }
    prisma = new PrismaService({ getTenantId: () => tenantId } as never);
    await prisma.connectIfConfigured();
    for (const id of [tenantId, foreignTenantId]) {
      await prisma.tenant.create({
        data: {
          id,
          name: 'FEAT066 synthetic PG',
          slug: `feat066-${id}`,
          defaultCurrency: 'ILS',
          trialEndsAt: new Date('2030-01-01'),
          isTestTenant: true,
        },
      });
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      // Source provenance is immutable even after extraction cleanup. Retain
      // sealed synthetic rows until the owner drops the disposable database.
      const owned = { tenantId: { in: [tenantId, foreignTenantId] } };
      await prisma.emailExtractedItem.deleteMany({ where: owned });
      await prisma.emailExtractionJob.deleteMany({ where: owned });
    } finally {
      await prisma.$disconnect();
    }
  });

  async function fixture(
    options: {
      bodyText?: string;
      direction?: string;
      sourceType?: string;
      foreign?: boolean;
      connectorId?: string;
      unsealed?: boolean;
      receivedAt?: Date;
    } = {},
  ) {
    const f = {
      tenantId: options.foreign ? foreignTenantId : tenantId,
      threadId: randomUUID(),
      messageId: randomUUID(),
    };
    await prisma.salesIntakeThread.create({
      data: {
        id: f.threadId,
        tenantId: f.tenantId,
        sourceType: options.sourceType ?? 'email',
        subject: 'Synthetic extraction',
        status: 'new',
      },
    });
    await prisma.salesIntakeMessage.create({
      data: {
        id: f.messageId,
        threadId: f.threadId,
        direction: options.direction ?? 'incoming',
        bodyText: options.bodyText ?? BODY,
        senderText: 'buyer@example.com',
        emailAttachmentDescriptorCount: options.unsealed ? null : 0,
        emailAttachmentDescriptorHash: options.unsealed ? null : 'sealed-empty',
        emailAttachmentDescriptorSealedAt: options.unsealed ? null : new Date(),
        emailAttachmentDescriptorStatus: options.unsealed ? null : 'accepted',
        emailAttachmentDeclaredTotalSize: options.unsealed ? null : 0n,
        receivedAt: options.receivedAt ?? new Date(),
        channel: options.connectorId ? 'email' : undefined,
        connectorId: options.connectorId,
      },
    });
    fixtures.push(f);
    return f;
  }

  function harness(client: PrismaService = prisma) {
    const provider = jest.fn().mockResolvedValue(completion());
    const access = jest
      .fn<
        Promise<unknown>,
        Parameters<EmailConnectorAccessService['requireThreadCapability']>
      >()
      .mockResolvedValue(undefined);
    const available = jest.fn().mockResolvedValue(true);
    const authority = { requireThreadCapability: access };
    const attachments = {
      fenceInboundIntakeSources: () => Promise.resolve(undefined),
    };
    const sources = new InboxExtractionSourceService(
      client,
      attachments as never,
      {} as never,
      authority as never,
    );
    const context = { getTenantId: () => tenantId };
    const factory = {
      isAvailable: available,
      getClientBundle: jest.fn().mockResolvedValue({
        config: { model: 'fake-model', providerCode: 'fake' },
        client: { chat: { completions: { create: provider } } },
      }),
    };
    const products = new ProductMatcherService(client, context as never);
    const rerank = new InboxCandidateRerankProvider(factory as never);
    const service = new InboxExtractionService(
      {
        requireThreadCapability: (
          threadId: string,
          user: AuthUser,
          capability: 'read',
        ) => access(user, threadId, capability),
      } as never,
      client,
      factory as never,
      sources,
      authority as never,
      attachments as never,
      new EmailExtractionSettingsService(client, context as never, {} as never),
      products,
      new CompanyMatcherService(client, context as never),
      rerank,
    );
    return {
      service,
      provider,
      access,
      available,
      products,
      rerank,
      factory,
      sources,
    };
  }

  async function snapshot(messageId: string) {
    return prisma.emailExtractionJob.findUniqueOrThrow({
      where: { tenantId_messageId: { tenantId, messageId } },
      include: {
        items: { orderBy: { ordinal: 'asc' } },
        reviews: { orderBy: { generation: 'asc' } },
      },
    });
  }

  async function expire(messageId: string) {
    await prisma.$executeRaw`UPDATE email_extraction_jobs SET "leaseUntil" = clock_timestamp(), "updatedAt" = clock_timestamp() - interval '6 minutes' WHERE "tenantId" = ${tenantId} AND "messageId" = ${messageId}::uuid`;
  }

  function pendingProvider(h: ReturnType<typeof harness>) {
    const result = deferred<ReturnType<typeof completion>>();
    const started = deferred<void>();
    h.provider.mockImplementationOnce(() => {
      started.resolve();
      return result.promise;
    });
    return { ...result, started: started.promise };
  }

  describe('Parent U6 body-only coordinator', () => {
    const context = new TenantContextService();
    const flag = process.env.INBOX_EXTRACTION_AUTOMATION;
    const connectorId = randomUUID();
    const role = `automation-${randomUUID()}`;
    let queue: InboxExtractionQueueService;
    let access: EmailConnectorAccessService;
    let auth: AuthService;
    const policyData = {
      tenantId,
      connectorId,
      actorId: actor.id,
      dailyTokenLimit: 1_000_000,
      automatic: true,
      bulk: true,
      enabledSince: new Date(Date.now() - 1000),
    };
    beforeAll(async () => {
      await prisma.authRole.create({
        data: {
          code: role,
          displayName: role,
          tenantId,
          description: 'Synthetic coordinator operator',
          permissionsJson: actor.permissions,
        },
      });
      await prisma.authUser.create({
        data: {
          id: actor.id,
          tenantId,
          displayName: 'Synthetic reviewer',
          login: randomUUID(),
          rolesJson: [role],
          isActive: true,
        },
      });
      await prisma.emailConnector.create({
        data: {
          id: connectorId,
          tenantId,
          provider: 'SMTP_IMAP',
          ownership: 'ORGANIZATION',
          providerMailboxId: randomUUID(),
          canonicalEmail: 'fixture@example.test',
          lifecycle: 'ACTIVE',
        },
      });
      await prisma.emailConnectorGrant.create({
        data: { tenantId, connectorId, userId: actor.id, canRead: true },
      });
      access = new (jest.requireActual<
        typeof import('../email/email-connector-access.service')
      >('../email/email-connector-access.service').EmailConnectorAccessService)(
        prisma,
      );
    });
    beforeEach(async () => {
      process.env.INBOX_EXTRACTION_AUTOMATION = 'true';
      await prisma.tenant.update({
        where: { id: tenantId },
        data: { aiEnabled: true },
      });
      await prisma.emailExtractionAutomationPolicy.deleteMany({
        where: { tenantId },
      });
      await prisma.emailExtractionAutomationPolicy.create({ data: policyData });
      auth = new AuthService(
        prisma,
        {} as never,
        {} as never,
        context,
        {} as never,
        {} as never,
      );
      await auth.reloadFromDb();
      queue = new InboxExtractionQueueService(
        prisma,
        context,
        access,
        auth,
        new AuditService(prisma, context, new RequestContextService()),
      );
    });
    afterAll(() => {
      if (flag === undefined) delete process.env.INBOX_EXTRACTION_AUTOMATION;
      else process.env.INBOX_EXTRACTION_AUTOMATION = flag;
    });
    function automationHarness() {
      const h = harness();
      h.access.mockImplementation(access.requireThreadCapability.bind(access));
      const worker = new InboxExtractionWorkerService(
        prisma,
        context,
        { isSingleCompany: true, selectedTenantId: tenantId } as never,
        auth,
        access,
        h.service,
      );
      return { h, worker };
    }
    function admit(f: { threadId: string; messageId: string }) {
      return prisma.$transaction((tx) =>
        admitExtraction(tx, tenantId, f, 'automatic'),
      );
    }
    function bulk(f: { threadId: string; messageId: string }) {
      const messages = [{ threadId: f.threadId, messageId: f.messageId }];
      return context.run(tenantId, () =>
        queue.enqueueBulk(actor, { messages }),
      );
    }
    function receipt(f: { threadId: string; messageId: string }) {
      return context.run(tenantId, () =>
        queue.receipt(actor, f.threadId, f.messageId),
      );
    }

    it('configures through an audited compare-and-set, preserving reservations across pause/resume', async () => {
      const admin = {
        ...actor,
        permissions: [...actor.permissions, 'settings.manage' as const],
      };
      await prisma.emailExtractionAutomationPolicy.delete({
        where: { tenantId },
      });
      const values = {
        actorId: actor.id,
        connectorId,
        dailyTokenLimit: 10_000,
        automatic: false,
        bulk: true,
        expectedEnabledSince: null,
      };
      await expect(
        context.run(tenantId, () => queue.configure(actor, values)),
      ).rejects.toBeInstanceOf(ForbiddenException);
      process.env.INBOX_EXTRACTION_AUTOMATION = 'false';
      await expect(
        context.run(tenantId, () => queue.configure(admin, values)),
      ).rejects.toBeInstanceOf(ForbiddenException);
      process.env.INBOX_EXTRACTION_AUTOMATION = 'true';
      const first = await context.run(tenantId, () =>
        queue.configure(admin, values),
      );
      await expect(
        context.run(tenantId, () => queue.configure(admin, values)),
      ).rejects.toBeInstanceOf(ConflictException);
      const f = await fixture({ connectorId });
      await bulk(f);
      await prisma.emailExtractionAutomationPolicy.update({
        where: { tenantId },
        data: { reservedTokens: 3500 },
      });
      await context.run(tenantId, () => queue.pause(admin));
      const { policy } = await context.run(tenantId, () => queue.policy(admin));
      expect(policy).toMatchObject({
        automatic: false,
        bulk: false,
        reservedTokens: 3500,
      });
      expect(await receipt(f)).toMatchObject({ status: 'cancelled' });
      expect(policy!.enabledSince.getTime()).toBeGreaterThan(
        first.enabledSince.getTime(),
      );
      await context.run(tenantId, () =>
        queue.configure(admin, {
          ...values,
          expectedEnabledSince: policy!.enabledSince.toISOString(),
        }),
      );
      expect(await bulk(f)).toMatchObject({
        messages: [{ status: 'cancelled' }],
      });
      expect(
        await prisma.authAuditEvent.count({
          where: { tenantId, entityType: 'email_extraction_automation' },
        }),
      ).toBeGreaterThanOrEqual(3);
    });

    it('rolls back the whole batch on an inaccessible reference and checks the ten-message bound', async () => {
      const local = await fixture({ connectorId });
      const foreign = await fixture({ foreign: true, connectorId });
      const refs = [local, foreign].map(({ threadId, messageId }) => ({
        threadId,
        messageId,
      }));
      await expect(
        context.run(tenantId, () =>
          queue.enqueueBulk(actor, { messages: refs }),
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        context.run(tenantId, () =>
          queue.enqueueBulk(actor, {
            messages: Array.from({ length: 11 }, () => refs[0]),
          }),
        ),
      ).rejects.toThrow('1 to 10');
      expect(
        await prisma.emailExtractionAutomationTask.count({
          where: { tenantId },
        }),
      ).toBe(0);
    });

    it('records queue saturation and permits explicit bulk recovery before any paid dispatch', async () => {
      const f = await fixture({ connectorId });
      const messages = Array.from({ length: 50 }, () => ({
        id: randomUUID(),
        threadId: f.threadId,
        direction: 'incoming',
        bodyText: BODY,
        receivedAt: new Date(),
      }));
      await prisma.salesIntakeMessage.createMany({ data: messages });
      await prisma.emailExtractionAutomationTask.createMany({
        data: messages.map((message) => ({
          tenantId,
          messageId: message.id,
          threadId: f.threadId,
          actorId: actor.id,
          connectorId,
          mode: 'automatic',
          bodyHash: '1'.repeat(64),
          sourceVersion: 'fixture',
        })),
      });
      expect(await admit(f)).toBe('queue_full');
      expect(await receipt(f)).toMatchObject({
        status: 'queue_full',
        reservedTokens: 0,
      });
      await prisma.emailExtractionAutomationTask.updateMany({
        where: { tenantId, messageId: messages[0]!.id },
        data: { status: 'cancelled' },
      });
      expect(await admit(f)).toBe('queue_full');
      expect(await bulk(f)).toMatchObject({ messages: [{ status: 'queued' }] });
    });

    it('admits only on first successful ordinary seal, resumes admission after a pre-seal failure and never scans sealed history', async () => {
      const ingest = new InboxEmailAttachmentService(
        prisma,
        context,
        {} as never,
        {} as never,
        {} as never,
      );
      const f = await fixture({ connectorId, unsealed: true });
      const options = {
        threadId: f.threadId,
        messageId: f.messageId,
        provider: 'imap' as const,
        connectorId,
        providerMessageId: randomUUID(),
        ownerUserId: actor.id,
        attachments: [],
        ordinaryArrival: true,
      };
      await context.run(tenantId, () => ingest.ingest(options));
      await context.run(tenantId, () => ingest.ingest(options));
      expect(await receipt(f)).toMatchObject({ status: 'queued' });
      const off = await fixture({ connectorId, unsealed: true });
      const other = {
        ...options,
        threadId: off.threadId,
        messageId: off.messageId,
      };
      process.env.INBOX_EXTRACTION_AUTOMATION = 'false';
      await context.run(tenantId, () => ingest.ingest(other));
      process.env.INBOX_EXTRACTION_AUTOMATION = 'true';
      await context.run(tenantId, () => ingest.ingest(other));
      await expect(receipt(off)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('leaves an existing manual attempt authoritative, even when it later completes', async () => {
      const f = await fixture({ connectorId });
      const { h, worker } = automationHarness();
      const pending = pendingProvider(h);
      const manual = h.service.extractMessage(f.threadId, f.messageId, actor);
      await pending.started;
      await bulk(f);
      await worker.runOne();
      expect(await receipt(f)).toMatchObject({
        status: 'existing_job',
        reservedTokens: 0,
      });
      pending.resolve(completion());
      await manual;
      expect((await snapshot(f.messageId)).status).toBe('completed');
      expect(h.provider).toHaveBeenCalledTimes(1);
    });

    it('honors both off switches, explicitly selected IDs, and the automatic new-arrival cutoff', async () => {
      const f = await fixture({ connectorId, receivedAt: new Date(0) });
      expect(await admit(f)).toBe('ineligible');
      process.env.INBOX_EXTRACTION_AUTOMATION = 'false';
      expect(await bulk(f)).toMatchObject({
        messages: [{ status: 'disabled' }],
      });
      process.env.INBOX_EXTRACTION_AUTOMATION = 'true';
      await prisma.emailExtractionAutomationPolicy.delete({
        where: { tenantId },
      });
      expect(await bulk(f)).toMatchObject({
        messages: [{ status: 'disabled' }],
      });
      expect(
        await prisma.emailExtractionAutomationTask.count({
          where: { tenantId },
        }),
      ).toBe(0);
      await prisma.emailExtractionAutomationPolicy.create({ data: policyData });
      expect(await bulk(f)).toMatchObject({ messages: [{ status: 'queued' }] });
      expect(
        await bulk(await fixture({ connectorId, direction: 'outgoing' })),
      ).toMatchObject({ messages: [{ status: 'ineligible' }] });
      await expect(
        bulk(await fixture({ connectorId, foreign: true })),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        context.run(foreignTenantId, () =>
          queue.enqueueBulk(actor, {
            messages: [{ threadId: f.threadId, messageId: f.messageId }],
          }),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('coalesces arrival, bulk, manual overlap and restart; charges one dispatch and only publishes advisory evidence', async () => {
      const f = await fixture({ connectorId });
      const { h, worker } = automationHarness();
      const pending = pendingProvider(h);
      await Promise.all([admit(f), bulk(f), admit(f)]);
      expect(
        await prisma.emailExtractionAutomationTask.count({
          where: { tenantId },
        }),
      ).toBe(1);
      const run = worker.runOne();
      await Promise.race([
        pending.started,
        run.then(async () => {
          throw new Error(
            'Worker exited before dispatch: ' +
              JSON.stringify(await receipt(f)),
          );
        }),
      ]);
      const restart = automationHarness();
      await restart.worker.runOne();
      expect(restart.h.provider).not.toHaveBeenCalled();
      expect(
        await h.service.extractMessage(f.threadId, f.messageId, actor),
      ).toMatchObject({ status: 'processing' });
      pending.resolve(completion());
      await run;
      const result = await receipt(f);
      expect(result).toMatchObject({ status: 'completed' });
      expect(result.reservedTokens).toBeGreaterThan(1800);
      expect(
        (
          await prisma.emailExtractionAutomationPolicy.findUniqueOrThrow({
            where: { tenantId },
          })
        ).reservedTokens,
      ).toBe(result.reservedTokens);
      await bulk(f);
      await restart.worker.runOne();
      expect(h.provider).toHaveBeenCalledTimes(1);
      expect(restart.h.provider).not.toHaveBeenCalled();
      expect((await snapshot(f.messageId)).items).toHaveLength(1);
      expect(
        await prisma.emailExtractionAction.count({ where: { tenantId } }),
      ).toBe(0);
    });

    it('denies over-budget calls and uses the UTC day to reset old reservations', async () => {
      const { h, worker } = automationHarness();
      const f = await fixture({ connectorId });
      await bulk(f);
      await prisma.emailExtractionAutomationPolicy.update({
        where: { tenantId },
        data: { dailyTokenLimit: 1 },
      });
      await worker.runOne();
      expect(await receipt(f)).toMatchObject({
        status: 'budget_denied',
        reservedTokens: 0,
      });
      expect(h.provider).not.toHaveBeenCalled();
      const next = await fixture({ connectorId });
      await bulk(next);
      await prisma.emailExtractionAutomationPolicy.update({
        where: { tenantId },
        data: {
          dailyTokenLimit: 30_000,
          budgetDay: new Date('2001-01-01'),
          reservedTokens: 30_000,
        },
      });
      await worker.runOne();
      expect(await receipt(next)).toMatchObject({ status: 'completed' });
      expect(h.provider).toHaveBeenCalledTimes(1);
    });

    it('honors actor and consent revocation before dispatch', async () => {
      const { h, worker } = automationHarness();
      for (const target of ['grant', 'consent', 'role'] as const) {
        const f = await fixture({ connectorId });
        await bulk(f);
        if (target === 'grant')
          await prisma.emailConnectorGrant.updateMany({
            where: { tenantId, connectorId },
            data: { isActive: false },
          });
        if (target === 'consent')
          await prisma.tenant.update({
            where: { id: tenantId },
            data: { aiEnabled: false },
          });
        if (target === 'role')
          await prisma.authUser.update({
            where: { id: actor.id },
            data: { rolesJson: [] },
          });
        await worker.runOne();
        await prisma.emailConnectorGrant.updateMany({
          where: { tenantId, connectorId },
          data: { isActive: true },
        });
        await prisma.tenant.update({
          where: { id: tenantId },
          data: { aiEnabled: true },
        });
        await prisma.authUser.update({
          where: { id: actor.id },
          data: { rolesJson: [role] },
        });
        expect(await receipt(f)).toMatchObject({
          status: 'denied',
          reservedTokens: 0,
        });
      }
      expect(h.provider).not.toHaveBeenCalled();
    });

    it.each(['expired', 'pause'] as const)(
      'fences delayed completion after %s and preserves uncertain spend',
      async (loss) => {
        const f = await fixture({ connectorId });
        const { h, worker } = automationHarness();
        const pending = pendingProvider(h);
        await bulk(f);
        const run = worker.runOne();
        await Promise.race([
          pending.started,
          run.then(async () => {
            throw new Error(
              'Worker exited before dispatch: ' +
                JSON.stringify(await receipt(f)),
            );
          }),
        ]);
        if (loss === 'expired') {
          await prisma.$executeRaw`UPDATE email_extraction_automation_tasks SET "leaseUntil" = clock_timestamp()
          WHERE "tenantId" = ${tenantId} AND "messageId" = ${f.messageId}::uuid`;
          await automationHarness().worker.runOne();
        } else {
          await context.run(tenantId, () =>
            queue.pause({ ...actor, permissions: ['settings.manage'] }),
          );
        }
        pending.resolve(completion());
        await run;
        expect(await receipt(f)).toMatchObject({
          status: loss === 'expired' ? 'interrupted' : 'cancelled',
        });
        expect((await receipt(f)).reservedTokens).toBeGreaterThan(0);
        expect((await snapshot(f.messageId)).items).toHaveLength(0);
        expect(h.provider).toHaveBeenCalledTimes(1);
      },
    );
  });

  async function expectLost(result: Promise<unknown>) {
    const error: unknown = await result;
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'EMAIL_EXTRACTION_ATTEMPT_LOST',
    });
    expect(
      JSON.stringify((error as ConflictException).getResponse()),
    ).not.toMatch(/leaseToken|leaseUntil|private/);
  }

  async function fuzzyCatalog() {
    return prisma.catalogProduct.create({
      data: {
        tenantId,
        internalCode: randomUUID(),
        defaultName: BODY,
        description: BODY,
        baseUomCode: 'pcs',
      },
    });
  }
  function ranking(request: { messages: Array<{ content: string }> }) {
    const payload = JSON.parse(request.messages[1]!.content) as {
      groups: Array<{ groupId: string; candidates: Array<{ id: string }> }>;
    };
    return {
      id: 'rerank-response',
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              groups: payload.groups.map((group) => ({
                groupId: group.groupId,
                ranking: group.candidates.map((candidate, index) => ({
                  candidateId: candidate.id,
                  rank: index + 1,
                })),
              })),
            }),
          },
        },
      ],
    };
  }
  function pendingRerank(h: ReturnType<typeof harness>) {
    const started = deferred<{ messages: Array<{ content: string }> }>();
    const response = deferred<ReturnType<typeof ranking>>();
    h.provider.mockResolvedValueOnce(completion('WINNER', false, BODY));
    h.provider.mockImplementationOnce(
      (request: { messages: Array<{ content: string }> }) => {
        started.resolve(request);
        return response.promise;
      },
    );
    return { started: started.promise, response };
  }
  it.each(['success', 'failure'] as const)(
    'U4 real PG old rerank %s loses to a completed successor without changing any receipt or item ID',
    async (outcome) => {
      const product = await fuzzyCatalog();
      try {
        const f = await fixture();
        const h = harness();
        const paused = pendingRerank(h);
        const old = h.service
          .extractMessage(f.threadId, f.messageId, actor, { rerank: true })
          .catch((error: unknown) => error);
        const request = await paused.started;
        await expire(f.messageId);
        await harness().service.extractMessage(f.threadId, f.messageId, actor);
        const before = await snapshot(f.messageId);
        expect(before.sourceSnapshotJson).toMatchObject({
          matching: {
            matcherVersion: 'inbox-candidates-v1',
            sender: {
              senderHash: createHash('sha256')
                .update('buyer@example.com')
                .digest('hex'),
            },
          },
        });
        if (outcome === 'success') paused.response.resolve(ranking(request));
        else
          paused.response.reject(
            new Error('synthetic lost provider acknowledgement'),
          );
        await expectLost(old);
        expect(await snapshot(f.messageId)).toEqual(before);
        expect(h.provider).toHaveBeenCalledTimes(2);
      } finally {
        await prisma.catalogProduct.delete({ where: { id: product.id } });
      }
    },
  );
  it('U4 real PG preserves applied policy during rerank, exposes staleness, and completed rerank reuse pays zero', async () => {
    const product = await fuzzyCatalog();
    try {
      const f = await fixture();
      const h = harness();
      const paused = pendingRerank(h);
      const run = h.service.extractMessage(f.threadId, f.messageId, actor, {
        rerank: true,
      });
      const request = await paused.started;
      const applied = await new EmailExtractionSettingsService(
        prisma,
        { getTenantId: () => tenantId } as never,
        {} as never,
      ).getPolicy(actor);
      await prisma.systemSettings.upsert({
        where: { tenantId_key: { tenantId, key: 'inbox.extraction.matching' } },
        create: {
          tenantId,
          key: 'inbox.extraction.matching',
          value: JSON.stringify({
            schemaVersion: 1,
            revision: 1,
            confidenceThreshold: 0.99,
            falseSkuPatterns: ['private'],
          }),
        },
        update: {
          value: JSON.stringify({
            schemaVersion: 1,
            revision: 1,
            confidenceThreshold: 0.99,
            falseSkuPatterns: ['private'],
          }),
        },
      });
      paused.response.resolve(ranking(request));
      const first = await run;
      expect(first).toMatchObject({
        canRefreshMatching: true,
        matching: {
          policy: { policyHash: applied.policyHash },
          staleness: { status: 'stale', reasons: ['policy_changed'] },
          rerank: {
            status: 'succeeded',
            dispatched: true,
            usage: { status: 'unknown', inputTokens: null, outputTokens: null },
            estimatedCostUsd: null,
          },
        },
      });
      const before = await snapshot(f.messageId);
      expect(
        await h.service.getExtraction(f.threadId, f.messageId, actor),
      ).toEqual(first);
      expect(
        await h.service.extractMessage(f.threadId, f.messageId, actor, {
          rerank: true,
        }),
      ).toEqual(first);
      expect(await snapshot(f.messageId)).toEqual(before);
      expect(h.provider).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(first)).not.toContain('private');
    } finally {
      await prisma.systemSettings.deleteMany({
        where: { tenantId, key: 'inbox.extraction.matching' },
      });
      await prisma.catalogProduct.delete({ where: { id: product.id } });
    }
  });
  it('U4 real PG reprojects saved CRM permission, tenant, manager and contact activity on GET and reused POST', async () => {
    const company = await prisma.crmCompany.create({
      data: {
        tenantId,
        legalName: 'Synthetic company',
        displayName: 'Secret sender company',
        managerUserId: actor.id,
      },
    });
    const contact = await prisma.crmContact.create({
      data: {
        companyId: company.id,
        fullName: 'Secret sender contact',
        email: 'buyer@example.com',
      },
    });
    const foreign = await prisma.crmCompany.create({
      data: {
        tenantId: foreignTenantId,
        legalName: 'Foreign',
        displayName: 'Foreign sender company',
      },
    });
    await prisma.crmContact.create({
      data: {
        companyId: foreign.id,
        fullName: 'Foreign contact',
        email: 'buyer@example.com',
      },
    });
    try {
      const admin = {
        ...actor,
        roles: ['system_admin'],
        permissions: [...actor.permissions, 'companies.read'],
      } as AuthUser;
      const f = await fixture();
      const h = harness();
      const first = await h.service.extractMessage(
        f.threadId,
        f.messageId,
        admin,
      );
      expect(first).toMatchObject({
        matching: {
          sender: {
            status: 'matched',
            candidates: [{ companyId: company.id, contactId: contact.id }],
          },
        },
      });
      expect(JSON.stringify(first)).not.toContain(foreign.id);
      const restricted = {
        ...admin,
        roles: ['sales_manager'],
        id: randomUUID(),
      };
      for (const reader of [actor, restricted]) {
        const get = await h.service.getExtraction(
          f.threadId,
          f.messageId,
          reader,
        );
        const post = await h.service.extractMessage(
          f.threadId,
          f.messageId,
          reader,
          { rerank: true },
        );
        expect(post).toEqual(get);
        expect(JSON.stringify(get)).not.toMatch(/Secret sender|Foreign sender/);
        expect(JSON.stringify(get)).not.toContain(company.id);
        expect(JSON.stringify(get)).not.toContain(contact.id);
      }
      await prisma.crmCompany.update({
        where: { id: company.id },
        data: { managerUserId: randomUUID() },
      });
      expect(
        await h.service.getExtraction(f.threadId, f.messageId, {
          ...admin,
          roles: ['sales_manager'],
        }),
      ).toMatchObject({
        matching: { sender: { status: 'unknown', candidates: [] } },
      });
      await prisma.crmContact.update({
        where: { id: contact.id },
        data: { isActive: false },
      });
      expect(
        await h.service.getExtraction(f.threadId, f.messageId, admin),
      ).toMatchObject({
        matching: { sender: { status: 'unknown', candidates: [] } },
      });
      expect(h.provider).toHaveBeenCalledTimes(1);
      const unevaluated = await fixture();
      await h.service.extractMessage(
        unevaluated.threadId,
        unevaluated.messageId,
        actor,
      );
      expect(
        await h.service.getExtraction(
          unevaluated.threadId,
          unevaluated.messageId,
          admin,
        ),
      ).toMatchObject({
        matching: {
          sender: {
            status: 'not_evaluated',
            reason: 'companies_permission_required',
          },
        },
      });
    } finally {
      await prisma.crmCompany.deleteMany({
        where: { id: { in: [company.id, foreign.id] } },
      });
    }
  });
  it('U4 real PG sender drift under the final message lock refuses all publication without changing source-hash compatibility', async () => {
    const product = await fuzzyCatalog();
    try {
      const f = await fixture();
      const h = harness();
      const paused = pendingRerank(h);
      const run = h.service
        .extractMessage(f.threadId, f.messageId, actor, { rerank: true })
        .catch((error: unknown) => error);
      const request = await paused.started;
      const before = await snapshot(f.messageId);
      await prisma.salesIntakeMessage.update({
        where: { id: f.messageId },
        data: { senderText: 'changed@example.com' },
      });
      paused.response.resolve(ranking(request));
      expect(await run).toMatchObject({
        status: 409,
        response: { code: 'EMAIL_EXTRACTION_SOURCE_CHANGED' },
      });
      expect(await snapshot(f.messageId)).toEqual(before);
      await expire(f.messageId);
      const winner = await harness().service.extractMessage(
        f.threadId,
        f.messageId,
        actor,
      );
      await prisma.salesIntakeMessage.update({
        where: { id: f.messageId },
        data: { senderText: 'third@example.com' },
      });
      const read = await h.service.getExtraction(f.threadId, f.messageId, {
        ...actor,
        permissions: [...actor.permissions, 'companies.read'],
      });
      expect(read).toMatchObject({
        status: 'completed',
        currentSourceHash: winner.currentSourceHash,
        canRefreshMatching: true,
        matching: {
          sender: { status: 'unavailable', reason: 'sender_changed' },
        },
      });
    } finally {
      await prisma.catalogProduct.delete({ where: { id: product.id } });
    }
  });

  it.each(['success', 'error'] as const)(
    'old %s cannot change a completed successor',
    async (outcome) => {
      const f = await fixture();
      const h = harness();
      const a = pendingProvider(h);
      const old = h.service
        .extractMessage(f.threadId, f.messageId, actor)
        .catch((e: unknown) => e);
      await a.started;
      const tokenA = (await snapshot(f.messageId)).leaseToken;
      await expire(f.messageId);
      await h.service.extractMessage(f.threadId, f.messageId, actor);
      const winner = await snapshot(f.messageId);
      expect(winner.leaseToken).not.toBe(tokenA);
      expect(winner.leaseUntil).toBeNull();
      if (outcome === 'success') a.resolve(completion('LOSER'));
      else a.reject(new Error('private provider error'));
      await expectLost(old);
      expect(await snapshot(f.messageId)).toEqual(winner);
    },
  );

  it.each(['success', 'error'] as const)(
    'old %s cannot change a processing successor',
    async (outcome) => {
      const f = await fixture();
      const h = harness();
      const a = pendingProvider(h);
      const old = h.service
        .extractMessage(f.threadId, f.messageId, actor)
        .catch((e: unknown) => e);
      await a.started;
      await expire(f.messageId);
      const b = pendingProvider(h);
      const next = h.service.extractMessage(f.threadId, f.messageId, actor);
      await b.started;
      const winner = await snapshot(f.messageId);
      if (outcome === 'success') a.resolve(completion('LOSER'));
      else a.reject(new Error('private provider error'));
      await expectLost(old);
      expect(await snapshot(f.messageId)).toEqual(winner);
      b.resolve(completion());
      await next;
    },
  );

  it.each(['initial', 'failed', 'stale'] as const)(
    'concurrent %s acquisition starts exactly one provider',
    async (state) => {
      const f = await fixture();
      const h = harness();
      if (state !== 'initial') {
        if (state === 'failed') {
          h.provider.mockRejectedValueOnce(new Error('synthetic'));
          await expect(
            h.service.extractMessage(f.threadId, f.messageId, actor),
          ).rejects.toMatchObject({ status: 502 });
        } else {
          await seedLegacy(f, 'processing', true);
        }
      }
      const before = h.provider.mock.calls.length;
      const p = pendingProvider(h);
      const calls = [
        h.service.extractMessage(f.threadId, f.messageId, actor),
        h.service.extractMessage(f.threadId, f.messageId, actor),
      ];
      await p.started;
      p.resolve(completion());
      await Promise.all(calls);
      expect(h.provider).toHaveBeenCalledTimes(before + 1);
      expect((await snapshot(f.messageId)).status).toBe('completed');
    },
  );

  async function seedLegacy(
    f: Awaited<ReturnType<typeof fixture>>,
    status: string,
    stale = false,
  ) {
    return prisma.emailExtractionJob.create({
      data: {
        tenantId: f.tenantId,
        threadId: f.threadId,
        messageId: f.messageId,
        requestedByUserId: actor.id,
        sourceContentHash: createHash('sha256').update(BODY).digest('hex'),
        status,
        promptVersion: 'sku-email-v1',
        inputCharCount: 17,
        updatedAt: new Date(Date.now() - (stale ? 6 * 60_000 : 0)),
      },
    });
  }

  it.each(['completed', 'failed', 'fresh', 'stale'] as const)(
    'preserves legacy %s behavior and replaces tentative items atomically',
    async (state) => {
      const f = await fixture();
      const h = harness();
      const row = await seedLegacy(
        f,
        state === 'fresh' || state === 'stale' ? 'processing' : state,
        state === 'stale',
      );
      await prisma.emailExtractedItem.create({
        data: {
          tenantId,
          jobId: row.id,
          ordinal: 0,
          rawText: 'LEGACY',
          confidence: 0.1,
          matchStatus: 'not_found',
        },
      });
      const before = await snapshot(f.messageId);
      const binary = jest.spyOn(h.sources, 'prepare');
      await h.service.extractMessage(
        f.threadId,
        f.messageId,
        actor,
        state === 'completed' ? { rerank: true } : undefined,
      );
      if (state === 'fresh' || state === 'completed') {
        expect(h.provider).not.toHaveBeenCalled();
        expect(binary).not.toHaveBeenCalled();
        expect(await snapshot(f.messageId)).toEqual(before);
      } else {
        const after = await snapshot(f.messageId);
        expect(after.status).toBe('completed');
        expect(after.items.map((i) => i.rawText)).toEqual(['WINNER']);
        expect(after.leaseToken).not.toBeNull();
        expect(after.leaseUntil).toBeNull();
      }
    },
  );

  // Intercept only the injected client, while delegates/transactions still execute
  // against PostgreSQL. These faults model CAS loss, rollback and lost acknowledgement.
  function withTransaction(
    wrap: (tx: Prisma.TransactionClient) => Prisma.TransactionClient,
    afterCommit?: () => void,
  ) {
    return new Proxy(prisma, {
      get(target, key): unknown {
        if (key === '$transaction')
          return async (
            work: (tx: Prisma.TransactionClient) => Promise<unknown>,
          ) => {
            const result = await target.$transaction((tx) => work(wrap(tx)));
            if (
              result &&
              typeof result === 'object' &&
              'status' in result &&
              result.status === 'completed'
            )
              afterCommit?.();
            return result;
          };
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  it('keeps the locally acquired token when a reservation reread supplies a successor token', async () => {
    const f = await fixture();
    await seedLegacy(f, 'failed');
    let swapped = false;
    const client = withTransaction(
      (tx) =>
        new Proxy(tx, {
          get(target, key): unknown {
            if (key !== 'emailExtractionJob') return Reflect.get(target, key);
            return {
              ...target.emailExtractionJob,
              findFirst: async (
                args: Prisma.EmailExtractionJobFindFirstArgs,
              ) => {
                if (!swapped) {
                  swapped = true;
                  await tx.emailExtractionJob.updateMany({
                    where: { tenantId, messageId: f.messageId },
                    data: { leaseToken: randomUUID() },
                  });
                }
                return target.emailExtractionJob.findFirst(args);
              },
            };
          },
        }),
    );
    const h = harness(client);
    await expectLost(
      h.service
        .extractMessage(f.threadId, f.messageId, actor)
        .catch((e: unknown) => e),
    );
    expect((await snapshot(f.messageId)).status).toBe('processing');
    expect((await snapshot(f.messageId)).items).toEqual([]);
  });

  it('rolls back terminal CAS and item replacement when insertion fails, then recovers', async () => {
    const f = await fixture();
    const legacy = await seedLegacy(f, 'failed');
    await prisma.emailExtractedItem.create({
      data: {
        tenantId,
        jobId: legacy.id,
        ordinal: 0,
        rawText: 'LEGACY',
        confidence: 0.1,
        matchStatus: 'not_found',
      },
    });
    const h = harness(
      withTransaction(
        (tx) =>
          new Proxy(tx, {
            get(target, key): unknown {
              if (key !== 'emailExtractedItem') return Reflect.get(target, key);
              return {
                ...target.emailExtractedItem,
                createMany: async (
                  args: Prisma.EmailExtractedItemCreateManyArgs,
                ) => {
                  await target.emailExtractedItem.createMany(args);
                  const terminal =
                    await tx.emailExtractionJob.findUniqueOrThrow({
                      where: { id: legacy.id },
                    });
                  expect(terminal.sourceSnapshotJson).toMatchObject({
                    matching: {
                      matcherVersion: 'inbox-candidates-v1',
                      policyStatus: 'applied',
                      rerank: { status: 'not_requested' },
                    },
                  });
                  expect(args.data).toEqual(
                    expect.arrayContaining([
                      expect.objectContaining({
                        matchCandidatesJson: expect.objectContaining({
                          schemaVersion: 1,
                          matcherVersion: 'inbox-candidates-v1',
                          matching: expect.any(Object) as unknown,
                        }) as unknown,
                      }),
                    ]),
                  );
                  throw new Error('synthetic insert failure');
                },
              };
            },
          }),
      ),
    );
    const p = pendingProvider(h);
    const run = h.service
      .extractMessage(f.threadId, f.messageId, actor)
      .catch((e: unknown) => e);
    await p.started;
    const owned = await snapshot(f.messageId);
    p.resolve(completion());
    expect(await run).toEqual(new Error('synthetic insert failure'));
    expect(await snapshot(f.messageId)).toEqual(owned);
    await expire(f.messageId);
    await harness().service.extractMessage(f.threadId, f.messageId, actor);
    expect((await snapshot(f.messageId)).items.map((i) => i.rawText)).toEqual([
      'WINNER',
    ]);
  });

  it.each(['success', 'error'] as const)(
    'zero terminal %s CAS changes no row/items',
    async (outcome) => {
      const f = await fixture();
      const h = harness(
        withTransaction(
          (tx) =>
            new Proxy(tx, {
              get(target, key): unknown {
                if (key !== 'emailExtractionJob')
                  return Reflect.get(target, key);
                return {
                  ...target.emailExtractionJob,
                  updateMany: () => Promise.resolve({ count: 0 }),
                };
              },
            }),
        ),
      );
      const p = pendingProvider(h);
      const run = h.service
        .extractMessage(f.threadId, f.messageId, actor)
        .catch((e: unknown) => e);
      await p.started;
      const before = await snapshot(f.messageId);
      if (outcome === 'success') p.resolve(completion('EMPTY', true));
      else p.reject(new Error('synthetic'));
      await expectLost(run);
      expect(await snapshot(f.messageId)).toEqual(before);
    },
  );

  it('checks the database clock again after a row-lock wait expires the lease', async () => {
    const f = await fixture();
    const h = harness();
    const p = pendingProvider(h);
    const run = h.service
      .extractMessage(f.threadId, f.messageId, actor)
      .catch((e: unknown) => e);
    await p.started;
    const locked = deferred<void>();
    const release = deferred<void>();
    let before: Awaited<ReturnType<typeof snapshot>> | undefined;
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM email_extraction_jobs WHERE "tenantId" = ${tenantId} AND "messageId" = ${f.messageId}::uuid FOR UPDATE`;
      locked.resolve();
      await release.promise;
      // Shorten the lease only AFTER the test has observed the finalizer waiting
      // while the original five-minute lease is still live.
      await tx.$executeRaw`UPDATE email_extraction_jobs SET "leaseUntil" = clock_timestamp() + interval '200 milliseconds' WHERE "tenantId" = ${tenantId} AND "messageId" = ${f.messageId}::uuid`;
      before = await tx.emailExtractionJob.findFirstOrThrow({
        where: { tenantId, messageId: f.messageId },
        include: {
          items: { orderBy: { ordinal: 'asc' } },
          reviews: { orderBy: { generation: 'asc' } },
        },
      });
      await tx.$queryRaw`SELECT 1 AS slept FROM pg_sleep(0.25)`;
    });
    await locked.promise;
    p.resolve(completion());
    // Wait until PostgreSQL itself reports the finalizer blocked on the lock.
    let waiting = false;
    try {
      for (let i = 0; i < 100 && !waiting; i++) {
        const rows = await prisma.$queryRaw<
          Array<{ waiting: boolean; live: boolean }>
        >`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%email_extraction_jobs%' AND query LIKE '%FOR UPDATE%') AS waiting, "leaseUntil" > clock_timestamp() AS live FROM email_extraction_jobs WHERE "tenantId" = ${tenantId} AND "messageId" = ${f.messageId}::uuid`;
        waiting = rows[0]?.waiting ?? false;
        if (waiting) expect(rows[0]?.live).toBe(true);
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
    } finally {
      release.resolve();
      await holder;
    }
    expect(waiting).toBe(true);
    await expectLost(run);
    expect(await snapshot(f.messageId)).toEqual(before);
  });

  it('rolls back when the lease expires after item insertion before transaction return', async () => {
    const f = await fixture();
    let inserted = false;
    const h = harness(
      withTransaction(
        (tx) =>
          new Proxy(tx, {
            get(target, key): unknown {
              if (key !== 'emailExtractedItem') return Reflect.get(target, key);
              return {
                ...target.emailExtractedItem,
                createMany: async (
                  args: Prisma.EmailExtractedItemCreateManyArgs,
                ) => {
                  const result =
                    await target.emailExtractedItem.createMany(args);
                  inserted = true;
                  await tx.$queryRaw`SELECT 1 AS slept FROM pg_sleep(0.35)`;
                  return result;
                },
              };
            },
          }),
      ),
    );
    const p = pendingProvider(h);
    const run = h.service
      .extractMessage(f.threadId, f.messageId, actor)
      .catch((e: unknown) => e);
    await p.started;
    await prisma.$executeRaw`UPDATE email_extraction_jobs SET "leaseUntil" = clock_timestamp() + interval '200 milliseconds' WHERE "tenantId" = ${tenantId} AND "messageId" = ${f.messageId}::uuid`;
    const before = await snapshot(f.messageId);
    p.resolve(completion());
    await expectLost(run);
    expect(inserted).toBe(true);
    expect(await snapshot(f.messageId)).toEqual(before);
  });

  it('does not poison a new failed/retried generation with an old error (ABA)', async () => {
    const f = await fixture();
    const h = harness();
    const a = pendingProvider(h);
    const old = h.service
      .extractMessage(f.threadId, f.messageId, actor)
      .catch((e: unknown) => e);
    await a.started;
    await expire(f.messageId);
    h.provider.mockRejectedValueOnce(new Error('B error'));
    await expect(
      h.service.extractMessage(f.threadId, f.messageId, actor),
    ).rejects.toMatchObject({ status: 502 });
    const failed = await snapshot(f.messageId);
    const c = pendingProvider(h);
    const next = h.service.extractMessage(f.threadId, f.messageId, actor);
    await c.started;
    const before = await snapshot(f.messageId);
    expect(before.leaseToken).not.toBe(failed.leaseToken);
    a.reject(new Error('A error'));
    await expectLost(old);
    expect(await snapshot(f.messageId)).toEqual(before);
    c.resolve(completion());
    await next;
  });

  it('returns sanitized 502 for owned invalid output and provider error, retaining terminal token', async () => {
    const f = await fixture();
    const h = harness();
    h.provider.mockResolvedValueOnce({
      choices: [{ message: { content: 'private-invalid-json' } }],
    });
    await expect(
      h.service.extractMessage(f.threadId, f.messageId, actor),
    ).rejects.toMatchObject({
      status: 502,
      response: { code: 'EMAIL_EXTRACTION_FAILED', reason: 'INVALID_JSON' },
    });
    const first = await snapshot(f.messageId);
    expect(first.leaseUntil).toBeNull();
    expect(first.leaseToken).not.toBeNull();
    h.provider.mockRejectedValueOnce(new Error('private provider message'));
    await expect(
      h.service.extractMessage(f.threadId, f.messageId, actor),
    ).rejects.toMatchObject({
      status: 502,
      response: { reason: 'PROVIDER_ERROR' },
    });
    const second = await snapshot(f.messageId);
    expect(second.leaseToken).not.toBe(first.leaseToken);
    expect(second.items).toEqual([]);
    expect(JSON.stringify(second)).not.toContain('private');
  });

  it('recovers a committed completion after lost acknowledgement using canonical GET/POST', async () => {
    const f = await fixture();
    const h = harness(
      withTransaction(
        (tx) => tx,
        () => {
          throw new Error('synthetic lost acknowledgement');
        },
      ),
    );
    await expect(
      h.service.extractMessage(f.threadId, f.messageId, actor),
    ).rejects.toThrow('synthetic lost acknowledgement');
    const before = await snapshot(f.messageId);
    expect(before.status).toBe('completed');
    const get = await h.service.getExtraction(f.threadId, f.messageId, actor);
    const post = await h.service.extractMessage(f.threadId, f.messageId, actor);
    expect(get).toEqual(post);
    expect(post.items.map((i) => i.id)).toEqual(before.items.map((i) => i.id));
    expect(h.provider).toHaveBeenCalledTimes(1);
    expect(await snapshot(f.messageId)).toEqual(before);
  });
  it('U4 real PG unknown rerank usage survives committed completion with lost acknowledgement and never redispatches', async () => {
    const product = await fuzzyCatalog();
    try {
      const f = await fixture();
      const h = harness(
        withTransaction(
          (tx) => tx,
          () => {
            throw new Error('synthetic lost rerank commit acknowledgement');
          },
        ),
      );
      const paused = pendingRerank(h);
      const run = h.service
        .extractMessage(f.threadId, f.messageId, actor, { rerank: true })
        .catch((error: unknown) => error);
      const request = await paused.started;
      paused.response.resolve(ranking(request));
      expect(await run).toEqual(
        new Error('synthetic lost rerank commit acknowledgement'),
      );
      const before = await snapshot(f.messageId);
      expect(before).toMatchObject({
        status: 'completed',
        sourceSnapshotJson: {
          matching: {
            rerank: {
              status: 'succeeded',
              dispatched: true,
              usage: {
                status: 'unknown',
                inputTokens: null,
                outputTokens: null,
              },
              estimatedCostUsd: null,
            },
          },
        },
      });
      const read = await h.service.getExtraction(
        f.threadId,
        f.messageId,
        actor,
      );
      expect(
        await h.service.extractMessage(f.threadId, f.messageId, actor, {
          rerank: true,
        }),
      ).toEqual(read);
      expect(read.items.map((item) => item.id)).toEqual(
        before.items.map((item) => item.id),
      );
      expect(await snapshot(f.messageId)).toEqual(before);
      expect(h.provider).toHaveBeenCalledTimes(2);
    } finally {
      await prisma.catalogProduct.delete({ where: { id: product.id } });
    }
  });

  it('propagates catalog persistence errors without marking an owned job failed', async () => {
    const f = await fixture();
    const h = harness();
    jest
      .spyOn(h.products, 'matchItems')
      .mockRejectedValueOnce(new Error('synthetic catalog failure'));
    await expect(
      h.service.extractMessage(f.threadId, f.messageId, actor),
    ).rejects.toThrow('synthetic catalog failure');
    const row = await snapshot(f.messageId);
    expect(row.status).toBe('processing');
    expect(row.errorCode).toBeNull();
    expect(row.items).toEqual([]);
  });

  it('preserves disabled/no-text/source/tenant/mailbox boundaries before provider or writes', async () => {
    const f = await fixture();
    const h = harness();
    h.available.mockResolvedValue(false);
    expect(
      await h.service.extractMessage(f.threadId, f.messageId, actor),
    ).toMatchObject({ status: 'disabled' });
    expect(
      await prisma.emailExtractionJob.count({
        where: { tenantId, messageId: f.messageId },
      }),
    ).toBe(0);
    const empty = await fixture({ bodyText: ' ' });
    expect(
      await h.service.extractMessage(empty.threadId, empty.messageId, actor),
    ).toMatchObject({ status: 'no_text' });
    for (const options of [
      { direction: 'outgoing' },
      { sourceType: 'telegram' },
      { foreign: true },
    ]) {
      const denied = await fixture(options);
      await expect(
        h.service.extractMessage(denied.threadId, denied.messageId, actor),
      ).rejects.toBeInstanceOf(NotFoundException);
    }
    h.access.mockRejectedValueOnce(new ForbiddenException());
    await expect(
      h.service.extractMessage(f.threadId, f.messageId, actor),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.provider).not.toHaveBeenCalled();
    h.available.mockResolvedValue(true);
    await h.service.extractMessage(f.threadId, f.messageId, actor);
    const before = await snapshot(f.messageId);
    await prisma.salesIntakeMessage.update({
      where: { id: f.messageId },
      data: { bodyText: 'CHANGED' },
    });
    await expect(
      h.service.extractMessage(f.threadId, f.messageId, actor),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'EMAIL_EXTRACTION_SOURCE_CHANGED' },
    });
    expect(
      await h.service.getExtraction(f.threadId, f.messageId, actor),
    ).toMatchObject({ status: 'source_changed', items: [] });
    expect(await snapshot(f.messageId)).toEqual(before);
    expect(h.provider).toHaveBeenCalledTimes(1);
  });
});

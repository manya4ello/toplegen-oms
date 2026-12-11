import { HttpException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { InboxExtractionService } from './inbox-extraction.service';
import { InboxExtractionSourceService } from './extraction/inbox-extraction-source.service';
import { ProductMatcherService } from './extraction/product-matcher.service';
import { CompanyMatcherService } from './extraction/company-matcher.service';
import { EmailExtractionSettingsService } from '../settings/email-extraction-settings.service';
import { InboxCandidateRerankProvider } from './extraction/inbox-candidate-rerank.provider';
import { InboxExtractionReviewService } from './inbox-extraction-review.service';
import { buildExtractionReviewBaseline } from './extraction/inbox-extraction-review-snapshot';
import { senderMetadataHash } from './extraction/inbox-candidates-receipt';
import { AuditService } from '../users/audit.service';
import type { AttachmentsService } from '../attachments/attachments.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';

jest.mock('../attachments/attachments.service', () => ({
  AttachmentsService: class {},
}));
jest.mock('../email/email-connector-access.service', () => ({
  EmailConnectorAccessService: class {},
}));
jest.mock('../procurement/supplier-document-extraction.service', () => ({
  SupplierDocumentExtractionService: class {},
}));
jest.mock('../ai/ai-client.factory', () => ({ AiClientFactory: class {} }));
jest.mock('./inbox.service', () => ({ InboxService: class {} }));

const describePostgres =
  process.env.FEAT066_INBOX_EXTRACTION_REVIEW_PG_TESTS === 'true'
    ? describe
    : describe.skip;
const BODY = 'SKU: REVIEW-1 quantity 2';
const RAW_REVIEW_FIELDS =
  /originalSnapshotJson|currentStateJson|originalSnapshotHash/;
jest.setTimeout(30_000);

type Tx = Prisma.TransactionClient;
type TxWork = (tx: Tx) => Promise<unknown>;
type TxHook = (realTx: Tx, args: never) => Promise<unknown>;

const digest = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');
const rejected = (write: Promise<unknown>) => expect(write).rejects.toThrow();
const bodyEvidence = (quote: string) => ({
  sourceId: 'body',
  windowId: 'body:w0',
  quote,
  occurrence: 0,
});
const providerReply = (id: string, usage: object, items: object[]) => ({
  id,
  usage,
  choices: [{ message: { content: JSON.stringify({ items }) } }],
});

function requireDisposableDatabase() {
  const { DATABASE_URL, TEST_POSTGRES_URL, DATABASE_AUTO_CONNECT } =
    process.env;
  if (
    !DATABASE_URL ||
    DATABASE_URL !== TEST_POSTGRES_URL ||
    DATABASE_AUTO_CONNECT !== 'true'
  )
    throw new Error(
      'Review PG proof requires one explicit disposable DATABASE_URL/TEST_POSTGRES_URL and auto-connect',
    );
}

async function createTenants(prisma: PrismaService, ...ids: string[]) {
  for (const id of ids)
    await prisma.tenant.create({
      data: {
        id,
        name: 'Review synthetic storage proof',
        slug: `review-${id.replace(/-/g, '').slice(0, 22)}`,
        trialEndsAt: new Date('2030-01-01'),
        isTestTenant: true,
      },
    });
}

/** A client that answers the given keys itself and forwards everything else to the real client. */
function clientWith(client: PrismaService, overrides: Record<string, unknown>) {
  return new Proxy(client, {
    get(target, key): unknown {
      if (typeof key === 'string' && key in overrides) return overrides[key];
      const value: unknown = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** A transaction with one delegate method replaced; the hook still reaches the real transaction. */
function hookTx(tx: Tx, model: keyof Tx, method: string, hook: TxHook) {
  return new Proxy(tx, {
    get(target, key): unknown {
      if (key !== model) return Reflect.get(target, key);
      return new Proxy(Reflect.get(target, key) as object, {
        get: (delegate, name): unknown =>
          name === method
            ? (args: never) => hook(target, args)
            : Reflect.get(delegate, name),
      });
    },
  });
}

const hookedClient = (
  client: PrismaService,
  model: keyof Tx,
  method: string,
  hook: TxHook,
) =>
  clientWith(client, {
    $transaction: (work: TxWork) =>
      client.$transaction((tx) => work(hookTx(tx, model, method, hook))),
  });

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type Tracked<T> = {
  promise: Promise<T>;
  settled: Promise<PromiseSettledResult<T>[]>;
};

/** Observes rejection immediately so a started operation can always be settled in `finally`. */
function tracked<T>(promise: Promise<T>): Tracked<T> {
  return { promise, settled: Promise.allSettled([promise]) };
}

async function reachedBeforeCompletion(
  reached: Promise<void>,
  operation: Promise<unknown>,
) {
  await Promise.race([
    reached,
    operation.then(() => {
      throw new Error('Operation completed before the expected test barrier');
    }),
  ]);
}

describePostgres('durable generation originals on real PostgreSQL', () => {
  const tenantId = randomUUID();
  const foreignTenantId = randomUUID();
  const actor = {
    id: randomUUID(),
    tenantId,
    permissions: ['inbox.read', 'inbox.write', 'ai.use', 'products.read'],
    roles: [],
  } as unknown as AuthUser;
  let prisma: PrismaService;

  beforeAll(async () => {
    requireDisposableDatabase();
    prisma = new PrismaService();
    await prisma.connectIfConfigured();
    await createTenants(prisma, tenantId, foreignTenantId);
  });
  afterAll(async () => {
    if (!prisma) return;
    try {
      await prisma.emailExtractionJob.deleteMany({
        where: { tenantId: { in: [tenantId, foreignTenantId] } },
      });
    } finally {
      await prisma.$disconnect();
    }
  });

  async function fixture(ids?: { threadId: string; messageId: string }) {
    const thread = await prisma.salesIntakeThread.create({
      data: {
        ...(ids ? { id: ids.threadId } : {}),
        tenantId,
        sourceType: 'email',
        subject: 'Synthetic review',
        status: 'new',
      },
    });
    const message = await prisma.salesIntakeMessage.create({
      data: {
        ...(ids ? { id: ids.messageId } : {}),
        threadId: thread.id,
        direction: 'incoming',
        bodyText: BODY,
        senderText: 'buyer@example.invalid',
        receivedAt: new Date(),
        emailAttachmentDescriptorCount: 0,
        emailAttachmentDescriptorHash: 'sealed-empty',
        emailAttachmentDescriptorSealedAt: new Date(),
        emailAttachmentDescriptorStatus: 'accepted',
        emailAttachmentDeclaredTotalSize: 0n,
      },
    });
    return { threadId: thread.id, messageId: message.id };
  }

  function harness(
    client: PrismaService = prisma,
    empty = false,
    sourceClient: PrismaService = client,
  ) {
    const item = {
      rawText: 'REVIEW-1',
      sku: 'REVIEW-1',
      quantity: 2,
      confidence: 0.9,
      evidence: bodyEvidence(BODY),
    };
    const provider = jest
      .fn()
      .mockResolvedValue(
        providerReply(
          'synthetic-review-response',
          { prompt_tokens: 12, completion_tokens: 8 },
          empty ? [] : [item],
        ),
      );
    const access = {
      requireThreadCapability: jest.fn().mockResolvedValue(undefined),
    };
    const attachments = {
      fenceInboundIntakeSources: jest.fn().mockResolvedValue(undefined),
    };
    const sources = new InboxExtractionSourceService(
      sourceClient,
      attachments as never,
      {} as never,
      access as never,
    );
    const context = { getTenantId: () => tenantId };
    const factory = {
      isAvailable: jest.fn().mockResolvedValue(true),
      getClientBundle: jest.fn().mockResolvedValue({
        config: { model: 'fake-model', providerCode: 'fake' },
        client: { chat: { completions: { create: provider } } },
      }),
    };
    const service = new InboxExtractionService(
      access as never,
      client,
      factory as never,
      sources,
      access as never,
      attachments as never,
      new EmailExtractionSettingsService(client, context as never, {} as never),
      new ProductMatcherService(client, context as never),
      new CompanyMatcherService(client, context as never),
      new InboxCandidateRerankProvider(factory as never),
    );
    return { service, provider, sources };
  }

  const job = (messageId: string) =>
    prisma.emailExtractionJob.findFirstOrThrow({
      where: { tenantId, messageId },
      include: { items: { orderBy: { ordinal: 'asc' } } },
    });
  const reviews = (jobId: string) =>
    prisma.emailExtractionReview.findMany({
      where: { tenantId, jobId },
      orderBy: { generation: 'asc' },
    });

  async function extractedReview() {
    const f = await fixture();
    await harness().service.extractMessage(f.threadId, f.messageId, actor);
    const stored = await job(f.messageId);
    const [original] = await reviews(stored.id);
    return { stored, original: original! };
  }

  it('stores exact server originals at revision zero and keeps raw snapshots out of the public extraction', async () => {
    const f = await fixture();
    const h = harness();
    const result = await h.service.extractMessage(
      f.threadId,
      f.messageId,
      actor,
    );
    const stored = await job(f.messageId);
    const [review] = await reviews(stored.id);
    expect(review).toMatchObject({
      generation: 1,
      revision: 0,
      sourceContentHash: stored.sourceContentHash,
      completedAt: stored.completedAt,
      originalSnapshotJson: {
        items: [
          {
            id: stored.items[0]!.id,
            quantity: '2',
            unitPrice: null,
            confidence: '0.9',
          },
        ],
        sourceReceipt: stored.sourceSnapshotJson,
        provider: {
          code: 'fake',
          model: 'fake-model',
          responseId: 'synthetic-review-response',
          inputTokens: 12,
          outputTokens: 8,
        },
      },
      currentStateJson: {
        items: [
          {
            itemId: stored.items[0]!.id,
            revision: 0,
            disposition: 'unreviewed',
            productChoice: { kind: 'unresolved' },
          },
        ],
      },
    });
    expect(JSON.stringify(result)).not.toMatch(RAW_REVIEW_FIELDS);
    expect(h.provider).toHaveBeenCalledTimes(1);
  });

  describe('non-RFC UUID source and canonical candidate identities', () => {
    const suffix = randomUUID().slice(-12);
    const threadId = `dd660004-0000-0000-0000-${suffix}`;
    const messageId = `ee660004-0000-0000-0000-${suffix}`;
    const productId = `ff660004-0000-0000-0000-${suffix}`;
    const companyId = `aa660004-0000-0000-0000-${suffix}`;
    const contactId = `ab660004-0000-0000-0000-${suffix}`;
    const reader = {
      ...actor,
      roles: ['system_admin'],
      permissions: [...actor.permissions, 'companies.read'],
    } as AuthUser;
    const canonicalCounts = () =>
      Promise.all([
        prisma.catalogProduct.count({ where: { tenantId } }),
        prisma.crmCompany.count({ where: { tenantId } }),
        prisma.crmContact.count({ where: { companyId } }),
      ]);
    let f: Awaited<ReturnType<typeof fixture>>;
    let h: ReturnType<typeof harness>;
    let result: Awaited<ReturnType<InboxExtractionService['extractMessage']>>;
    let stored: Awaited<ReturnType<typeof job>>;
    let beforeCounts: number[];

    beforeAll(async () => {
      f = await fixture({ threadId, messageId });
      await prisma.catalogProduct.create({
        data: {
          id: productId,
          tenantId,
          internalCode: `review-non-rfc-${suffix}`,
          manufacturerPartNumber: 'REVIEW-1',
          defaultName: 'Synthetic non-RFC UUID product',
          baseUomCode: 'pcs',
        },
      });
      await prisma.crmCompany.create({
        data: {
          id: companyId,
          tenantId,
          legalName: 'Synthetic non-RFC company',
          displayName: 'Synthetic non-RFC company',
          managerUserId: actor.id,
        },
      });
      await prisma.crmContact.create({
        data: {
          id: contactId,
          companyId,
          fullName: 'Synthetic non-RFC contact',
          email: 'buyer@example.invalid',
        },
      });
      beforeCounts = await canonicalCounts();
      h = harness();
      result = await h.service.extractMessage(threadId, messageId, reader);
      stored = await job(messageId);
    });
    afterAll(async () => {
      // The sealed source message and thread go away with the disposable test database.
      await prisma.emailExtractionJob.deleteMany({
        where: { tenantId, messageId },
      });
      await prisma.crmContact.deleteMany({
        where: { id: contactId, companyId },
      });
      await prisma.crmCompany.deleteMany({
        where: { tenantId, id: companyId },
      });
      await prisma.catalogProduct.deleteMany({
        where: { tenantId, id: productId },
      });
    });

    it('accepts non-RFC UUIDs as source thread and message ids', async () => {
      expect(f).toEqual({ threadId, messageId });
      expect(
        await prisma.salesIntakeMessage.findUniqueOrThrow({
          where: { id: messageId },
        }),
      ).toMatchObject({
        id: messageId,
        threadId,
      });
    });

    it('completes extraction and matches non-RFC product and sender candidates', () => {
      expect(result).toMatchObject({
        status: 'completed',
        items: [
          {
            id: stored.items[0]!.id,
            matchStatus: 'matched',
            matchedProductId: productId,
            matchCandidates: [{ id: productId }],
          },
        ],
        matching: {
          sender: { status: 'matched', candidates: [{ companyId, contactId }] },
        },
      });
      expect(stored).toMatchObject({
        threadId,
        messageId,
        status: 'completed',
        items: [{ matchedProductId: productId }],
      });
    });

    it('retains the non-RFC identities in the original and leaves the review state unresolved', async () => {
      const originals = await reviews(stored.id);
      expect(originals).toHaveLength(1);
      const original = originals[0]!;
      expect(original).toMatchObject({
        revision: 0,
        generation: 1,
        sourceContentHash: stored.sourceContentHash,
        originalSnapshotJson: {
          jobId: stored.id,
          threadId,
          messageId,
          items: [
            {
              id: stored.items[0]!.id,
              matchedProductId: productId,
              matchingReceipt: { candidates: [{ id: productId }] },
            },
          ],
          sourceReceipt: {
            matching: {
              sender: {
                status: 'matched',
                candidates: [{ companyId, contactId }],
              },
            },
          },
        },
        currentStateJson: {
          items: [
            {
              itemId: stored.items[0]!.id,
              revision: 0,
              disposition: 'unreviewed',
              productChoice: { kind: 'unresolved' },
            },
          ],
          counterparty: { revision: 0, choice: { kind: 'unresolved' } },
        },
      });
      expect(original.originalSnapshotHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('GET and reuse return the same result with no writes, no provider call and no raw review fields', async () => {
      const originals = await reviews(stored.id);
      const get = await h.service.getExtraction(threadId, messageId, reader);
      const reuse = await h.service.extractMessage(threadId, messageId, reader);
      expect(get).toEqual(result);
      expect(reuse).toEqual(result);
      expect(await reviews(stored.id)).toEqual(originals);
      expect(await job(messageId)).toEqual(stored);
      expect(await canonicalCounts()).toEqual(beforeCounts);
      expect(h.provider).toHaveBeenCalledTimes(1);
      for (const response of [result, get, reuse])
        expect(JSON.stringify(response)).not.toMatch(RAW_REVIEW_FIELDS);
    });
  });

  it('stores an honest empty generation', async () => {
    const f = await fixture();
    await harness(prisma, true).service.extractMessage(
      f.threadId,
      f.messageId,
      actor,
    );
    const [review] = await reviews((await job(f.messageId)).id);
    expect(review).toMatchObject({
      revision: 0,
      originalSnapshotJson: { items: [] },
      currentStateJson: { items: [] },
    });
  });

  it('refresh retains older originals, proposals and revisions and starts a new unreviewed generation', async () => {
    const f = await fixture();
    const h = harness();
    const first = await h.service.extractMessage(
      f.threadId,
      f.messageId,
      actor,
    );
    const oldJob = await job(f.messageId);
    const [original] = await reviews(oldJob.id);
    // Later state is seeded directly: this proves storage retention, not command support.
    const proposal = await prisma.emailExtractionEntityProposal.create({
      data: {
        tenantId,
        reviewId: original!.id,
        kind: 'product',
        originalItemId: oldJob.items[0]!.id,
        payloadJson: {
          name: 'Synthetic proposed product',
          sku: null,
          mpn: null,
          brand: null,
          description: null,
          unit: null,
        },
        revision: 1,
        status: 'proposed',
      },
    });
    const revision = await prisma.emailExtractionReviewRevision.create({
      data: {
        tenantId,
        reviewId: original!.id,
        revision: 1,
        operationId: randomUUID(),
        requestHash: 'a'.repeat(64),
        actorId: actor.id,
        actorPrincipalType: 'human',
        targetType: 'proposal',
        targetProposalId: proposal.id,
        beforeJson: Prisma.JsonNull,
        afterJson: { proposalId: proposal.id },
        changedCategoriesJson: ['product_proposal'],
      },
    });
    await prisma.emailExtractionReview.updateMany({
      where: { tenantId, id: original!.id },
      data: { revision: 1 },
    });
    const retained = await prisma.emailExtractionReview.findFirstOrThrow({
      where: { tenantId, id: original!.id },
    });
    await h.service.extractMessage(f.threadId, f.messageId, actor, {
      mode: 'refresh_sources',
      expectedGeneration: first.generation,
      expectedSourceHash: first.currentSourceHash,
    });
    const generations = await reviews(oldJob.id);
    expect(generations).toHaveLength(2);
    expect(generations[0]).toEqual(retained);
    expect((await job(f.messageId)).items[0]!.id).not.toBe(oldJob.items[0]!.id);
    expect(generations[1]).toMatchObject({
      generation: 2,
      revision: 0,
      currentStateJson: { items: [{ revision: 0, disposition: 'unreviewed' }] },
    });
    expect(
      await prisma.emailExtractionEntityProposal.findFirst({
        where: { tenantId, id: proposal.id },
      }),
    ).toEqual(proposal);
    expect(
      await prisma.emailExtractionReviewRevision.findFirst({
        where: { tenantId, id: revision.id },
      }),
    ).toEqual(revision);
  });

  it.each([
    'insert_failure',
    'duplicate_constraint',
    'post_write_fence_denial',
  ] as const)(
    'rolls back the baseline, items and job completion after %s',
    async (mode) => {
      const f = await fixture();
      let inserted = false;
      let denyFinalFence = false;
      let claimedLeaseUntil: Date | null = null;
      let originalDeadlineChecked = false;
      let finalFenceInjections = 0;
      const hooked = hookedClient(
        prisma,
        'emailExtractionReview',
        'create',
        async (tx, args: Prisma.EmailExtractionReviewCreateArgs) => {
          const result = await tx.emailExtractionReview.create(args);
          inserted = true;
          if (mode === 'insert_failure')
            throw new Error('synthetic review insertion failure');
          if (mode === 'duplicate_constraint')
            return tx.emailExtractionReview.create(args);
          denyFinalFence = true;
          return result;
        },
      );
      const client =
        mode === 'post_write_fence_denial'
          ? clientWith(hooked, {
              $transaction: (work: TxWork) =>
                hooked.$transaction((tx) =>
                  work(
                    new Proxy(tx, {
                      get(target, key): unknown {
                        if (key !== '$queryRaw') {
                          const value: unknown = Reflect.get(target, key);
                          return typeof value === 'function'
                            ? value.bind(target)
                            : value;
                        }
                        return async (
                          query: TemplateStringsArray | Prisma.Sql,
                          ...values: unknown[]
                        ) => {
                          const finalFence =
                            'raw' in query &&
                            query.length === 2 &&
                            query[0]?.trim() === 'SELECT clock_timestamp() <' &&
                            query[1]?.trim() === '::timestamptz AS live';
                          if (!finalFence)
                            return target.$queryRaw(query, ...values);
                          // Deny only the post-write fence, using the actual PostgreSQL query.
                          expect(inserted).toBe(true);
                          expect(denyFinalFence).toBe(true);
                          expect(finalFenceInjections).toBe(0);
                          expect(values).toHaveLength(1);
                          if (
                            !(values[0] instanceof Date) ||
                            !claimedLeaseUntil
                          )
                            throw new Error(
                              'Final fence must bind the actual claimed lease deadline',
                            );
                          expect(values[0].getTime()).toBe(
                            claimedLeaseUntil.getTime(),
                          );
                          const original = await target.$queryRaw<
                            Array<{ live: boolean }>
                          >(query, ...values);
                          expect(original).toEqual([{ live: true }]);
                          originalDeadlineChecked = true;
                          denyFinalFence = false;
                          finalFenceInjections++;
                          const denied = await target.$queryRaw<
                            Array<{ live: boolean }>
                          >(query, new Date(0));
                          expect(denied).toEqual([{ live: false }]);
                          return denied;
                        };
                      },
                    }),
                  ),
                ),
            })
          : hooked;
      const h = harness(client);
      if (mode === 'post_write_fence_denial')
        h.provider.mockImplementationOnce(async () => {
          const claimed = await job(f.messageId);
          expect(claimed.status).toBe('processing');
          if (!claimed.leaseUntil)
            throw new Error(
              'Processing job must have a claimed lease deadline',
            );
          claimedLeaseUntil = new Date(claimed.leaseUntil.getTime());
          return { choices: [{ message: { content: '{"items":[]}' } }] };
        });
      const extraction = h.service.extractMessage(
        f.threadId,
        f.messageId,
        actor,
      );
      if (mode === 'post_write_fence_denial') {
        await expect(extraction).rejects.toThrow();
        await expect(extraction).rejects.toMatchObject({
          response: { code: 'EMAIL_EXTRACTION_ATTEMPT_LOST' },
        });
        expect(originalDeadlineChecked).toBe(true);
        expect(finalFenceInjections).toBe(1);
        expect(denyFinalFence).toBe(false);
      } else {
        await expect(extraction).rejects.toThrow(
          mode === 'insert_failure'
            ? 'synthetic review insertion failure'
            : undefined,
        );
      }
      expect(inserted).toBe(true);
      const stored = await job(f.messageId);
      expect(stored).toMatchObject({
        status: 'processing',
        completedAt: null,
        sourceSnapshotJson: null,
        items: [],
      });
      expect(await reviews(stored.id)).toEqual([]);
    },
  );

  it('snapshots the exact Decimal values PostgreSQL holds after insertion, not the provider object', async () => {
    const f = await fixture();
    // A storage hook changes the row after insert: this proves the snapshot boundary, not provider fact quality.
    const client = hookedClient(
      prisma,
      'emailExtractedItem',
      'createMany',
      async (tx, args: Prisma.EmailExtractedItemCreateManyArgs) => {
        const result = await tx.emailExtractedItem.createMany(args);
        await tx.$executeRaw`UPDATE email_extracted_items
          SET quantity=99999999999999.1234, "unitPrice"=999999999999.123456
          WHERE "tenantId"=${tenantId} AND "jobId" IN (SELECT id FROM email_extraction_jobs
            WHERE "tenantId"=${tenantId} AND "messageId"=${f.messageId}::uuid)`;
        return result;
      },
    );
    await harness(client).service.extractMessage(
      f.threadId,
      f.messageId,
      actor,
    );
    const stored = await job(f.messageId);
    const exact = {
      quantity: '99999999999999.1234',
      unitPrice: '999999999999.123456',
    };
    expect(stored.items[0]!.quantity!.toString()).toBe(exact.quantity);
    expect((await reviews(stored.id))[0]).toMatchObject({
      originalSnapshotJson: { items: [exact] },
      currentStateJson: { items: [{ facts: exact }] },
    });
  });

  it('GET and reuse of a populated legacy completed job stay read-only and do no source or provider work', async () => {
    const f = await fixture();
    const legacy = await prisma.emailExtractionJob.create({
      data: {
        tenantId,
        ...f,
        requestedByUserId: actor.id,
        sourceContentHash: digest(BODY),
        status: 'completed',
        promptVersion: 'legacy',
        inputCharCount: BODY.length,
        completedAt: new Date(),
      },
    });
    await prisma.emailExtractedItem.create({
      data: {
        tenantId,
        jobId: legacy.id,
        ordinal: 0,
        rawText: 'LEGACY',
        confidence: 0.5,
        matchStatus: 'not_found',
      },
    });
    const before = await job(f.messageId);
    const h = harness();
    const prepare = jest.spyOn(h.sources, 'prepare');
    const writes = jest.spyOn(prisma, '$transaction');
    const get = await h.service.getExtraction(f.threadId, f.messageId, actor);
    expect(
      await h.service.extractMessage(f.threadId, f.messageId, actor, {
        rerank: true,
      }),
    ).toEqual(get);
    expect(await job(f.messageId)).toEqual(before);
    expect(await reviews(legacy.id)).toEqual([]);
    expect(prepare).not.toHaveBeenCalled();
    expect(h.provider).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    writes.mockRestore();
  });

  it('fails closed before preparation or provider dispatch when completion persistence is unavailable', async () => {
    const f = await fixture();
    const failure = new Error('synthetic completion persistence unavailable');
    const query = jest.fn().mockRejectedValue(failure);
    // Capture reads the real source; only the completion client's database clock fails.
    const h = harness(clientWith(prisma, { $queryRaw: query }), false, prisma);
    const capture = jest.spyOn(h.sources, 'captureSnapshot');
    const prepare = jest.spyOn(h.sources, 'prepare');
    const transactions = jest.spyOn(prisma, '$transaction');
    const createReview = jest.spyOn(prisma.emailExtractionReview, 'create');
    await expect(
      h.service.extractMessage(f.threadId, f.messageId, actor),
    ).rejects.toBe(failure);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(await capture.mock.results[0]!.value).toMatchObject({
      tenantId,
      threadId: f.threadId,
      messageId: f.messageId,
      captureKnown: true,
    });
    expect(query).toHaveBeenCalledTimes(1);
    expect(
      await prisma.emailExtractionJob.count({
        where: { tenantId, messageId: f.messageId },
      }),
    ).toBe(0);
    expect(transactions).not.toHaveBeenCalled();
    expect(createReview).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    expect(h.provider).not.toHaveBeenCalled();
    transactions.mockRestore();
    createReview.mockRestore();
  });

  describe('database constraints', () => {
    const companyProposal = (reviewId: string) => ({
      tenantId,
      reviewId,
      kind: 'company',
      payloadJson: { displayName: 'Synthetic' },
    });
    const revisionRow = (reviewId: string) => ({
      tenantId,
      reviewId,
      revision: 1,
      operationId: randomUUID(),
      requestHash: 'a'.repeat(64),
      actorId: actor.id,
      actorPrincipalType: 'human',
      targetType: 'counterparty',
      beforeJson: Prisma.JsonNull,
      afterJson: { kind: 'unresolved' },
      changedCategoriesJson: ['counterparty'],
    });

    it('rejects a duplicate generation and a review copied into a foreign tenant', async () => {
      const { stored, original } = await extractedReview();
      const baseline = {
        tenantId,
        jobId: stored.id,
        generation: original.generation,
        sourceSchemaVersion: original.sourceSchemaVersion,
        sourceContentHash: original.sourceContentHash,
        originalSnapshotHash: original.originalSnapshotHash,
        originalSnapshotJson:
          original.originalSnapshotJson as Prisma.InputJsonObject,
        currentStateJson: original.currentStateJson as Prisma.InputJsonObject,
        completedAt: original.completedAt,
      };
      await rejected(prisma.emailExtractionReview.create({ data: baseline }));
      await rejected(
        prisma.emailExtractionReview.create({
          data: { ...baseline, tenantId: foreignTenantId, generation: 9 },
        }),
      );
    });

    it('rejects a proposal row whose tenant is not the tenant of its review', async () => {
      const { original } = await extractedReview();
      await rejected(
        prisma.emailExtractionEntityProposal.create({
          data: { ...companyProposal(original.id), tenantId: foreignTenantId },
        }),
      );
    });

    it('rejects revision rows with a foreign tenant, a duplicate operation or a duplicate number', async () => {
      const { original } = await extractedReview();
      const data = revisionRow(original.id);
      await rejected(
        prisma.emailExtractionReviewRevision.create({
          data: { ...data, tenantId: foreignTenantId },
        }),
      );
      await prisma.emailExtractionReviewRevision.create({ data });
      await rejected(
        prisma.emailExtractionReviewRevision.create({
          data: { ...data, revision: 2 },
        }),
      );
      await rejected(
        prisma.emailExtractionReviewRevision.create({
          data: { ...data, operationId: randomUUID() },
        }),
      );
    });

    it('rejects updates of a retained revision and of the retained original hash', async () => {
      const { original } = await extractedReview();
      const revision = await prisma.emailExtractionReviewRevision.create({
        data: revisionRow(original.id),
      });
      await rejected(
        prisma.emailExtractionReviewRevision.updateMany({
          where: { tenantId, id: revision.id },
          data: { requestHash: 'b'.repeat(64) },
        }),
      );
      await rejected(
        prisma.emailExtractionReview.updateMany({
          where: { tenantId, id: original.id },
          data: { originalSnapshotHash: 'b'.repeat(64) },
        }),
      );
    });

    it('rejects revision targets outside the review: an unknown item or a proposal of another review', async () => {
      const { original } = await extractedReview();
      const data = revisionRow(original.id);
      await prisma.emailExtractionReviewRevision.create({ data });
      const next = { ...data, revision: 2 };
      await rejected(
        prisma.emailExtractionReviewRevision.create({
          data: {
            ...next,
            operationId: randomUUID(),
            targetType: 'item',
            targetItemId: randomUUID(),
          },
        }),
      );
      const other = await extractedReview();
      const otherProposal = await prisma.emailExtractionEntityProposal.create({
        data: companyProposal(other.original.id),
      });
      await rejected(
        prisma.emailExtractionReviewRevision.create({
          data: {
            ...next,
            operationId: randomUUID(),
            targetType: 'proposal',
            targetProposalId: otherProposal.id,
          },
        }),
      );
    });

    it('allows one active product proposal per mention, with editing, withdrawal and re-proposal', async () => {
      const { stored, original } = await extractedReview();
      const data = {
        tenantId,
        reviewId: original.id,
        kind: 'product',
        originalItemId: stored.items[0]!.id,
        payloadJson: { name: 'Synthetic' },
      };
      await rejected(
        prisma.emailExtractionEntityProposal.create({
          data: { ...data, originalItemId: randomUUID() },
        }),
      );
      const first = await prisma.emailExtractionEntityProposal.create({ data });
      await rejected(prisma.emailExtractionEntityProposal.create({ data }));
      const where = { tenantId, reviewId: original.id, id: first.id };
      expect(
        await prisma.emailExtractionEntityProposal.updateMany({
          where,
          data: { payloadJson: { name: 'Edited' }, revision: 2 },
        }),
      ).toEqual({ count: 1 });
      await prisma.emailExtractionEntityProposal.updateMany({
        where,
        data: { status: 'withdrawn', revision: 3 },
      });
      expect(
        (await prisma.emailExtractionEntityProposal.create({ data })).id,
      ).not.toBe(first.id);
      expect(
        await prisma.emailExtractionReviewRevision.count({
          where: { tenantId, reviewId: original.id },
        }),
      ).toBe(0);
    });

    it('allows one active company proposal per review beside an active product proposal, with re-proposal', async () => {
      const { stored, original } = await extractedReview();
      await prisma.emailExtractionEntityProposal.create({
        data: {
          tenantId,
          reviewId: original.id,
          kind: 'product',
          originalItemId: stored.items[0]!.id,
          payloadJson: { name: 'Synthetic' },
        },
      });
      const data = {
        tenantId,
        reviewId: original.id,
        kind: 'company',
        payloadJson: { displayName: 'Synthetic company' },
      };
      const company = await prisma.emailExtractionEntityProposal.create({
        data,
      });
      await rejected(prisma.emailExtractionEntityProposal.create({ data }));
      await prisma.emailExtractionEntityProposal.updateMany({
        where: { tenantId, reviewId: original.id, id: company.id },
        data: { status: 'withdrawn', revision: 2 },
      });
      expect(
        (await prisma.emailExtractionEntityProposal.create({ data })).id,
      ).not.toBe(company.id);
      expect(
        await prisma.emailExtractionReviewRevision.count({
          where: { tenantId, reviewId: original.id },
        }),
      ).toBe(0);
    });
  });
});

describePostgres('manual review transactions on real PostgreSQL', () => {
  const tenantId = randomUUID();
  const otherTenant = randomUUID();
  const role = `review-manual-${tenantId}`;
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: `review-${tenantId}`,
    displayName: 'Synthetic reviewer',
    roles: [role],
    permissions: [
      'inbox.read',
      'inbox.write',
      'products.read',
      'companies.read',
    ],
  };
  const rolePermissions = [...actor.permissions, 'ai.use'];
  const withoutCompanies = {
    ...actor,
    permissions: actor.permissions.filter((p) => p !== 'companies.read'),
  };
  const SENDER = 'sender@example.com';
  const SOURCE_CHANGED = { response: { code: 'EMAIL_REVIEW_SOURCE_CHANGED' } };
  const tenant = new TenantContextService();
  const uploadsRoot = path.resolve(
    process.env.UPLOADS_DIR || path.join(process.cwd(), 'uploads'),
  );
  const UPLOAD_PREFIX = 'manual-review-pg-';
  let prisma: PrismaService;
  let audit: AuditService;
  let source: InboxExtractionSourceService;
  let review: InboxExtractionReviewService;
  let attachments: AttachmentsService;
  let extractor: InboxExtractionService;
  let directory: string;
  const provider = jest.fn(() =>
    Promise.resolve(
      providerReply(
        'synthetic-review-refresh',
        { prompt_tokens: 3, completion_tokens: 2 },
        [
          {
            rawText: 'SKU',
            sku: 'SKU',
            confidence: 0.8,
            evidence: bodyEvidence('SKU'),
          },
        ],
      ),
    ),
  );
  const run = <T>(fn: () => T) =>
    tenant.run(tenantId, async () => await fn()) as Promise<Awaited<T>>;
  const setRolePermissions = (permissionsJson: string[]) =>
    run(() =>
      prisma.authRole.updateMany({
        where: { tenantId, code: role },
        data: { permissionsJson },
      }),
    );
  const setActorRoles = (rolesJson: string[]) =>
    run(() =>
      prisma.authUser.updateMany({
        where: { tenantId, id: actor.id },
        data: { rolesJson },
      }),
    );

  beforeAll(async () => {
    requireDisposableDatabase();
    prisma = new PrismaService(tenant);
    await prisma.connectIfConfigured();
    await createTenants(prisma, tenantId, otherTenant);
    await run(() =>
      prisma.authRole.create({
        data: {
          tenantId,
          code: role,
          displayName: 'Review manual',
          description: 'Owned review fixture',
          isSystem: false,
          permissionsJson: rolePermissions,
        },
      }),
    );
    await run(() =>
      prisma.authUser.create({
        data: {
          id: actor.id,
          tenantId,
          login: actor.login,
          displayName: actor.displayName,
          rolesJson: actor.roles,
          permissionsJson: [],
        },
      }),
    );
    audit = new AuditService(prisma, tenant, new RequestContextService());
    const { EmailConnectorAccessService: RealAccess } = jest.requireActual<
      typeof import('../email/email-connector-access.service')
    >('../email/email-connector-access.service');
    const { AttachmentsService: RealAttachments } = jest.requireActual<
      typeof import('../attachments/attachments.service')
    >('../attachments/attachments.service');
    const access = new RealAccess(prisma);
    attachments = new RealAttachments(prisma, audit, tenant, undefined, access);
    source = new InboxExtractionSourceService(
      prisma,
      attachments,
      {} as never,
      access,
    );
    const settings = new EmailExtractionSettingsService(prisma, tenant, audit);
    review = new InboxExtractionReviewService(
      prisma,
      source,
      access,
      attachments,
      audit,
      settings,
    );
    const factory = {
      isAvailable: () => Promise.resolve(true),
      getClientBundle: () =>
        Promise.resolve({
          config: { model: 'synthetic', providerCode: 'synthetic' },
          client: { chat: { completions: { create: provider } } },
        }),
    };
    extractor = new InboxExtractionService(
      {
        requireThreadCapability: (threadId: string, who: AuthUser) =>
          access.requireThreadCapability(who, threadId, 'read'),
      } as never,
      prisma,
      factory as never,
      source,
      access,
      attachments,
      settings,
      new ProductMatcherService(prisma, tenant),
      new CompanyMatcherService(prisma, tenant),
      new InboxCandidateRerankProvider(factory as never),
    );
    fs.mkdirSync(uploadsRoot, { recursive: true });
    directory = fs.mkdtempSync(path.join(uploadsRoot, UPLOAD_PREFIX));
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    // Tests revoke authority on the shared role and actor; each test starts from the full grant.
    await setRolePermissions(rolePermissions);
    await setActorRoles([role]);
  });
  afterAll(async () => {
    await prisma?.$disconnect();
    if (
      directory &&
      path.resolve(directory).startsWith(uploadsRoot + path.sep) &&
      path.basename(directory).startsWith(UPLOAD_PREFIX)
    )
      fs.rmSync(directory, { recursive: true, force: true });
  });

  async function fixture(
    options: {
      count?: number;
      legacy?: boolean;
      missingBaseline?: boolean;
      attachments?: boolean;
      uniqueProductId?: string;
      uniqueCompanyId?: string;
    } = {},
  ) {
    return run(async () => {
      const connector = await prisma.emailConnector.create({
        data: {
          tenantId,
          provider: 'GOOGLE',
          providerMailboxId: randomUUID(),
          ownership: 'ORGANIZATION',
          lifecycle: 'ACTIVE',
          canonicalEmail: `mail-${randomUUID()}@example.com`,
        },
      });
      const grant = await prisma.emailConnectorGrant.create({
        data: {
          tenantId,
          connectorId: connector.id,
          userId: actor.id,
          canRead: true,
        },
      });
      const thread = await prisma.salesIntakeThread.create({
        data: {
          tenantId,
          sourceType: 'email',
          subject: 'Manual synthetic',
          status: 'new',
          ownerUserId: actor.id,
        },
      });
      const messageId = randomUUID();
      const bytes = Buffer.from('retained byte evidence');
      const manifests: Array<{ id: string; file: string }> = [];
      await prisma.$transaction(async (tx) => {
        await tx.salesIntakeMessage.create({
          data: {
            id: messageId,
            threadId: thread.id,
            channel: 'email',
            connectorId: connector.id,
            direction: 'incoming',
            bodyText: 'SKU',
            senderText: SENDER,
            receivedAt: new Date(),
            emailAttachmentDescriptorHash: digest(messageId),
            emailAttachmentDescriptorCount: options.attachments ? 2 : 0,
            emailAttachmentDescriptorStatus: 'accepted',
            emailAttachmentDescriptorSealedAt: new Date(),
            emailAttachmentDeclaredTotalSize: options.attachments
              ? BigInt(bytes.length * 2)
              : 0n,
          },
        });
        for (let ordinal = 0; options.attachments && ordinal < 2; ordinal++) {
          const manifest = await tx.salesIntakeEmailAttachment.create({
            data: {
              tenantId,
              threadId: thread.id,
              messageId,
              ordinal,
              provider: 'imap',
              connectorId: connector.id,
              providerMessageId: messageId,
              providerPartPath: String(ordinal),
              fileName: `evidence-${ordinal}.bin`,
              mimeType: 'application/octet-stream',
              declaredSize: bytes.length,
              status: 'observed',
            },
          });
          manifests.push({
            id: manifest.id,
            file: path.join(directory, manifest.id),
          });
        }
      });
      for (const [ordinal, manifest] of manifests.entries()) {
        fs.writeFileSync(manifest.file, bytes);
        const attachment = await prisma.attachment.create({
          data: {
            tenantId,
            entityType: 'sales_intake_message',
            entityId: messageId,
            fileName: `evidence-${ordinal}.bin`,
            mimeType: 'application/octet-stream',
            fileSize: bytes.length,
            contentHash: digest(bytes),
            storageKey: manifest.file,
            uploadedBy: 'Synthetic reviewer',
            uploadedByUserId: actor.id,
          },
        });
        await prisma.$transaction(async (tx) => {
          const token = randomUUID();
          const where = { tenantId, id: manifest.id, status: 'observed' };
          await tx.salesIntakeEmailAttachment.updateMany({
            where: { ...where, processingLeaseToken: null },
            data: {
              processingLeaseToken: token,
              processingLeaseUntil: new Date(Date.now() + 60_000),
            },
          });
          const changed = await tx.salesIntakeEmailAttachment.updateMany({
            where: { ...where, processingLeaseToken: token },
            data: {
              status: 'stored',
              attachmentId: attachment.id,
              actualSize: bytes.length,
              contentHash: digest(bytes),
              processingLeaseToken: null,
              processingLeaseUntil: null,
            },
          });
          expect(changed.count).toBe(1);
        });
      }
      const snapshot = await source.captureSnapshot(
        thread.id,
        messageId,
        actor,
      );
      const senderHash = senderMetadataHash(SENDER);
      const matching = {
        schemaVersion: 1,
        matcherVersion: 'inbox-candidates-v1',
        policy: null,
        policyStatus: 'unavailable',
        sender: options.uniqueCompanyId
          ? {
              schemaVersion: 1,
              senderHash,
              status: 'matched',
              reason: null,
              method: 'exact',
              truncated: false,
              retrievedRows: 1,
              candidates: [
                {
                  companyId: options.uniqueCompanyId,
                  companyDisplayName: 'Original sender',
                  contactId: null,
                  contactName: null,
                  email: SENDER,
                  matchedBy: ['company_email'],
                },
              ],
            }
          : {
              schemaVersion: 1,
              senderHash,
              status: 'not_evaluated',
              reason: 'companies_permission_required',
            },
        rerank: { status: 'not_requested', reason: null },
      };
      const receipt = {
        ...source.toSnapshotJson(
          snapshot,
          {
            sourceHash: snapshot.sourceHash,
            sourceSchemaVersion: snapshot.sourceSchemaVersion,
            sourceCoverage: {
              status: options.attachments ? 'partial' : 'complete',
              declaredAttachmentCount: manifests.length,
              representedAttachmentCount: manifests.length,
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
        matching,
      };
      const job = await prisma.emailExtractionJob.create({
        data: {
          tenantId,
          threadId: thread.id,
          messageId,
          requestedByUserId: actor.id,
          sourceContentHash: options.legacy
            ? snapshot.bodyHash
            : snapshot.sourceHash,
          sourceSchemaVersion: options.legacy
            ? null
            : snapshot.sourceSchemaVersion,
          sourceSnapshotJson: options.legacy
            ? Prisma.DbNull
            : (receipt as Prisma.InputJsonObject),
          status: 'completed',
          generation: 1,
          promptVersion: 'synthetic-review',
          inputCharCount: 3,
          completedAt: new Date(),
        },
      });
      for (let ordinal = 0; ordinal < (options.count ?? 4); ordinal++)
        await prisma.emailExtractedItem.create({
          data: {
            tenantId,
            jobId: job.id,
            ordinal,
            rawText: 'SKU',
            sku: 'SKU',
            quantity: '2',
            confidence: '0.8',
            matchStatus: options.uniqueProductId ? 'matched' : 'ambiguous',
            matchedProductId: options.uniqueProductId ?? null,
            sourceEvidenceJson: options.legacy
              ? Prisma.DbNull
              : {
                  sourceId: 'body',
                  windowId: 'body:w0',
                  quote: 'SKU',
                  start: 0,
                  end: 3,
                  segments: [],
                },
            matchCandidatesJson: options.legacy
              ? Prisma.JsonNull
              : {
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
        include: { items: { orderBy: { ordinal: 'asc' } } },
      });
      if (!options.legacy && !options.missingBaseline)
        await prisma.emailExtractionReview.create({
          data: {
            tenantId,
            jobId: job.id,
            generation: 1,
            sourceSchemaVersion: snapshot.sourceSchemaVersion,
            sourceContentHash: snapshot.sourceHash,
            completedAt: stored.completedAt,
            ...buildExtractionReviewBaseline(stored),
          },
        });
      return {
        threadId: thread.id,
        messageId,
        jobId: job.id,
        items: stored.items,
        snapshot,
        grantId: grant.id,
        connectorId: connector.id,
        manifests,
      };
    });
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  type Kind = 'product' | 'company';
  type ReviewView = Extract<
    Awaited<ReturnType<InboxExtractionReviewService['getReview']>>,
    { state: unknown }
  >;

  const read = (f: Fixture, query: unknown = {}, who = actor) =>
    run(() =>
      review.getReview(f.threadId, f.messageId, who, query),
    ) as Promise<ReviewView>;
  const save = (f: Fixture, command: unknown, who = actor) =>
    run(() => review.updateReview(f.threadId, f.messageId, who, command));

  /** Compare-and-swap fields from a current read. */
  const cas = (current: {
    generation: unknown;
    sourceHash: unknown;
    revision: unknown;
  }) => ({
    operationId: randomUUID(),
    expectedGeneration: current.generation,
    expectedSourceHash: current.sourceHash,
    expectedRevision: current.revision,
  });
  /** Compare-and-swap fields a new fixture must accept without reading it first. */
  const freshCas = (f: Fixture) =>
    cas({ generation: 1, sourceHash: f.snapshot.sourceHash, revision: 0 });
  const counterpartyRevision = (current: ReviewView) =>
    (current.state.counterparty as { revision: number }).revision;
  const catalogChoice = (productId: string) => ({
    kind: 'catalog',
    productId,
    selection: 'manual',
  });
  const companyChoice = (companyId: string) => ({
    kind: 'company',
    companyId,
    contactId: null,
    selection: 'manual',
  });

  async function command(
    f: Fixture,
    index = 0,
    extra: Record<string, unknown> = {},
  ) {
    const current = await read(f);
    return Object.fromEntries(
      Object.entries({
        ...cas(current),
        command: 'item',
        itemId: f.items[index]!.id,
        expectedItemRevision: current.state.items[index]!.revision,
        action: 'accept',
        productChoice: { kind: 'unresolved' },
        ...extra,
      }).filter(([, value]) => value !== undefined),
    );
  }
  const counterpartyCommand = (
    fields: ReturnType<typeof cas>,
    expectedCounterpartyRevision: number,
    choice: object,
    reason?: string,
  ) => ({
    ...fields,
    command: 'counterparty',
    expectedCounterpartyRevision,
    expectedSenderHash: senderMetadataHash(SENDER),
    choice,
    ...(reason ? { reason } : {}),
  });
  const proposalPayload = (kind: Kind) =>
    kind === 'product'
      ? {
          kind,
          value: {
            name: 'Proposed correction',
            sku: null,
            mpn: null,
            brand: null,
            description: null,
            unit: null,
          },
        }
      : {
          kind,
          value: {
            displayName: 'Proposed correction',
            senderEmail: null,
            senderDomain: null,
          },
        };
  async function proposalCommand(
    f: Fixture,
    kind: Kind,
    extra: Record<string, unknown>,
  ) {
    const current = await read(f);
    return {
      ...cas(current),
      command: 'proposal',
      expectedTargetRevision:
        kind === 'product'
          ? current.state.items[0]!.revision
          : counterpartyRevision(current),
      ...(kind === 'company'
        ? { expectedSenderHash: senderMetadataHash(SENDER) }
        : {}),
      ...extra,
    };
  }
  const createProposal = (
    f: Fixture,
    kind: Kind,
    extra: Record<string, unknown> = {},
  ) =>
    proposalCommand(f, kind, {
      action: 'create',
      itemId: kind === 'product' ? f.items[0]!.id : null,
      payload: proposalPayload(kind),
      ...extra,
    });

  const createProduct = (defaultName: string) =>
    run(() =>
      prisma.catalogProduct.create({
        data: { tenantId, defaultName, baseUomCode: 'pcs' },
      }),
    );
  const createCompany = (displayName: string, managerUserId?: string) =>
    run(() =>
      prisma.crmCompany.create({
        data: {
          tenantId,
          legalName: displayName,
          displayName,
          ...(managerUserId ? { managerUserId } : {}),
        },
      }),
    );
  const canonicalCounts = () =>
    run(async () => [
      await prisma.catalogProduct.count({ where: { tenantId } }),
      await prisma.crmCompany.count({ where: { tenantId } }),
    ]);

  async function counts(f: Fixture) {
    return run(async () => {
      const reviewRows = await prisma.emailExtractionReview.findMany({
        where: { tenantId, jobId: f.jobId },
      });
      const ofJob = { tenantId, review: { jobId: f.jobId } };
      return {
        review: reviewRows,
        revisions: await prisma.emailExtractionReviewRevision.count({
          where: ofJob,
        }),
        proposals: await prisma.emailExtractionEntityProposal.count({
          where: ofJob,
        }),
        audits: await prisma.authAuditEvent.count({
          where: {
            tenantId,
            entityId: { in: reviewRows.map((row) => row.id) },
          },
        }),
      };
    });
  }
  const storedCounterparty = async (f: Fixture) =>
    ((await counts(f)).review[0]!.currentStateJson as Prisma.JsonObject)
      .counterparty;

  async function waitBlocked(fragment: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const rows = await prisma.$queryRaw<
        Array<{ waiting: boolean }>
      >`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
        WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock'
          AND position(${fragment} in query)>0) AS waiting`;
      if (rows[0]?.waiting) return;
      await new Promise((done) => setTimeout(done, 10));
    }
    throw new Error(`Expected actual PostgreSQL lock wait on ${fragment}`);
  }
  /** Holds the next review save open inside its transaction, at the audit write. */
  function pauseAudit() {
    const reached = deferred();
    const release = deferred();
    const durable = audit.recordEventDurably.bind(audit);
    jest
      .spyOn(audit, 'recordEventDurably')
      .mockImplementationOnce(async (...args) => {
        reached.resolve();
        await release.promise;
        return durable(...args);
      });
    return { reached, release };
  }
  /** Starts a rival while a save is held open, proves the rival really waits on a row lock, then releases both. */
  async function rivalWaitsForSaveCommit<T>(
    f: Fixture,
    cmd: unknown,
    rival: () => Promise<T>,
    lockedTable: string,
  ) {
    const pause = pauseAudit();
    const saving = tracked(save(f, cmd));
    let rivalRun: Tracked<T> | undefined;
    try {
      await reachedBeforeCompletion(pause.reached.promise, saving.promise);
      rivalRun = tracked(rival());
      await waitBlocked(lockedTable);
    } finally {
      pause.release.resolve();
      await Promise.all([saving.settled, rivalRun?.settled]);
    }
    await saving.promise;
    return rivalRun.promise;
  }
  const refresh = (f: Fixture) =>
    run(() =>
      extractor.extractMessage(
        f.threadId,
        f.messageId,
        { ...actor, permissions: [...actor.permissions, 'ai.use'] },
        {
          mode: 'refresh_sources',
          expectedGeneration: 1,
          expectedSourceHash: f.snapshot.sourceHash,
        },
      ),
    );
  /** Holds a refresh at its provider call while `during` runs, then lets `outcome` decide how the call ends. */
  async function refreshHeldAtProvider(
    f: Fixture,
    outcome: () => ReturnType<typeof provider>,
    during: () => Promise<void>,
  ) {
    const reached = deferred();
    const release = deferred();
    provider.mockImplementationOnce(async () => {
      reached.resolve();
      await release.promise;
      return outcome();
    });
    const refreshing = tracked(refresh(f));
    try {
      await reachedBeforeCompletion(reached.promise, refreshing.promise);
      await during();
    } finally {
      release.resolve();
      await refreshing.settled;
    }
    return refreshing.promise;
  }

  async function saveMixedDecisions(f: Fixture) {
    const product = await createProduct('Manual product');
    await save(
      f,
      await command(f, 0, { productChoice: catalogChoice(product.id) }),
    );
    const facts = {
      quantity: '99999999999999.1234',
      unitPrice: '999999999999.123456',
      description: null,
    };
    await save(f, await command(f, 1, { facts }));
    await save(
      f,
      await command(f, 2, {
        action: 'reject',
        reason: 'False mention',
        productChoice: undefined,
      }),
    );
  }

  it('derives quality from saved decisions, keeps the original unchanged and audits each save', async () => {
    const f = await fixture();
    const initial = await counts(f);
    await saveMixedDecisions(f);
    expect((await read(f)).quality).toMatchObject({
      extracted: 4,
      confirmed: 1,
      corrected: 1,
      rejected: 1,
      unreviewed: 1,
      reviewed: 3,
      coverage: 0.75,
      correctionRate: 1 / 3,
    });
    const after = await counts(f);
    expect(after.review[0]!.originalSnapshotJson).toEqual(
      initial.review[0]!.originalSnapshotJson,
    );
    expect(after.audits).toBe(3);
  });

  it('reopening a corrected item returns it to unreviewed', async () => {
    const f = await fixture();
    await saveMixedDecisions(f);
    await save(
      f,
      await command(f, 1, {
        action: 'reopen',
        reason: 'Recheck',
        productChoice: undefined,
      }),
    );
    expect((await read(f)).quality).toMatchObject({
      corrected: 0,
      unreviewed: 2,
    });
  });

  it('an action fence inside a caller transaction verifies retained originals and changes nothing', async () => {
    const f = await fixture();
    const before = await counts(f);
    const saved = before.review[0]!;
    await run(() =>
      prisma.$transaction(async (tx) => {
        const fence = await review.fenceActionSource(
          tx,
          f.threadId,
          f.messageId,
          actor,
          saved.id,
          false,
        );
        expect(fence.tx).toBe(tx);
        await review.assertActionSourceCurrent(fence, {
          expectedGeneration: 1,
          expectedSourceHash: f.snapshot.sourceHash,
          expectedOriginalHash: saved.originalSnapshotHash,
          expectedReviewRevision: 0,
        });
      }),
    );
    expect(await counts(f)).toEqual(before);
  });

  it('reports null coverage and correction rate when nothing was extracted', async () => {
    const empty = await fixture({ count: 0 });
    expect((await read(empty)).quality).toMatchObject({
      extracted: 0,
      coverage: null,
      correctionRate: null,
    });
  });

  it.each([
    ['an unknown item', { itemId: randomUUID() }],
    ['a stale review revision', { expectedRevision: 99 }],
    ['a stale item revision', { expectedItemRevision: 99 }],
    ['a stale generation', { expectedGeneration: 9 }],
    ['a stale source hash', { expectedSourceHash: 'a'.repeat(64) }],
  ])('rejects a command with %s and writes nothing', async (_name, extra) => {
    const f = await fixture();
    await rejected(save(f, await command(f, 0, extra)));
    expect(await counts(f)).toMatchObject({
      revisions: 0,
      proposals: 0,
      audits: 0,
    });
  });

  it('a lost acknowledgement is recoverable, exact replay adds nothing and reusing the id conflicts', async () => {
    const f = await fixture();
    const cmd = await command(f);
    await save(f, cmd); // The acknowledgement is discarded.
    expect(
      (await read(f, { operationId: cmd.operationId })).operation,
    ).toMatchObject({ status: 'committed' });
    await save(f, cmd);
    expect(await counts(f)).toMatchObject({ revisions: 1, audits: 1 });
    await expect(
      save(f, { ...cmd, facts: { quantity: '9' } }),
    ).rejects.toMatchObject({
      response: { code: 'EMAIL_REVIEW_OPERATION_REUSED' },
    });
    expect(
      (await read(f, { operationId: randomUUID() })).operation,
    ).toMatchObject({ status: 'not_observed' });
  });

  it('concurrent saves from one revision have one winner and append exactly one revision and audit', async () => {
    const f = await fixture();
    const a = await command(f);
    const b = { ...a, operationId: randomUUID(), facts: { quantity: '3' } };
    const results = await Promise.allSettled([save(f, a), save(f, b)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(await counts(f)).toMatchObject({ revisions: 1, audits: 1 });
  });

  it('product and company proposals can be edited, withdrawn and re-proposed without creating canon', async () => {
    const f = await fixture();
    const canonBefore = await canonicalCounts();
    for (const kind of ['product', 'company'] as const) {
      await save(f, await createProposal(f, kind));
      const proposal = (await read(f)).proposals.find((p) => p.kind === kind)!;
      await save(
        f,
        await proposalCommand(f, kind, {
          action: 'edit',
          proposalId: proposal.id,
          expectedProposalRevision: 1,
          payload: proposalPayload(kind),
        }),
      );
      await save(
        f,
        await proposalCommand(f, kind, {
          action: 'withdraw',
          proposalId: proposal.id,
          expectedProposalRevision: 2,
          reason: 'Replaced',
        }),
      );
      await save(f, await createProposal(f, kind));
      expect(
        (await read(f)).proposals.find((p) => p.kind === kind)!.id,
      ).not.toBe(proposal.id);
    }
    expect(await canonicalCounts()).toEqual(canonBefore);
  });

  it.each(['proposal', 'revision', 'audit'] as const)(
    'rolls back every write and reports unknown acknowledgement when %s persistence fails',
    async (fault) => {
      const f = await fixture();
      const before = await counts(f);
      const cmd = {
        ...freshCas(f),
        command: 'proposal',
        action: 'create',
        itemId: f.items[0]!.id,
        expectedTargetRevision: 0,
        payload: proposalPayload('product'),
      };
      if (fault === 'audit')
        jest
          .spyOn(audit, 'recordEventDurably')
          .mockRejectedValueOnce(new Error('Synthetic durable audit failure'));
      else {
        const model =
          fault === 'proposal'
            ? 'emailExtractionEntityProposal'
            : 'emailExtractionReviewRevision';
        const transaction = prisma.$transaction.bind(prisma);
        const failInsert = () => {
          return Promise.reject(new Error(`Synthetic ${fault} insert failure`));
        };
        jest
          .spyOn(prisma, '$transaction')
          .mockImplementationOnce((async (work: TxWork, options: never) =>
            transaction(
              (tx) => work(hookTx(tx, model, 'create', failInsert)),
              options,
            )) as never);
      }
      await expect(save(f, cmd)).rejects.toMatchObject({
        response: {
          code: 'EMAIL_REVIEW_PERSISTENCE_UNAVAILABLE',
          acknowledgement: 'unknown',
          operationId: cmd.operationId,
        },
      });
      expect(await counts(f)).toEqual(before);
      expect(
        (await read(f, { operationId: cmd.operationId })).operation,
      ).toMatchObject({ status: 'not_observed' });
    },
  );

  it.each([true, false])(
    'GET leaves a legacy job untouched and the first valid command preserves its evidence (body-only=%s)',
    async (bodyOnly) => {
      const f = await fixture({ legacy: bodyOnly, missingBaseline: true });
      expect((await read(f)).eligibility).toMatchObject({
        canReview: true,
        provenance: 'legacy',
      });
      expect((await counts(f)).review).toHaveLength(0);
      await rejected(save(f, await command(f, 0, { itemId: randomUUID() })));
      expect((await counts(f)).review).toHaveLength(0);
      await save(f, await command(f, 0, { facts: { quantity: null } }));
      const result = await read(f);
      if (bodyOnly) expect(result.original.items[0]!.sourceEvidence).toBeNull();
      else
        expect(result.original.items[0]!.sourceEvidence).toMatchObject({
          quote: 'SKU',
        });
      expect(result.original.sourceCoverage.status).toBe(
        bodyOnly ? 'unknown' : 'complete',
      );
      expect(result.sourceSchemaVersion).toBe(bodyOnly ? null : 2);
      expect((await counts(f)).review).toHaveLength(1);
    },
  );

  it('refuses a legacy job whose body changed and creates no baseline', async () => {
    const f = await fixture({ legacy: true });
    const cmd = await command(f);
    await run(() =>
      prisma.salesIntakeMessage.update({
        where: { id: f.messageId },
        data: { bodyText: 'Changed' },
      }),
    );
    await rejected(save(f, cmd));
    expect((await counts(f)).review).toHaveLength(0);
  });

  it('a generation moved after the command was prepared invalidates that command', async () => {
    const known = await fixture();
    const cmd = await command(known);
    await run(() =>
      prisma.emailExtractionJob.updateMany({
        where: { tenantId, id: known.jobId },
        data: { generation: 2 },
      }),
    );
    await expect(save(known, cmd)).rejects.toMatchObject(SOURCE_CHANGED);
  });

  it('byte-verifies every retained stored manifest, including evidence the extraction did not consume', async () => {
    const f = await fixture({ attachments: true });
    expect(f.snapshot.manifests).toHaveLength(2);
    expect(
      f.snapshot.manifests.every((manifest) => manifest.status === 'stored'),
    ).toBe(true);
    expect((await read(f)).original.sourceCoverage.sources).toEqual([]);
    for (const manifest of f.snapshot.manifests) {
      const attachment = manifest.attachment!;
      const verified = await run(() =>
        attachments.readVerifiedInboundIntakeSource(attachment.id, actor, {
          fileName: attachment.fileName,
          mimeType: attachment.mimeType,
          fileSize: attachment.fileSize,
          contentHash: attachment.contentHash!,
        }),
      );
      expect(verified.provenance.manifestId).toBe(manifest.id);
      expect(digest(verified.binary.buffer)).toBe(manifest.contentHash);
    }
  });

  it('changed bytes of an unread attachment reject the next save with no writes and no provider call', async () => {
    const f = await fixture({ attachments: true });
    const paidBefore = provider.mock.calls.length;
    await save(f, await command(f));
    const before = await counts(f);
    expect(before).toMatchObject({ revisions: 1, audits: 1 });
    const cmd = await command(f);
    fs.writeFileSync(
      f.manifests[1]!.file,
      Buffer.from('changed unread source bytes'),
    );
    await expect(save(f, cmd)).rejects.toMatchObject(SOURCE_CHANGED);
    expect(await counts(f)).toEqual(before);
    expect(provider.mock.calls.length).toBe(paidBefore);
  });

  it('a revoked mailbox grant denies a prepared save without writes', async () => {
    const f = await fixture();
    const cmd = await command(f);
    await run(() =>
      prisma.emailConnectorGrant.updateMany({
        where: { tenantId, id: f.grantId },
        data: { isActive: false },
      }),
    );
    await rejected(save(f, cmd));
    expect((await counts(f)).revisions).toBe(0);
  });

  it('a role that lost inbox.write denies a prepared save', async () => {
    const f = await fixture();
    const cmd = await command(f);
    await setRolePermissions(['inbox.read', 'products.read', 'companies.read']);
    await rejected(save(f, cmd));
  });

  it('an outgoing message cannot be reviewed and the attempt writes nothing', async () => {
    const f = await fixture();
    const cmd = await command(f);
    const outgoing = await run(() =>
      prisma.salesIntakeMessage.create({
        data: {
          threadId: f.threadId,
          connectorId: f.connectorId,
          channel: 'email',
          direction: 'outgoing',
          bodyText: 'Separate outgoing synthetic message',
          receivedAt: new Date(),
        },
      }),
    );
    const before = await counts(f);
    await rejected(
      run(() => review.updateReview(f.threadId, outgoing.id, actor, cmd)),
    );
    expect(await counts(f)).toEqual(before);
  });

  it('an actor of another tenant cannot read the review', async () => {
    const f = await fixture();
    await rejected(
      run(() =>
        review.getReview(f.threadId, f.messageId, {
          ...actor,
          tenantId: otherTenant,
        }),
      ),
    );
  });

  async function saveHiddenCounterparty(f: Fixture) {
    const company = await createCompany('HIDDEN-COMPANY', randomUUID());
    const cmd = counterpartyCommand(
      freshCas(f),
      0,
      companyChoice(company.id),
      'HIDDEN-NOTE',
    );
    await save(f, cmd);
    const stored = await storedCounterparty(f);
    await setActorRoles([role, 'sales_manager']);
    return { company, cmd, stored };
  }

  it('keeps a hidden company id, label and reason out of state, history and the operation receipt', async () => {
    const f = await fixture();
    const { company, cmd } = await saveHiddenCounterparty(f);
    const projected = JSON.stringify(
      await read(f, { operationId: cmd.operationId }),
    );
    expect(projected).not.toContain(company.id);
    expect(projected).not.toContain('HIDDEN-COMPANY');
    expect(projected).not.toContain('HIDDEN-NOTE');
  });

  it('a product save by an actor who cannot see the company preserves the stored counterparty', async () => {
    const f = await fixture();
    const { stored } = await saveHiddenCounterparty(f);
    await save(f, await command(f));
    expect(await storedCounterparty(f)).toEqual(stored);
  });

  it('reaches all history through stable bounded cursors without double counting replays in quality', async () => {
    const f = await fixture({ count: 1 });
    for (let index = 0; index < 23; index++) await save(f, await command(f));
    const first = await read(f, { limit: '20' });
    expect(first.history).toHaveLength(20);
    const second = await read(f, {
      limit: '20',
      beforeRevision: String(first.nextHistoryCursor),
    });
    expect(second.history).toHaveLength(3);
    const revisions = [...first.history, ...second.history].map((row) =>
      'revision' in row ? row.revision : null,
    );
    expect(new Set(revisions).size).toBe(23);
    expect(first.quality).toMatchObject({
      extracted: 1,
      confirmed: 1,
      reviewed: 1,
    });
  });

  it('a refresh during a save waits for its commit, and replaying that save later neither mutates nor pays', async () => {
    const f = await fixture({ count: 1 });
    const cmd = await command(f);
    await rivalWaitsForSaveCommit(
      f,
      cmd,
      () => refresh(f),
      'email_extraction_jobs',
    );
    const paid = provider.mock.calls.length;
    expect((await read(f)).generation).toBe(2);
    expect((await read(f)).quality).toMatchObject({
      unreviewed: 1,
      reviewed: 0,
    });
    const old = await save(f, cmd);
    expect(old.operation).toMatchObject({
      status: 'committed',
      generation: 1,
      historical: true,
    });
    expect(old.historical).toBe(true);
    expect(provider.mock.calls.length).toBe(paid);
    expect((await read(f, { generation: '1' })).quality).toMatchObject({
      confirmed: 1,
      reviewed: 1,
    });
    const first = await read(f, { limit: '1' });
    const second = await read(f, {
      limit: '1',
      beforeGeneration: String(first.nextGenerationCursor),
    });
    expect(first.generations[0]!.generation).toBe(2);
    expect(second.generations[0]!.generation).toBe(1);
  });

  it('a refresh already reserved rejects a stale save before mutation and starts a clean generation', async () => {
    const f = await fixture({ count: 1 });
    const cmd = await command(f);
    const output = await provider();
    await refreshHeldAtProvider(
      f,
      () => Promise.resolve(output),
      async () => {
        await expect(save(f, cmd)).rejects.toMatchObject(SOURCE_CHANGED);
      },
    );
    expect((await counts(f)).revisions).toBe(0);
    expect((await read(f)).quality).toMatchObject({ unreviewed: 1 });
  });

  it('product deactivation waits on the selected product lock through the save commit', async () => {
    const f = await fixture();
    const product = await createProduct('PINNED-PRODUCT');
    const cmd = await command(f, 0, {
      productChoice: catalogChoice(product.id),
    });
    await rivalWaitsForSaveCommit(
      f,
      cmd,
      () =>
        run(() =>
          prisma.catalogProduct.updateMany({
            where: { tenantId, id: product.id },
            data: { isActive: false },
          }),
        ),
      'catalog_products',
    );
    const current = await read(f);
    expect(current.state.items[0]!.productChoice).toMatchObject({
      kind: 'unavailable',
    });
    expect(JSON.stringify(current.history)).not.toContain('PINNED-PRODUCT');
  });

  it('mailbox revocation waits through the save commit and current reads deny immediately afterwards', async () => {
    const f = await fixture();
    const cmd = await command(f);
    await rivalWaitsForSaveCommit(
      f,
      cmd,
      () =>
        run(() =>
          prisma.emailConnectorGrant.updateMany({
            where: { tenantId, id: f.grantId },
            data: { isActive: false },
          }),
        ),
      'email_connector_grants',
    );
    await rejected(read(f));
    expect((await counts(f)).revisions).toBe(1);
  });

  it('a save that waits on an in-flight role revocation sees it and cannot commit stale permissions', async () => {
    const f = await fixture();
    const cmd = await command(f);
    const reached = deferred();
    const release = deferred();
    const revoking = tracked(
      run(() =>
        prisma.$transaction(async (tx) => {
          await tx.authRole.updateMany({
            where: { tenantId, code: role },
            data: { permissionsJson: ['inbox.read', 'products.read'] },
          });
          reached.resolve();
          await release.promise;
        }),
      ),
    );
    let saving: Tracked<Awaited<ReturnType<typeof save>>> | undefined;
    try {
      await reachedBeforeCompletion(reached.promise, revoking.promise);
      saving = tracked(save(f, cmd));
      await waitBlocked('FROM auth_roles');
    } finally {
      release.resolve();
      await Promise.all([revoking.settled, saving?.settled]);
    }
    await revoking.promise;
    await expect(saving.promise).rejects.toMatchObject({ status: 403 });
    expect((await counts(f)).revisions).toBe(0);
  });

  it('a late on-disk byte change after the first fences rolls every review write back', async () => {
    const f = await fixture({ attachments: true });
    const cmd = await command(f);
    const before = await counts(f);
    const pause = pauseAudit();
    const saving = tracked(save(f, cmd));
    try {
      await reachedBeforeCompletion(pause.reached.promise, saving.promise);
      fs.writeFileSync(f.manifests[0]!.file, 'late changed bytes');
    } finally {
      pause.release.resolve();
      await saving.settled;
    }
    await expect(saving.promise).rejects.toMatchObject(SOURCE_CHANGED);
    expect(await counts(f)).toEqual(before);
  });

  it('changed sender metadata rejects a counterparty decision prepared for the old sender', async () => {
    const f = await fixture();
    const cmd = counterpartyCommand(freshCas(f), 0, { kind: 'unresolved' });
    await run(() =>
      prisma.salesIntakeMessage.update({
        where: { id: f.messageId },
        data: { senderText: 'changed@example.com' },
      }),
    );
    await expect(save(f, cmd)).rejects.toMatchObject(SOURCE_CHANGED);
    expect((await counts(f)).revisions).toBe(0);
  });

  it.each(['product', 'company'] as const)(
    'overriding a unique %s suggestion with a proposal requires a reason, which is durably projected',
    async (kind) => {
      const canonical = await (kind === 'product'
        ? createProduct('Original product')
        : createCompany('Original sender'));
      const f = await fixture({
        count: 1,
        ...(kind === 'product'
          ? { uniqueProductId: canonical.id }
          : { uniqueCompanyId: canonical.id }),
      });
      const before = await counts(f);
      const create = await createProposal(f, kind);
      await expect(save(f, create)).rejects.toMatchObject({
        response: { code: 'EMAIL_REVIEW_REASON_REQUIRED' },
      });
      expect(await counts(f)).toEqual(before);
      const reason = `PRIVATE-${kind}-proposal-rationale`;
      const valid = { ...create, reason };
      await save(f, valid);
      const current = await read(f, { operationId: valid.operationId });
      expect(
        kind === 'product'
          ? current.state.items[0]
          : current.state.counterparty,
      ).toMatchObject({ reason });
      expect(current.history).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            after: expect.objectContaining({ reason }) as unknown,
          }),
        ]),
      );
      expect(current.operation).toMatchObject({
        status: 'committed',
        receipt: { after: { reason } },
      });
      expect((await save(f, valid)).operation).toMatchObject({
        receipt: { after: { reason } },
      });
      expect(await counts(f)).toMatchObject({
        revisions: 1,
        proposals: 1,
        audits: 1,
      });
      if (kind === 'company') {
        const hidden = await read(
          f,
          { operationId: valid.operationId },
          withoutCompanies,
        );
        expect(JSON.stringify(hidden)).not.toContain(reason);
        expect(hidden.quality).not.toHaveProperty('counterpartyInterventions');
      }
    },
  );

  it.each([
    ['product', 'edit'],
    ['product', 'withdraw'],
    ['company', 'edit'],
    ['company', 'withdraw'],
  ] as const)(
    'keeps an independent %s choice when an obsolete proposal gets %s',
    async (kind, action) => {
      const f = await fixture({ count: 1 });
      await save(
        f,
        await createProposal(f, kind, { reason: 'Initial proposal' }),
      );
      const proposal = (await read(f)).proposals.find((p) => p.kind === kind)!;
      const canonical = await (kind === 'product'
        ? createProduct('Independent product')
        : createCompany('Independent sender'));
      const choice =
        kind === 'product'
          ? catalogChoice(canonical.id)
          : companyChoice(canonical.id);
      if (kind === 'product') {
        await save(
          f,
          await command(f, 0, {
            productChoice: choice,
            reason: 'Independent choice',
          }),
        );
      } else {
        const current = await read(f);
        await save(
          f,
          counterpartyCommand(
            cas(current),
            counterpartyRevision(current),
            choice,
            'Independent choice',
          ),
        );
      }
      const cmd = await proposalCommand(f, kind, {
        action,
        proposalId: proposal.id,
        expectedProposalRevision: proposal.revision,
        ...(action === 'edit'
          ? { payload: proposalPayload(kind) }
          : { reason: 'Obsolete proposal withdrawn' }),
      });
      await save(f, cmd);
      const result = await read(f);
      const target =
        kind === 'product' ? result.state.items[0]! : result.state.counterparty;
      expect(target).toMatchObject({
        [kind === 'product' ? 'productChoice' : 'choice']: choice,
        reason: 'Independent choice',
      });
      expect(await counts(f)).toMatchObject({
        revisions: 3,
        proposals: 1,
        audits: 3,
      });
    },
  );

  it('default GET finds the retained generation and committed operation during and after a failed refresh', async () => {
    const f = await fixture({ count: 1 });
    const cmd = await command(f);
    await save(f, cmd);
    const paidBefore = provider.mock.calls.length;
    const lookup = { limit: '1', operationId: cmd.operationId };
    await expect(
      refreshHeldAtProvider(
        f,
        () => {
          return Promise.reject(
            new Error('Synthetic permanent structured-provider failure'),
          );
        },
        async () => {
          const processing = await read(f, lookup);
          expect(processing.status).toBe('unavailable');
          expect(processing.currentGeneration).toBe(2);
          expect(processing.generations).toEqual([
            expect.objectContaining({
              generation: 1,
              revision: 1,
              historical: true,
            }),
          ]);
          expect(processing.nextGenerationCursor).toBeNull();
          expect(processing.operation).toMatchObject({
            status: 'committed',
            generation: 1,
            historical: true,
            receipt: { operationId: cmd.operationId },
          });
        },
      ),
    ).rejects.toMatchObject({
      response: { code: 'EMAIL_EXTRACTION_FAILED', reason: 'PROVIDER_ERROR' },
    });
    const failed = await read(f, lookup);
    expect(failed.status).toBe('unavailable');
    expect(failed.generations).toEqual([
      expect.objectContaining({ generation: 1 }),
    ]);
    expect(failed.operation).toMatchObject({
      status: 'committed',
      generation: 1,
      historical: true,
    });
    expect((await read(f, { generation: '1' })).quality).toMatchObject({
      reviewed: 1,
    });
    expect(provider.mock.calls.length).toBe(paidBefore + 1);
    expect(await counts(f)).toMatchObject({
      revisions: 1,
      proposals: 0,
      audits: 1,
    });
  });

  it.each([
    ['role', 'unresolved'],
    ['role', 'proposal'],
    ['manager', 'unresolved'],
    ['manager', 'proposal'],
  ] as const)(
    'after %s revocation a %s replacement of the hidden company is denied, while product edits still save',
    async (revocation, action) => {
      const f = await fixture({ count: 1 });
      const company = await createCompany(
        'REVOKED-CURRENT-COMPANY',
        revocation === 'manager' ? actor.id : randomUUID(),
      );
      if (revocation === 'manager')
        await setActorRoles([role, 'sales_manager']);
      await save(
        f,
        counterpartyCommand(
          freshCas(f),
          0,
          companyChoice(company.id),
          'REVOKED-CURRENT-NOTE',
        ),
      );
      const current = await read(f);
      const prepared =
        action === 'proposal'
          ? await createProposal(f, 'company')
          : counterpartyCommand(cas(current), counterpartyRevision(current), {
              kind: 'unresolved',
            });
      if (revocation === 'role') await setActorRoles([role, 'sales_manager']);
      else
        await run(() =>
          prisma.crmCompany.updateMany({
            where: { tenantId, id: company.id },
            data: { managerUserId: randomUUID() },
          }),
        );
      const before = await counts(f);
      const findCompany = () =>
        run(() =>
          prisma.crmCompany.findFirstOrThrow({
            where: { tenantId, id: company.id },
          }),
        );
      const countCompanies = () =>
        run(() => prisma.crmCompany.count({ where: { tenantId } }));
      const canon = await findCompany();
      const companyCount = await countCompanies();
      const paid = provider.mock.calls.length;
      expect((await read(f)).state.counterparty).toMatchObject({
        status: 'withheld',
      });
      const failure = await save(f, prepared).then(
        () => null,
        (error: unknown) => error,
      );
      if (!(failure instanceof HttpException))
        throw new Error('Expected an HTTP rejection');
      expect(failure.getStatus()).toBe(404);
      expect(JSON.stringify(failure.getResponse())).not.toContain(company.id);
      expect(JSON.stringify(failure.getResponse())).not.toContain(
        company.displayName,
      );
      expect(await counts(f)).toEqual(before);
      expect(await findCompany()).toEqual(canon);
      expect(await countCompanies()).toBe(companyCount);
      await save(
        f,
        await command(f, 0, { facts: { quantity: '3' } }),
        withoutCompanies,
      );
      expect(await storedCounterparty(f)).toEqual(
        (before.review[0]!.currentStateJson as Prisma.JsonObject).counterparty,
      );
      expect(await counts(f)).toMatchObject({
        revisions: 2,
        proposals: 0,
        audits: 2,
      });
      expect(provider.mock.calls.length).toBe(paid);
    },
  );
});

import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { InboxExtractionService } from './inbox-extraction.service';
import { InboxExtractionSourceService } from './extraction/inbox-extraction-source.service';
import { ProductMatcherService } from './extraction/product-matcher.service';
import { CompanyMatcherService } from './extraction/company-matcher.service';
import { createHash } from 'node:crypto';
import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
  AuthenticationError,
  BadRequestError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitError,
  UnprocessableEntityError,
} from 'openai';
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
jest.mock('../database/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('./inbox.service', () => ({ InboxService: class {} }));
jest.mock('node:perf_hooks', () => ({
  performance: { now: () => globalThis.performance.now() },
}));

const tenantId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const threadId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const messageId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const jobId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const productId = (index: number) =>
  `f0660001-0000-4000-8000-${String(index).padStart(12, '0')}`;
const actor = {
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  tenantId,
  permissions: ['inbox.read', 'inbox.write', 'ai.use', 'products.read'],
  roles: ['sales_manager'],
} as AuthUser;

// Jest's intentionally dynamic Prisma/provider test doubles are injected as `never` below.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await */
function createHarness(options?: {
  bodyText?: string;
  direction?: string;
  sourceType?: string;
  available?: boolean;
  response?: unknown;
  products?: unknown[];
}) {
  let savedJob: Record<string, unknown> | null = null;
  let savedItems: Array<Record<string, unknown>> = [];
  let savedReviews: Array<Record<string, unknown>> = [];
  let clock: Date | null = null;
  const now = () => clock ?? new Date();
  const matches = (
    row: Record<string, unknown>,
    where: Record<string, any>,
  ): boolean =>
    Object.entries(where).every(([key, value]) => {
      if (key === 'OR')
        return value.some((entry: Record<string, any>) => matches(row, entry));
      if (value && typeof value === 'object' && !('getTime' in value)) {
        if ('lte' in value)
          return (
            row[key] != null &&
            (row[key] as Date).getTime() <= value.lte.getTime()
          );
        if ('gt' in value)
          return (
            row[key] != null &&
            (row[key] as Date).getTime() > value.gt.getTime()
          );
      }
      return row[key] === value;
    });
  const message = {
    id: messageId,
    threadId,
    senderText: 'Buyer <buyer@example.com>',
    bodyText: options?.bodyText ?? 'Please quote 2 units of ABC-123. DEF-456',
    emailAttachmentDescriptorHash: 'sealed',
    emailAttachmentDescriptorCount: 0,
    emailAttachmentDeclaredTotalSize: 0n,
    emailAttachmentDescriptorSealedAt: new Date(),
    emailAttachmentDescriptorStatus: 'accepted',
    direction: options?.direction ?? 'incoming',
    receivedAt: new Date('2024-01-01T00:00:00.000Z'),
  };
  const findMessage = jest.fn().mockImplementation(async ({ where }) => {
    if (
      where.id !== message.id ||
      where.threadId !== message.threadId ||
      where.direction !== message.direction ||
      where.thread.tenantId !== tenantId ||
      where.thread.sourceType !== (options?.sourceType ?? 'email')
    ) {
      return null;
    }
    return message;
  });
  const findJob = jest.fn().mockImplementation(
    async ({
      where,
    }: {
      where: Record<string, unknown> & {
        tenantId_messageId?: Record<string, unknown>;
      };
    }) => {
      const scope = where.tenantId_messageId ?? where;
      return savedJob && matches(savedJob, scope)
        ? { ...savedJob, items: [...savedItems] }
        : null;
    },
  );
  const createJob = jest.fn().mockImplementation(async ({ data }) => {
    if (savedJob)
      throw Object.assign(new Error('Unique job'), { code: 'P2002' });
    const timestamp = now();
    savedJob = {
      id: jobId,
      leaseToken: null,
      leaseUntil: null,
      ...data,
      createdAt: timestamp,
      updatedAt: timestamp,
      completedAt: null,
    };
    return { ...savedJob, items: [] };
  });
  const updateJobMany = jest
    .fn<
      Promise<{ count: number }>,
      [{ where: Record<string, unknown>; data: Record<string, unknown> }]
    >()
    .mockImplementation(async ({ where, data }) => {
      if (!savedJob || !matches(savedJob, where)) {
        return { count: 0 };
      }
      Object.assign(savedJob, data, { updatedAt: now() });
      return { count: 1 };
    });
  const createItems = jest.fn().mockImplementation(async ({ data }) => {
    if (savedItems.length)
      throw Object.assign(new Error('Duplicate ordinal'), { code: 'P2002' });
    savedItems = data.map((item: Record<string, unknown>, ordinal: number) => ({
      id: `f0660000-0000-4000-8000-${String(ordinal + 1).padStart(12, '0')}`,
      ...item,
    }));
    return { count: savedItems.length };
  });
  const deleteItems = jest
    .fn()
    .mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => {
        const count = savedItems.filter((item) => matches(item, where)).length;
        savedItems = savedItems.filter((item) => !matches(item, where));
        return { count };
      },
    );
  const createReview = jest
    .fn()
    .mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: `review-${savedReviews.length + 1}`, ...data };
      savedReviews.push(row);
      return row;
    });
  const queryRaw = jest.fn().mockImplementation(async (sql, ...values) => {
    const query = sql.join('?');
    if (query.includes('set_config')) return [];
    if (query.includes('sales_intake_messages')) return [{ id: messageId }];
    if (query.includes('sales_intake_email_attachments')) return [];
    if (query.includes('FOR UPDATE'))
      return savedJob &&
        savedJob.id === values[0] &&
        savedJob.tenantId === values[1]
        ? [{ id: savedJob.id }]
        : [];
    if (query.includes('AS live'))
      return [{ live: now().getTime() < values[0].getTime() }];
    if (query.includes('AS now')) return [{ now: now() }];
    throw new Error(`Unhandled SQL ${query}`);
  });
  const transactionClient = {
    $queryRaw: queryRaw,
    catalogProduct: {
      findMany: jest.fn().mockResolvedValue(options?.products ?? []),
    },
    salesIntakeMessage: { findFirst: findMessage },
    salesIntakeEmailAttachment: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
    emailExtractedItem: { createMany: createItems, deleteMany: deleteItems },
    emailExtractionReview: { create: createReview },
    emailExtractionJob: {
      updateMany: updateJobMany,
      findFirst: findJob,
    },
  };
  let transactionTail = Promise.resolve();
  const prisma = {
    connectionEnabled: true,
    salesIntakeEmailAttachment: transactionClient.salesIntakeEmailAttachment,
    salesIntakeMessage: { findFirst: findMessage },
    emailExtractionJob: {
      findUnique: findJob,
      create: createJob,
      updateMany: updateJobMany,
    },
    catalogProduct: transactionClient.catalogProduct,
    $queryRaw: queryRaw,
    $transaction: jest.fn(
      async (work: (tx: typeof transactionClient) => unknown) => {
        const predecessor = transactionTail;
        let release!: () => void;
        transactionTail = new Promise<void>((resolve) => {
          release = resolve;
        });
        await predecessor;
        const priorJob = structuredClone(savedJob);
        const priorItems = structuredClone(savedItems);
        const priorReviews = structuredClone(savedReviews);
        try {
          return await work(transactionClient);
        } catch (error) {
          savedJob = priorJob;
          savedItems = priorItems;
          savedReviews = priorReviews;
          throw error;
        } finally {
          release();
        }
      },
    ),
  };
  const completion = {
    id: 'provider-response-1',
    choices: [
      {
        message: {
          content: JSON.stringify(
            options?.response ?? {
              items: [
                {
                  rawText: 'ABC-123',
                  evidence: {
                    sourceId: 'body',
                    windowId: 'body:w0',
                    quote: 'Please quote 2 units of ABC-123',
                    occurrence: 0,
                  },
                  sku: 'ABC-123',
                  mpn: null,
                  brand: null,
                  description: null,
                  quantity: 2,
                  unit: 'units',
                  unitPrice: null,
                  currencyCode: null,
                  confidence: 0.91,
                },
              ],
            },
          ),
        },
      },
    ],
    usage: { prompt_tokens: 140, completion_tokens: 75 },
  };
  const completionCreate = jest
    .fn<
      Promise<unknown>,
      [request?: unknown, options?: { timeout: number; signal?: AbortSignal }]
    >()
    .mockResolvedValue(completion);
  const aiFactory = {
    isAvailable: jest.fn().mockResolvedValue(options?.available ?? true),
    getClientBundle: jest.fn(() =>
      Promise.resolve({
        config: { model: 'gpt-4o-mini', providerCode: 'openai' },
        client: { chat: { completions: { create: completionCreate } } },
      }),
    ),
  };
  const inboxService = {
    requireThreadCapability: jest.fn().mockResolvedValue(undefined),
  };
  const access = {
    requireThreadCapability: jest.fn().mockResolvedValue(undefined),
  };
  const attachments = {
    fenceInboundIntakeSources: jest.fn().mockResolvedValue(undefined),
  };
  const sources = new InboxExtractionSourceService(
    prisma as never,
    attachments as never,
    {} as never,
    access as never,
  );
  const policy = {
    schemaVersion: 1,
    revision: 1,
    confidenceThreshold: 0.8,
    falseSkuPatterns: [],
    policyHash: 'a'.repeat(64),
    patternsHash: 'b'.repeat(64),
  };
  const settings = { getPolicy: jest.fn().mockResolvedValue(policy) };
  const context = { getTenantId: () => tenantId };
  const products = new ProductMatcherService(prisma as never, context as never);
  const companies = new CompanyMatcherService(
    prisma as never,
    context as never,
  );
  const rerank = {
    rerank: jest.fn().mockResolvedValue({
      status: 'skipped',
      groups: [],
      provider: null,
      model: null,
      responseId: null,
      dispatched: false,
      usage: { status: 'unknown', inputTokens: null, outputTokens: null },
      estimatedCostUsd: null,
    }),
  };
  const service = new (InboxExtractionService as unknown as new (
    ...args: unknown[]
  ) => InboxExtractionService)(
    inboxService as never,
    prisma as never,
    aiFactory as never,
    sources,
    access as never,
    attachments as never,
    settings,
    products,
    companies,
    rerank,
  );

  return {
    service,
    settings,
    policy,
    products,
    companies,
    rerank,
    message,
    sources,
    access,
    prisma,
    inboxService,
    aiFactory,
    completionCreate,
    findMessage,
    findJob,
    createJob,
    createItems,
    deleteItems,
    createReview,
    updateJobMany,
    queryRaw,
    setClock: (value: Date) => {
      clock = value;
    },
    setJob: (value: Record<string, unknown>) => {
      savedJob = value;
    },
    setItems: (value: Array<Record<string, unknown>>) => {
      savedItems = value;
    },
    getSavedJob: () => savedJob,
    getSavedItems: () => savedItems,
    getSavedReviews: () => savedReviews,
  };
}
/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await */

function nativeTextHarness(
  text: string,
  extension: 'csv' | 'txt',
  item: Record<string, unknown>,
  quote = text,
) {
  // Accepted TXT/CSV adapters return raw UTF8 with no segments. The method
  // below is server-derived prepared metadata, never a provider field.
  const h = createHarness({
    bodyText: text,
    response: {
      items: [
        {
          rawText: 'ABC-12',
          sku: 'ABC-12',
          ...item,
          evidence: {
            sourceId: 'body',
            windowId: 'body:w0',
            quote,
            occurrence: 0,
          },
        },
      ],
    },
  });
  const prepare = h.sources.prepare.bind(h.sources);
  jest.spyOn(h.sources, 'prepare').mockImplementation(async (...args) => {
    const prepared = await prepare(...args);
    prepared.sourceCoverage.sources[0]!.method = `native_${extension}`;
    return prepared;
  });
  return h;
}

describe('InboxExtractionService', () => {
  it('U4 shared preparation deadline admits no new matcher or paid rerank when their fixed budgets cannot fit', async () => {
    jest.useFakeTimers();
    try {
      const h = createHarness();
      const response = await h.completionCreate();
      h.completionCreate.mockClear();
      h.completionCreate.mockImplementationOnce(() => {
        jest.spyOn(globalThis.performance, 'now').mockReturnValue(178_001);
        return Promise.resolve(response);
      });
      const products = jest.spyOn(h.products, 'matchItems');
      const companies = jest.spyOn(h.companies, 'matchSender');
      const result = await h.service.extractMessage(
        threadId,
        messageId,
        actor,
        { rerank: true },
      );
      expect(products).not.toHaveBeenCalled();
      expect(companies).not.toHaveBeenCalled();
      expect(h.rerank.rerank).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        status: 'completed',
        items: [
          {
            sku: 'ABC-123',
            matching: { outcome: 'unknown', reason: 'matching_deadline' },
          },
        ],
        matching: {
          rerank: { status: 'skipped', reason: 'matching_deadline' },
        },
      });
    } finally {
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });
  it.each([undefined, false, true])(
    'U4 rerank consent %s pays only on a fresh explicit request',
    async (rerank) => {
      const h = createHarness();
      const first = await h.service.extractMessage(
        threadId,
        messageId,
        actor,
        rerank === undefined ? undefined : { rerank },
      );
      expect(h.rerank.rerank).toHaveBeenCalledTimes(rerank ? 1 : 0);
      expect(h.getSavedJob()!.sourceSnapshotJson).toMatchObject({
        matching: {
          matcherVersion: 'inbox-candidates-v1',
          policy: { policyHash: h.policy.policyHash },
        },
      });
      expect(h.getSavedItems()[0]!.matchCandidatesJson).toMatchObject({
        schemaVersion: 1,
        matching: { policyHash: h.policy.policyHash },
      });
      const replay = await h.service.extractMessage(
        threadId,
        messageId,
        actor,
        { rerank: true },
      );
      expect(replay).toEqual(first);
      expect(h.rerank.rerank).toHaveBeenCalledTimes(rerank ? 1 : 0);
      expect(h.completionCreate).toHaveBeenCalledTimes(1);
    },
  );
  it('U4 regex outage fallback never reranks and preserves separate extraction usage', async () => {
    const h = createHarness({ bodyText: 'SKU: ABC-123' });
    h.completionCreate.mockRejectedValueOnce(new APIConnectionError({}));
    const result = await h.service.extractMessage(threadId, messageId, actor, {
      rerank: true,
    });
    expect(result).toMatchObject({
      status: 'completed',
      matching: { rerank: { status: 'skipped', reason: 'regex_fallback' } },
    });
    expect(h.rerank.rerank).not.toHaveBeenCalled();
    expect(h.getSavedJob()).toMatchObject({
      providerCode: 'openai',
      model: 'gpt-4o-mini',
      inputTokenCount: null,
      outputTokenCount: null,
    });
  });
  it('U4 optional rerank failure preserves deterministic candidates and unknown billing separately', async () => {
    const h = createHarness({
      products: [
        {
          id: productId(1),
          internalCode: 'ABC-123',
          defaultName: 'ABC',
          manufacturerPartNumber: null,
          brandName: null,
          manufacturerName: null,
          identifiers: [],
        },
      ],
    });
    h.rerank.rerank.mockResolvedValueOnce({
      status: 'failed',
      failureCode: 'RERANK_TIMEOUT',
      failureDetail: 'Optional rerank deadline was exceeded',
      groups: [],
      provider: 'rank-provider',
      model: 'rank-model',
      responseId: null,
      dispatched: true,
      usage: { status: 'unknown', inputTokens: null, outputTokens: null },
      estimatedCostUsd: null,
    });
    const result = await h.service.extractMessage(threadId, messageId, actor, {
      rerank: true,
    });
    expect(result).toMatchObject({
      status: 'completed',
      items: [{ matchedProductId: productId(1), confidence: 0.91 }],
      matching: {
        rerank: {
          status: 'failed',
          dispatched: true,
          usage: { status: 'unknown' },
        },
      },
    });
    expect(h.getSavedJob()).toMatchObject({
      providerCode: 'openai',
      model: 'gpt-4o-mini',
      providerResponseId: 'provider-response-1',
      inputTokenCount: 140,
      outputTokenCount: 75,
    });
  });
  it('U4 malformed policy refuses candidate computation without erasing extracted evidence', async () => {
    const h = createHarness();
    h.settings.getPolicy.mockRejectedValue(
      new ServiceUnavailableException({
        code: 'EMAIL_EXTRACTION_POLICY_UNAVAILABLE',
      }),
    );
    const result = await h.service.extractMessage(threadId, messageId, actor, {
      rerank: true,
    });
    expect(result).toMatchObject({
      status: 'completed',
      matching: { policy: null, policyStatus: 'unavailable' },
      items: [
        {
          sku: 'ABC-123',
          matching: { outcome: 'unknown', reason: 'policy_unavailable' },
          matchCandidates: [],
        },
      ],
    });
    expect(h.prisma.catalogProduct.findMany).not.toHaveBeenCalled();
    expect(h.rerank.rerank).not.toHaveBeenCalled();
  });
  it('U4 unknown policy database failure propagates before a paid call', async () => {
    const h = createHarness();
    h.settings.getPolicy.mockRejectedValueOnce(new Error('policy DB failed'));
    await expect(
      h.service.extractMessage(threadId, messageId, actor, { rerank: true }),
    ).rejects.toThrow('policy DB failed');
    expect(h.completionCreate).not.toHaveBeenCalled();
    expect(h.rerank.rerank).not.toHaveBeenCalled();
  });
  it('U4 mid-run policy edit retains applied hash, marks stale and requires version-bound reprocessing', async () => {
    const h = createHarness();
    h.completionCreate.mockImplementationOnce(() => {
      h.settings.getPolicy.mockResolvedValue({
        ...h.policy,
        revision: 2,
        policyHash: 'c'.repeat(64),
      });
      return Promise.resolve({
        id: 'extract-only',
        choices: [{ message: { content: JSON.stringify({ items: [] }) } }],
      });
    });
    const first = await h.service.extractMessage(threadId, messageId, actor);
    expect(first).toMatchObject({
      canRefreshMatching: true,
      matching: {
        policy: { policyHash: h.policy.policyHash },
        staleness: { status: 'stale', reasons: ['policy_changed'] },
      },
    });
    expect(
      await h.service.extractMessage(threadId, messageId, actor, {
        rerank: true,
      }),
    ).toEqual(first);
    expect(h.completionCreate).toHaveBeenCalledTimes(1);
    const next = await h.service.extractMessage(threadId, messageId, actor, {
      mode: 'refresh_sources',
      expectedGeneration: first.generation,
      expectedSourceHash: first.currentSourceHash,
    });
    expect(next).toMatchObject({
      generation: 2,
      matching: {
        policy: { policyHash: 'c'.repeat(64) },
        staleness: { status: 'current' },
      },
    });
  });
  it('U4 sender-only drift refuses publication without changing parent source hash', async () => {
    const h = createHarness();
    h.rerank.rerank.mockImplementationOnce(() => {
      h.message.senderText = 'other@example.com';
      return Promise.resolve({
        status: 'skipped',
        groups: [],
        dispatched: false,
      });
    });
    await expect(
      h.service.extractMessage(threadId, messageId, actor, { rerank: true }),
    ).rejects.toMatchObject({ status: 409 });
    expect(h.getSavedJob()).toMatchObject({ status: 'processing' });
    expect(h.getSavedItems()).toEqual([]);
  });
  it('U4 matcher version staleness retains canonical IDs and never runs matching, rerank or binary preparation on replay', async () => {
    const h = createHarness();
    await h.service.extractMessage(threadId, messageId, actor);
    const saved = h.getSavedJob()!.sourceSnapshotJson as {
      matching: { matcherVersion: string };
    };
    saved.matching.matcherVersion = 'inbox-candidates-previous';
    const ids = h.getSavedItems().map((item) => item.id);
    const prepare = jest.spyOn(h.sources, 'prepare');
    const matcher = jest.spyOn(h.products, 'matchItems');
    const result = await h.service.getExtraction(threadId, messageId, actor);
    expect(result).toMatchObject({
      status: 'completed',
      canRefreshMatching: true,
      matching: {
        staleness: { status: 'stale', reasons: ['matcher_version_changed'] },
      },
    });
    expect(result.items.map((item) => item.id)).toEqual(ids);
    expect(
      await h.service.extractMessage(threadId, messageId, actor, {
        rerank: true,
      }),
    ).toEqual(result);
    expect(prepare).not.toHaveBeenCalled();
    expect(matcher).not.toHaveBeenCalled();
    expect(h.rerank.rerank).not.toHaveBeenCalled();
    expect(h.completionCreate).toHaveBeenCalledTimes(1);
  });
  it('U4 completed rerank request reuses canonical IDs and legacy replay has zero paid/binary calls', async () => {
    const h = createHarness();
    const first = await h.service.extractMessage(threadId, messageId, actor);
    const binary = jest.spyOn(h.sources, 'prepare');
    const replay = await h.service.extractMessage(threadId, messageId, actor, {
      rerank: true,
    } as never);
    expect(replay).toEqual(first);
    expect(h.completionCreate).toHaveBeenCalledTimes(1);
    expect(h.rerank.rerank).not.toHaveBeenCalled();
    expect(binary).not.toHaveBeenCalled();
  });
  it.each(['success', 'failure'])(
    'U4 competing attempt during rerank %s cannot replace successor receipts or items',
    async (outcome) => {
      const h = createHarness();
      let release!: () => void;
      const paused = new Promise<void>((resolve) => {
        release = resolve;
      });
      const reached = new Promise<void>((resolve) => {
        h.rerank.rerank.mockImplementationOnce(
          async ({
            beforeDispatch,
          }: {
            beforeDispatch: () => Promise<void>;
          }) => {
            await beforeDispatch();
            resolve();
            await paused;
            if (outcome === 'failure')
              throw new ConflictException({
                code: 'EMAIL_EXTRACTION_ATTEMPT_LOST',
              });
            return {
              status: 'succeeded',
              groups: [],
              provider: 'rerank-only',
              model: 'rank-model',
              responseId: 'old-rerank',
              dispatched: true,
              usage: {
                status: 'unknown',
                inputTokens: null,
                outputTokens: null,
              },
              estimatedCostUsd: null,
            };
          },
        );
      });
      const old = h.service
        .extractMessage(threadId, messageId, actor, { rerank: true } as never)
        .catch((e: unknown) => e);
      // A broken integration rejects instead of reaching rerank; never hang the RED run.
      const state = await Promise.race([
        reached.then(() => 'reached'),
        old.then(() => 'finished'),
      ]);
      expect(state).toBe('reached');
      h.setClock(h.getSavedJob()!.leaseUntil as Date);
      const winner = await h.service.extractMessage(threadId, messageId, actor);
      const saved = structuredClone({
        job: h.getSavedJob(),
        items: h.getSavedItems(),
      });
      release();
      expect(await old).toMatchObject({
        response: { code: 'EMAIL_EXTRACTION_ATTEMPT_LOST' },
      });
      expect({ job: h.getSavedJob(), items: h.getSavedItems() }).toEqual(saved);
      expect(await h.service.getExtraction(threadId, messageId, actor)).toEqual(
        winner,
      );
      expect(h.completionCreate).toHaveBeenCalledTimes(2);
    },
  );
  it.each([false, true])(
    'Word quote crossing scaffold=%s is validated atomically and the prompt exposes only eligible UTF16 ranges',
    async (crossing) => {
      const text = '😀 АБ-12 שלום\n[pic]';
      const end = text.indexOf('\n');
      const h = createHarness({
        bodyText: text,
        response: {
          items: [
            {
              rawText: 'АБ-12',
              sku: 'АБ-12',
              evidence: {
                sourceId: 'body',
                windowId: 'body:w0',
                quote: crossing ? text : text.slice(0, end),
                occurrence: 0,
              },
            },
          ],
        },
      });
      const prepare = h.sources.prepare.bind(h.sources);
      jest.spyOn(h.sources, 'prepare').mockImplementation(async (...args) => {
        const prepared = await prepare(...args);
        prepared.sourceCoverage.status = 'unknown';
        prepared.sourceCoverage.sources[0]!.method =
          'inbox-legacy-word-native-v1';
        prepared.windows[0]!.segments = [
          { start: 0, end, kind: 'literal' },
          { start: end, end: text.length, kind: 'scaffold' },
        ];
        return prepared;
      });
      if (crossing) {
        await expect(
          h.service.extractMessage(threadId, messageId, actor),
        ).rejects.toMatchObject({
          status: 502,
          response: { reason: 'INVALID_RESPONSE' },
        });
        expect(h.getSavedItems()).toEqual([]);
      } else {
        const result = await h.service.extractMessage(
          threadId,
          messageId,
          actor,
        );
        expect(result).toMatchObject({
          status: 'completed',
          sourceCoverage: { status: 'unknown' },
          items: [
            {
              sku: 'АБ-12',
              quantity: null,
              unit: null,
              unitPrice: null,
              currencyCode: null,
              sourceEvidence: {
                quote: text.slice(0, end),
                start: 0,
                end,
                segments: [{ kind: 'literal', start: 0, end }],
              },
            },
          ],
        });
        expect(
          await h.service.extractMessage(threadId, messageId, actor),
        ).toEqual(result);
      }
      const request = h.completionCreate.mock.calls[0]![0] as {
        messages: Array<{ content: string }>;
      };
      expect(JSON.parse(request.messages[1]!.content)).toMatchObject({
        untrustedSourceWindows: [{ literalQuoteRanges: [{ start: 0, end }] }],
      });
      expect(h.completionCreate).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    [new APIConnectionTimeoutError(), 'PROVIDER_TIMEOUT'],
    [new APIConnectionError({}), 'PROVIDER_CONNECTION_FAILED'],
    [
      new RateLimitError(
        429,
        { usage: { prompt_tokens: 17, completion_tokens: 3 } },
        'private',
        new Headers(),
      ),
      'PROVIDER_RATE_LIMITED',
    ],
    [new APIError(503, {}, 'private', new Headers()), 'PROVIDER_UNAVAILABLE'],
    [new APIError(500, {}, 'private', new Headers()), 'PROVIDER_UNAVAILABLE'],
  ])(
    'falls back once for a recognized structured failure %p',
    async (error, code) => {
      const h = createHarness({
        bodyText: 'SKU: AB-12',
        products: [
          {
            id: productId(2),
            internalCode: 'AB-12',
            defaultName: 'Product',
            manufacturerPartNumber: null,
            brandName: null,
            manufacturerName: null,
            identifiers: [],
          },
        ],
      });
      h.completionCreate.mockRejectedValueOnce(error);
      const first = await h.service.extractMessage(threadId, messageId, actor);
      expect(first.items[0]).toMatchObject({
        sku: 'AB-12',
        matchedProductId: productId(2),
        matchStatus: 'matched',
      });
      const receipt = h.getSavedJob()!.sourceSnapshotJson as Record<
        string,
        unknown
      >;
      expect(receipt).toMatchObject({
        sourceSchemaVersion: 2,
        extraction: {
          method: 'regex',
          version: 'labelled-identifiers-v1',
          providerFailure: { code },
        },
      });
      expect(JSON.stringify(receipt)).not.toContain('private');
      if (code === 'PROVIDER_RATE_LIMITED')
        expect(h.getSavedJob()).toMatchObject({
          inputTokenCount: 17,
          outputTokenCount: 3,
          sourceSnapshotJson: {
            extraction: {
              providerFailure: {
                usage: { status: 'known', inputTokens: 17, outputTokens: 3 },
              },
            },
          },
        });
      expect(await h.service.getExtraction(threadId, messageId, actor)).toEqual(
        first,
      );
      expect(
        await h.service.extractMessage(threadId, messageId, actor),
      ).toEqual(first);
      expect(h.completionCreate).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    new Error('connection timed out'),
    Object.assign(new Error('fake status'), { status: 503 }),
    new APIUserAbortError(),
    new AuthenticationError(401, {}, 'private', new Headers()),
    new PermissionDeniedError(403, {}, 'private', new Headers()),
    new NotFoundError(404, {}, 'private', new Headers()),
    new BadRequestError(
      400,
      { code: 'content_policy_violation' },
      'private',
      new Headers(),
    ),
    new UnprocessableEntityError(422, {}, 'private', new Headers()),
    new APIError(
      503,
      { code: 'content_policy_violation' },
      'private',
      new Headers(),
    ),
    new APIError(429, { code: 'invalid_api_key' }, 'private', new Headers()),
  ])(
    'never falls back for an unrecognized, abort, auth, permission, capability or content SDK failure: %p',
    async (error) => {
      const h = createHarness({ bodyText: 'SKU: AB-12' });
      h.completionCreate.mockRejectedValueOnce(error);
      await expect(
        h.service.extractMessage(threadId, messageId, actor),
      ).rejects.toMatchObject({ status: 502 });
      expect(h.getSavedJob()).toMatchObject({
        status: 'failed',
        errorCode: 'PROVIDER_ERROR',
      });
      expect(h.getSavedItems()).toEqual([]);
      expect(h.completionCreate).toHaveBeenCalledTimes(1);
    },
  );

  it('does not fall back after successful empty structured output', async () => {
    const h = createHarness({
      bodyText: 'SKU: AB-12',
      response: { items: [] },
    });
    expect(
      await h.service.extractMessage(threadId, messageId, actor),
    ).toMatchObject({ status: 'completed', items: [] });
    expect(h.getSavedJob()!.sourceSnapshotJson ?? {}).not.toHaveProperty(
      'extraction',
    );
  });

  it.each([
    'not-json',
    '{"unexpected":true}',
    '{"items":[{"rawText":"AB-12","sku":"AB-12","evidence":{"sourceId":"body","windowId":"body:w0","quote":"invented","occurrence":0}}]}',
  ])(
    'never falls back after invalid JSON/schema/evidence: %s',
    async (content) => {
      const h = createHarness({ bodyText: 'SKU: AB-12' });
      h.completionCreate.mockResolvedValueOnce({
        choices: [{ message: { content } }],
      });
      await expect(
        h.service.extractMessage(threadId, messageId, actor),
      ).rejects.toMatchObject({ status: 502 });
      expect(h.getSavedItems()).toEqual([]);
      expect(h.getSavedJob()!.sourceSnapshotJson ?? {}).not.toHaveProperty(
        'extraction',
      );
    },
  );

  it('completes zero fallback candidates with real text coverage rather than complete no_text', async () => {
    const h = createHarness({ bodyText: 'Order: 123. Quantity unknown.' });
    h.completionCreate.mockRejectedValueOnce(new APIConnectionError({}));
    expect(
      await h.service.extractMessage(threadId, messageId, actor),
    ).toMatchObject({
      status: 'completed',
      items: [],
      sourceCoverage: {
        status: 'complete',
        sources: [{ outcome: 'included' }],
      },
    });
    expect(h.getSavedJob()).toMatchObject({
      sourceSnapshotJson: { outcome: 'ready', extraction: { method: 'regex' } },
    });
  });

  it.each(['prepare', 'matching', 'publication'] as const)(
    'does not classify a transient-looking %s DB/source failure as an SDK fallback',
    async (stage) => {
      const h = createHarness({
        bodyText: 'SKU: AB-12',
        response: {
          items: [
            {
              rawText: 'AB-12',
              sku: 'AB-12',
              evidence: {
                sourceId: 'body',
                windowId: 'body:w0',
                quote: 'SKU: AB-12',
                occurrence: 0,
              },
            },
          ],
        },
      });
      const failure = new APIConnectionError({});
      if (stage === 'prepare')
        jest.spyOn(h.sources, 'prepare').mockRejectedValueOnce(failure);
      if (stage === 'matching')
        jest.spyOn(h.products, 'matchItems').mockRejectedValueOnce(failure);
      if (stage === 'publication') h.deleteItems.mockRejectedValueOnce(failure);
      await expect(
        h.service.extractMessage(threadId, messageId, actor),
      ).rejects.toBe(failure);
      expect(h.getSavedJob()).toMatchObject({ status: 'processing' });
      expect(h.getSavedItems()).toEqual([]);
    },
  );

  it('completes a transient structured SDK outage with an exact labelled identifier and a fallback receipt', async () => {
    const harness = createHarness({ bodyText: 'SKU: AB-12\nOrder: 777' });
    harness.completionCreate.mockRejectedValueOnce(new APIConnectionError({}));
    const result = await harness.service.extractMessage(
      threadId,
      messageId,
      actor,
    );
    expect(result.status).toBe('completed');
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      sku: 'AB-12',
      mpn: null,
      quantity: null,
      currencyCode: null,
      sourceEvidence: {
        sourceId: 'body',
        quote: 'SKU: AB-12',
        start: 0,
        end: 10,
      },
    });
    expect(harness.getSavedJob()).toMatchObject({
      status: 'completed',
      sourceSnapshotJson: {
        extraction: {
          method: 'regex',
          version: 'labelled-identifiers-v1',
          providerFailure: { code: 'PROVIDER_CONNECTION_FAILED' },
        },
      },
    });
    expect(harness.completionCreate).toHaveBeenCalledTimes(1);
  });
  it('resolves the fresh structured route after source preparation and dispatches with the remaining bounded attempt', async () => {
    const h = createHarness();
    const events: string[] = [];
    const prepare = h.sources.prepare.bind(h.sources);
    jest.spyOn(h.sources, 'prepare').mockImplementation(async (...args) => {
      events.push('prepare');
      expect(args[2]).toMatchObject({
        remainingBudgetMs: expect.any(Number) as unknown,
        signal: expect.any(AbortSignal) as unknown,
        beforeDispatch: expect.any(Function) as unknown,
      });
      return prepare(...args);
    });
    h.aiFactory.getClientBundle.mockImplementation(() => {
      events.push('bundle');
      return Promise.resolve({
        config: { providerCode: 'fresh-provider', model: 'fresh-model' },
        client: { chat: { completions: { create: h.completionCreate } } },
      });
    });
    await h.service.extractMessage(threadId, messageId, actor);
    expect(events).toEqual(['prepare', 'bundle']);
    expect(h.getSavedJob()).toMatchObject({
      providerCode: 'fresh-provider',
      model: 'fresh-model',
    });
    expect(h.completionCreate.mock.calls[0]![1]).toMatchObject({
      maxRetries: 0,
      timeout: expect.any(Number) as unknown,
      signal: expect.any(AbortSignal) as unknown,
    });
    expect(h.completionCreate.mock.calls[0]![1]!.timeout).toBeLessThanOrEqual(
      180_000,
    );
  });

  it.each([false, true])(
    'a route disabled during preparation returns the current generation and hides a prior completed receipt: %s',
    async (refreshCompleted) => {
      const h = createHarness();
      const bundle = await h.aiFactory.getClientBundle();
      const completed = refreshCompleted
        ? await h.service.extractMessage(threadId, messageId, actor)
        : undefined;
      if (completed) {
        expect(completed).toMatchObject({ status: 'completed', generation: 1 });
        expect(completed.items).toHaveLength(1);
        expect(completed.sourceCoverage.sources).toHaveLength(1);
      }
      h.completionCreate.mockClear();
      const prepare = h.sources.prepare.bind(h.sources);
      jest
        .spyOn(h.sources, 'prepare')
        .mockImplementationOnce(async (...args) => {
          const result = await prepare(...args);
          h.aiFactory.getClientBundle.mockRejectedValue(
            new ForbiddenException(),
          );
          return result;
        });
      const disabled = await h.service.extractMessage(
        threadId,
        messageId,
        actor,
        completed
          ? {
              mode: 'refresh_sources',
              expectedGeneration: completed.generation,
              expectedSourceHash: completed.currentSourceHash,
            }
          : undefined,
      );
      expect(disabled).toMatchObject({
        status: 'disabled',
        reason: 'AI_PROVIDER_NOT_CONFIGURED',
        items: [],
        generation: refreshCompleted ? 2 : 1,
        sourceSchemaVersion: 2,
        canRefreshSources: true,
        sourceCoverage: { status: 'unknown', sources: [] },
      });
      expect(disabled.generation).toBe(h.getSavedJob()!.generation);
      expect(h.completionCreate).not.toHaveBeenCalled();
      expect(h.getSavedJob()).toMatchObject({
        status: 'failed',
        errorCode: 'AI_PROVIDER_NOT_CONFIGURED',
      });
      h.aiFactory.getClientBundle.mockResolvedValue(bundle);
      expect(
        await h.service.extractMessage(threadId, messageId, actor, {
          mode: 'refresh_sources',
          expectedGeneration: disabled.generation,
          expectedSourceHash: disabled.currentSourceHash,
        }),
      ).toMatchObject({
        status: 'completed',
        generation: disabled.generation + 1,
      });
      expect(h.completionCreate).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    new ForbiddenException(),
    new Error('synthetic authority database failure'),
  ])(
    'propagates post-structured-bundle authority/DB rejection unchanged: %p',
    async (error) => {
      const h = createHarness();
      const bundle = h.aiFactory.getClientBundle.getMockImplementation()!;
      h.aiFactory.getClientBundle.mockImplementation(async () => {
        const result = await bundle();
        h.access.requireThreadCapability.mockRejectedValue(error);
        return result;
      });
      await expect(
        h.service.extractMessage(threadId, messageId, actor),
      ).rejects.toBe(error);
      expect(h.completionCreate).not.toHaveBeenCalled();
      expect(h.getSavedJob()).toMatchObject({ status: 'processing' });
      expect(h.getSavedJob()!.errorCode).toBeUndefined();
    },
  );

  it('delayed structured bundle loses its captured generation and cannot pay or modify the successor', async () => {
    const h = createHarness();
    const bundle = await h.aiFactory.getClientBundle();
    let resolveBundle!: (value: typeof bundle) => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    h.aiFactory.getClientBundle.mockImplementationOnce(() => {
      started();
      return new Promise((resolve) => {
        resolveBundle = resolve;
      });
    });
    const run = h.service
      .extractMessage(threadId, messageId, actor)
      .catch((e: unknown) => e);
    await entered;
    const successor = {
      ...h.getSavedJob()!,
      generation: 2,
      leaseToken: 'successor-token',
    };
    h.setJob(successor);
    resolveBundle(bundle);
    expect(await run).toMatchObject({
      response: { code: 'EMAIL_EXTRACTION_ATTEMPT_LOST' },
    });
    expect(h.completionCreate).not.toHaveBeenCalled();
    expect(h.getSavedJob()).toEqual(successor);
  });

  it('late fresh structured configuration after the total preparation deadline starts zero SDK calls', async () => {
    jest.useFakeTimers();
    try {
      const h = createHarness();
      const bundle = await h.aiFactory.getClientBundle();
      let resolveBundle!: (value: typeof bundle) => void;
      let started!: () => void;
      const entered = new Promise<void>((resolve) => {
        started = resolve;
      });
      h.aiFactory.getClientBundle.mockImplementationOnce(() => {
        started();
        return new Promise((resolve) => {
          resolveBundle = resolve;
        });
      });
      const run = h.service.extractMessage(threadId, messageId, actor);
      await entered;
      await jest.advanceTimersByTimeAsync(180_000);
      expect(await run).toMatchObject({
        status: 'completed',
        items: [],
        sourceCoverage: {
          status: 'partial',
          sources: [
            { outcome: 'resource_limit', reason: 'preparation_timeout' },
          ],
        },
      });
      resolveBundle(bundle);
      await Promise.resolve();
      expect(h.completionCreate).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('rechecks the synchronous monotonic deadline after delayed pre-chat authority returns', async () => {
    jest.useFakeTimers();
    try {
      const h = createHarness();
      const bundle = await h.aiFactory.getClientBundle();
      h.aiFactory.getClientBundle.mockImplementationOnce(() => {
        h.access.requireThreadCapability.mockImplementationOnce(() => {
          jest.spyOn(globalThis.performance, 'now').mockReturnValue(180_001);

          return Promise.resolve();
        });
        return Promise.resolve(bundle);
      });
      expect(
        await h.service.extractMessage(threadId, messageId, actor),
      ).toMatchObject({
        status: 'completed',
        items: [],
        sourceCoverage: { status: 'partial' },
      });
      expect(h.completionCreate).not.toHaveBeenCalled();
    } finally {
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });

  it.each(['email-native-v2-evidence-v1', 'email-native-v4-ocr-evidence-v1'])(
    'requires explicit generation/hash refresh for schema-2 %s and aligns new prompt with source policy',
    async (policy) => {
      const h = createHarness();
      await h.service.extractMessage(threadId, messageId, actor);
      h.setJob({
        ...h.getSavedJob(),
        sourceContentHash: 'a'.repeat(64),
        sourceSchemaVersion: 2,
        promptVersion: policy,
        sourceSnapshotJson: {
          sourceHash: 'a'.repeat(64),
          generation: 1,
          policyVersion: policy,
        },
      });
      const prior = structuredClone(h.getSavedJob());
      const prepare = jest.spyOn(h.sources, 'prepare');
      const current = await h.service.getExtraction(threadId, messageId, actor);
      expect(current).toMatchObject({
        status: 'source_changed',
        generation: 1,
        items: [],
      });
      await expect(
        h.service.extractMessage(threadId, messageId, actor),
      ).rejects.toMatchObject({
        response: { code: 'EMAIL_EXTRACTION_SOURCE_CHANGED' },
      });
      await expect(
        h.service.extractMessage(threadId, messageId, actor, {
          mode: 'refresh_sources',
          expectedGeneration: 1,
          expectedSourceHash: 'a'.repeat(64),
        }),
      ).rejects.toMatchObject({
        response: { code: 'EMAIL_EXTRACTION_SOURCE_VERSION_CONFLICT' },
      });
      expect(prepare).not.toHaveBeenCalled();
      expect(h.completionCreate).toHaveBeenCalledTimes(1);
      expect(h.getSavedJob()).toEqual(prior);
      const refreshed = await h.service.extractMessage(
        threadId,
        messageId,
        actor,
        {
          mode: 'refresh_sources',
          expectedGeneration: 1,
          expectedSourceHash: current.currentSourceHash,
        },
      );
      expect(refreshed).toMatchObject({
        status: 'completed',
        generation: 2,
        promptVersion: 'email-native-v5-ocr-word-evidence-v1',
      });
      expect(h.getSavedJob()).toMatchObject({
        sourceSchemaVersion: 2,
        sourceSnapshotJson: {
          policyVersion: 'email-native-v5-ocr-word-evidence-v1',
          generation: 2,
        },
      });
      expect(
        await h.service.extractMessage(threadId, messageId, actor),
      ).toEqual(refreshed);
      expect(h.completionCreate).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    'ABC-12 quantity 3.',
    'ABC-12 quantity 3. Next sentence',
    'ABC-12 quantity 3.5.',
  ])(
    'accepts terminal TXT punctuation from the full native context: %s',
    async (text) => {
      const quantity = text.includes('3.5') ? 3.5 : 3;
      const h = nativeTextHarness(
        text,
        'txt',
        { quantity },
        text.slice(0, text.indexOf('3') + String(quantity).length),
      );
      expect(
        await h.service.extractMessage(threadId, messageId, actor),
      ).toMatchObject({ items: [{ quantity }] });
    },
  );
  it.each([
    'sku,quantity,unitPrice\nABC-12,3,12.5',
    'sku,quantity,unitPrice\r\n"ABC-12","3","12.5"',
    'sku,quantity,unitPrice,description\nABC-12,3,12.5,"offer, with comma"',
    'sku,quantity,unitPrice,description\nABC-12,3,12.5,"offer ""quoted""\nacross lines"',
  ])(
    'accepts genuine native CSV field boundaries without invented cells: %s',
    async (text) => {
      const h = nativeTextHarness(
        text,
        'csv',
        { quantity: 3, unitPrice: 12.5 },
        text.slice(text.indexOf('\n') + 1),
      );
      expect(
        await h.service.extractMessage(threadId, messageId, actor),
      ).toMatchObject({
        sourceCoverage: { sources: [{ method: 'native_csv' }] },
        items: [
          { quantity: 3, unitPrice: 12.5, sourceEvidence: { segments: [] } },
        ],
      });
    },
  );
  it.each([
    ['sku,quantity\nABC-12,"1,000"', 1],
    ['sku,quantity\nABC-12,"1,000"', 1000],
    ['sku,quantity\nABC-12,"-3"', 3],
    ['sku,quantity\nABC-12,"1 000"', 1],
    ['sku,quantity\nABC-12,"1 000."', 1],
    ['sku,quantity\nABC-12,"12-ABC"', 12],
    ['sku,quantity\nABC-12,"1 + 2"', 1],
    ['sku,quantity\nABC-12,"3', 3],
    ['sku,quantity\nABC-12,3"bad', 3],
    ['sku,quantity\nABC-12,"3"bad', 3],
  ] as const)(
    'refuses ambiguous or malformed native CSV numeric evidence: %s / %s',
    async (text, quantity) => {
      const h = nativeTextHarness(text, 'csv', { quantity });
      await expect(
        h.service.extractMessage(threadId, messageId, actor),
      ).rejects.toMatchObject({
        status: 502,
        response: { reason: 'INVALID_RESPONSE' },
      });
      expect(h.getSavedItems()).toEqual([]);
    },
  );
  it('does not treat CSV-looking TXT commas as server-derived field boundaries', async () => {
    const h = nativeTextHarness(
      'sku,quantity,unitPrice\nABC-12,3,12.5',
      'txt',
      { quantity: 3, unitPrice: 12.5 },
    );
    await expect(
      h.service.extractMessage(threadId, messageId, actor),
    ).rejects.toMatchObject({
      status: 502,
      response: { reason: 'INVALID_RESPONSE' },
    });
  });
  it.each([
    ['ABC-12 quantity 1 000.', 1],
    ['ABC-12 quantity 1. + 2', 1],
    ['ABC-12 quantity 3.5', 3],
  ] as const)(
    'does not let terminal punctuation weaken numeric context guards: %s',
    async (text, quantity) => {
      const h = nativeTextHarness(text, 'txt', { quantity });
      await expect(
        h.service.extractMessage(threadId, messageId, actor),
      ).rejects.toMatchObject({
        status: 502,
        response: { reason: 'INVALID_RESPONSE' },
      });
    },
  );
  it('retains completed CSV fields before a truncated trailing field', async () => {
    const h = nativeTextHarness(
      `sku,quantity,description\nABC-12,3,${'A'.repeat(12000)}`,
      'csv',
      { quantity: 3 },
      'ABC-12,3',
    );
    expect(
      await h.service.extractMessage(threadId, messageId, actor),
    ).toMatchObject({
      sourceCoverage: { status: 'partial' },
      items: [{ quantity: 3 }],
    });
  });
  it('does not turn a truncated decimal dot into terminal TXT punctuation', async () => {
    const text = `ABC-12 ${' '.repeat(11991)}3.5`;
    const h = nativeTextHarness(text, 'txt', { quantity: 3 }, 'ABC-12');
    h.completionCreate.mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              items: [
                {
                  rawText: '3',
                  quantity: 3,
                  evidence: {
                    sourceId: 'body',
                    windowId: 'body:w0',
                    quote: '3',
                    occurrence: 0,
                  },
                },
              ],
            }),
          },
        },
      ],
    });
    await expect(
      h.service.extractMessage(threadId, messageId, actor),
    ).rejects.toMatchObject({
      status: 502,
      response: { reason: 'INVALID_RESPONSE' },
    });
  });
  it('rejects a lost ordinary retry whose refreshed winner has a newer source snapshot', async () => {
    const h = createHarness();
    await h.service.extractMessage(threadId, messageId, actor);
    Object.assign(h.getSavedJob()!, { status: 'failed' });
    let winner: unknown;
    h.aiFactory.isAvailable.mockImplementationOnce(async () => {
      h.findMessage.mockResolvedValue({
        id: messageId,
        threadId,
        bodyText: 'Please quote 2 units of ABC-123. DEF-456 NEW',
        emailAttachmentDescriptorHash: 'sealed',
        emailAttachmentDescriptorCount: 0,
        emailAttachmentDeclaredTotalSize: 0n,
        emailAttachmentDescriptorSealedAt: new Date(),
        emailAttachmentDescriptorStatus: 'accepted',
      });
      const current = await h.service.getExtraction(threadId, messageId, actor);
      await h.service.extractMessage(threadId, messageId, actor, {
        mode: 'refresh_sources',
        expectedGeneration: current.generation,
        expectedSourceHash: current.currentSourceHash,
      });
      winner = structuredClone(h.getSavedJob());
      return true;
    });
    await expect(
      h.service.extractMessage(threadId, messageId, actor),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'EMAIL_EXTRACTION_SOURCE_CHANGED' },
    });
    expect(h.getSavedJob()).toEqual(winner);
    expect(h.completionCreate).toHaveBeenCalledTimes(2);
  });
  it('rejects a numeric token clipped at the model window end', async () => {
    const h = createHarness({
      bodyText: `${' '.repeat(11998)}12-ABC`,
      response: {
        items: [
          {
            rawText: '12',
            quantity: 12,
            evidence: {
              sourceId: 'body',
              windowId: 'body:w0',
              quote: '12',
              occurrence: 0,
            },
          },
        ],
      },
    });
    await expect(
      h.service.extractMessage(threadId, messageId, actor),
    ).rejects.toMatchObject({
      status: 502,
      response: { reason: 'INVALID_RESPONSE' },
    });
  });
  it('keeps genuine adjacent XLSX numeric cells as independent literal facts', async () => {
    const text = 'ABC-12\t3\t1000';
    const h = createHarness({
      bodyText: text,
      response: {
        items: [
          {
            rawText: text,
            sku: 'ABC-12',
            quantity: 3,
            unitPrice: 1000,
            evidence: {
              sourceId: 'body',
              windowId: 'body:w0',
              quote: text,
              occurrence: 0,
            },
          },
        ],
      },
    });
    const prepare = h.sources.prepare.bind(h.sources);
    jest.spyOn(h.sources, 'prepare').mockImplementation(async (...args) => {
      const prepared = await prepare(...args);
      prepared.windows[0]!.segments = [
        { start: 0, end: 6, kind: 'literal', sheet: 'Items', cell: 'A1' },
        { start: 7, end: 8, kind: 'literal', sheet: 'Items', cell: 'B1' },
        { start: 9, end: 13, kind: 'literal', sheet: 'Items', cell: 'C1' },
      ];
      return prepared;
    });
    expect(
      await h.service.extractMessage(threadId, messageId, actor),
    ).toMatchObject({ items: [{ quantity: 3, unitPrice: 1000 }] });
  });
  it.each([
    ['12-ABC', '12', 12],
    ['ABC-12 quantity 1,000', 'ABC-12 quantity 1', 1],
    ['ABC-12 quantity -12', '12', 12],
    ['ABC-12 quantity 1 000', 'ABC-12 quantity 1 000', 1],
    ['ABC-12 quantity 1\u00a0000', '1', 1],
    ['ABC-12 quantity 1\u202f000', '1', 1],
    ['ABC-12 quantity 1 + 2', '1', 1],
    ['ABC-12 quantity - 12', '12', 12],
    ['quantity -12', '12', 12],
    ['quantity −12', '12', 12],
    ['quantity − 12', '12', 12],
    ['quantity 1–2', '1', 1],
    ['quantity 1—2', '1', 1],
  ] as const)(
    'rejects provider quote slicing/grouping of the native numeric context: %s / %s',
    async (text, quote, quantity) => {
      const h = createHarness({
        bodyText: text,
        response: {
          items: [
            {
              rawText: quote,
              quantity,
              evidence: {
                sourceId: 'body',
                windowId: 'body:w0',
                quote,
                occurrence: 0,
              },
            },
          ],
        },
      });
      await expect(
        h.service.extractMessage(threadId, messageId, actor),
      ).rejects.toMatchObject({
        status: 502,
        response: { reason: 'INVALID_RESPONSE' },
      });
      expect(h.getSavedItems()).toEqual([]);
    },
  );
  it('review U1 retains server original generations when refresh replaces current items', async () => {
    const h = createHarness();
    const first = await h.service.extractMessage(threadId, messageId, actor);
    expect(h.getSavedReviews()).toHaveLength(1);
    const original = structuredClone(h.getSavedReviews()[0]);
    expect(original).toMatchObject({
      tenantId,
      jobId,
      generation: 1,
      revision: 0,
      originalSnapshotJson: {
        items: [{ id: first.items[0]!.id, quantity: '2', unitPrice: null }],
      },
      currentStateJson: {
        items: [
          {
            itemId: first.items[0]!.id,
            revision: 0,
            disposition: 'unreviewed',
          },
        ],
      },
    });
    h.message.bodyText += ' changed';
    const current = await h.service.getExtraction(threadId, messageId, actor);
    const next = await h.service.extractMessage(threadId, messageId, actor, {
      mode: 'refresh_sources',
      expectedGeneration: current.generation,
      expectedSourceHash: current.currentSourceHash,
    });
    expect(next.generation).toBe(2);
    expect(h.getSavedReviews()).toHaveLength(2);
    expect(h.getSavedReviews()[0]).toEqual(original);
    expect(h.getSavedReviews()[1]).toMatchObject({
      generation: 2,
      revision: 0,
    });
  });

  it('review U1 baseline insertion failure rolls back terminal publication in the persistence domain', async () => {
    const h = createHarness();
    h.createReview.mockRejectedValueOnce(
      new Error('synthetic review storage failure'),
    );
    await expect(
      h.service.extractMessage(threadId, messageId, actor),
    ).rejects.toThrow('synthetic review storage failure');
    expect(h.getSavedJob()).toMatchObject({
      status: 'processing',
      completedAt: null,
    });
    expect(h.getSavedItems()).toEqual([]);
    expect(h.getSavedReviews()).toEqual([]);
    expect(
      h.updateJobMany.mock.calls.some(
        ([args]) => args.data.status === 'failed',
      ),
    ).toBe(false);
  });

  it('preserves legacy IDs on GET/empty POST until one explicit generation refresh', async () => {
    const h = createHarness();
    await h.service.extractMessage(threadId, messageId, actor);
    Object.assign(h.getSavedJob()!, {
      generation: 0,
      sourceSchemaVersion: null,
      sourceSnapshotJson: null,
      sourceContentHash: createHash('sha256')
        .update('Please quote 2 units of ABC-123. DEF-456')
        .digest('hex'),
    });
    const legacy = await h.service.getExtraction(threadId, messageId, actor);
    expect(legacy).toMatchObject({
      status: 'completed',
      generation: 0,
      sourceCoverage: { status: 'unknown' },
      canRefreshSources: true,
    });
    expect(await h.service.extractMessage(threadId, messageId, actor)).toEqual(
      legacy,
    );
    expect(
      await h.service.extractMessage(threadId, messageId, actor, {
        rerank: true,
      }),
    ).toEqual(legacy);
    expect(h.completionCreate).toHaveBeenCalledTimes(1);
    expect(h.rerank.rerank).not.toHaveBeenCalled();
    const request = {
      mode: 'refresh_sources' as const,
      expectedGeneration: legacy.generation,
      expectedSourceHash: legacy.currentSourceHash,
    };
    const refreshed = await h.service.extractMessage(
      threadId,
      messageId,
      actor,
      request,
    );
    expect(refreshed).toMatchObject({
      status: 'completed',
      generation: 1,
      sourceCoverage: { status: 'complete' },
      canRefreshSources: false,
    });
    await expect(
      h.service.extractMessage(threadId, messageId, actor, request),
    ).rejects.toMatchObject({
      response: { code: 'EMAIL_EXTRACTION_SOURCE_VERSION_CONFLICT' },
    });
    expect(h.completionCreate).toHaveBeenCalledTimes(2);
  });

  it('allows only one refresh generation and hides the retained receipt while processing/failed', async () => {
    const h = createHarness();
    await h.service.extractMessage(threadId, messageId, actor);
    const before = await h.service.getExtraction(threadId, messageId, actor);
    let reject!: (error: Error) => void;
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    h.completionCreate.mockImplementationOnce(() => {
      start();
      return new Promise((_resolve, no) => {
        reject = no;
      });
    });
    const request = {
      mode: 'refresh_sources' as const,
      expectedGeneration: before.generation,
      expectedSourceHash: before.currentSourceHash,
    };
    const run = h.service
      .extractMessage(threadId, messageId, actor, request)
      .catch((e: unknown) => e);
    await started;
    expect(
      await h.service.getExtraction(threadId, messageId, actor),
    ).toMatchObject({
      status: 'processing',
      generation: 2,
      items: [],
      sourceCoverage: { status: 'unknown' },
    });
    expect(h.getSavedItems()).toHaveLength(1);
    expect(h.getSavedJob()!.sourceSnapshotJson).toMatchObject({
      generation: 1,
    });
    await expect(
      h.service.extractMessage(threadId, messageId, actor, request),
    ).rejects.toMatchObject({ status: 409 });
    reject(new Error('synthetic failure'));
    expect(await run).toMatchObject({ status: 502 });
    expect(
      await h.service.getExtraction(threadId, messageId, actor),
    ).toMatchObject({
      status: 'failed',
      generation: 2,
      items: [],
      sourceCoverage: { status: 'unknown' },
    });
    expect(h.getSavedJob()!.sourceSnapshotJson).toMatchObject({
      generation: 1,
    });
  });

  it('does not pay after preparation expires its lease', async () => {
    const h = createHarness();
    const prepare = h.sources.prepare.bind(h.sources);
    jest.spyOn(h.sources, 'prepare').mockImplementation(async (...args) => {
      const result = await prepare(...args);
      h.setClock(h.getSavedJob()!.leaseUntil as Date);
      return result;
    });
    await expect(
      h.service.extractMessage(threadId, messageId, actor),
    ).rejects.toMatchObject({
      response: { code: 'EMAIL_EXTRACTION_ATTEMPT_LOST' },
    });
    expect(h.completionCreate).not.toHaveBeenCalled();
  });

  it.each([
    { sourceId: 'unknown' },
    { windowId: 'unknown' },
    { quote: 'UNSENT' },
    { occurrence: 1 },
    { quantity: 999 },
    { brand: 'INVENTED' },
    { currencyCode: 'USD' },
    { quantity: 123 },
  ])('rejects fabricated evidenced claim %j atomically', async (claim) => {
    const { sourceId, windowId, quote, occurrence, ...facts } = claim as Record<
      string,
      unknown
    >;
    const h = createHarness({
      response: {
        items: [
          {
            rawText: 'ABC-123',
            sku: 'ABC-123',
            ...facts,
            evidence: {
              sourceId: sourceId ?? 'body',
              windowId: windowId ?? 'body:w0',
              quote: quote ?? 'Please quote 2 units of ABC-123',
              occurrence: occurrence ?? 0,
            },
          },
        ],
      },
    });
    await expect(
      h.service.extractMessage(threadId, messageId, actor),
    ).rejects.toMatchObject({
      status: 502,
      response: { reason: 'INVALID_RESPONSE' },
    });
    expect(h.getSavedItems()).toEqual([]);
    expect(h.getSavedJob()).toMatchObject({ status: 'failed' });
  });

  it('keeps equal identifiers at distinct UTF16 quote ranges', async () => {
    const h = createHarness({
      bodyText: '😀 ABC-12 3; ABC-12 3',
      response: {
        items: [0, 1].map((occurrence) => ({
          rawText: 'ABC-12',
          sku: 'ABC-12',
          quantity: 3,
          evidence: {
            sourceId: 'body',
            windowId: 'body:w0',
            quote: 'ABC-12 3',
            occurrence,
          },
        })),
      },
    });
    const result = await h.service.extractMessage(threadId, messageId, actor);
    expect(result.items.map((i) => i.sourceEvidence)).toMatchObject([
      { start: 3, end: 11 },
      { start: 13, end: 21 },
    ]);
    expect(h.getSavedItems()).toHaveLength(2);
  });

  it.each(['scaffold', 'formula'] as const)(
    'does not accept a numeric fact from a %s segment',
    async (kind) => {
      const h = createHarness({
        bodyText: 'ABC-12 3',
        response: {
          items: [
            {
              rawText: 'ABC-12',
              sku: 'ABC-12',
              quantity: 3,
              evidence: {
                sourceId: 'body',
                windowId: 'body:w0',
                quote: 'ABC-12 3',
                occurrence: 0,
              },
            },
          ],
        },
      });
      const prepare = h.sources.prepare.bind(h.sources);
      jest.spyOn(h.sources, 'prepare').mockImplementation(async (...args) => {
        const prepared = await prepare(...args);
        prepared.windows[0]!.segments = [
          { start: 0, end: 6, kind: 'literal' },
          { start: 7, end: 8, kind },
        ];
        return prepared;
      });
      await expect(
        h.service.extractMessage(threadId, messageId, actor),
      ).rejects.toMatchObject({ status: 502 });
      expect(h.getSavedItems()).toEqual([]);
    },
  );

  it('accepts exact XLSX row context across native inter-cell whitespace', async () => {
    const h = createHarness({
      bodyText: 'ABC-12\t3',
      response: {
        items: [
          {
            rawText: 'ABC-12\t3',
            sku: 'ABC-12',
            quantity: 3,
            evidence: {
              sourceId: 'body',
              windowId: 'body:w0',
              quote: 'ABC-12\t3',
              occurrence: 0,
            },
          },
        ],
      },
    });
    const prepare = h.sources.prepare.bind(h.sources);
    jest.spyOn(h.sources, 'prepare').mockImplementation(async (...args) => {
      const prepared = await prepare(...args);
      prepared.windows[0]!.segments = [
        {
          start: 0,
          end: 6,
          kind: 'literal',
          sheet: 'Items',
          cell: 'A1',
          row: 1,
        },
        {
          start: 7,
          end: 8,
          kind: 'literal',
          sheet: 'Items',
          cell: 'B1',
          row: 1,
        },
      ];
      return prepared;
    });
    expect(
      await h.service.extractMessage(threadId, messageId, actor),
    ).toMatchObject({
      items: [{ rawText: 'ABC-12\t3', sku: 'ABC-12', quantity: 3 }],
    });
  });

  it.each(['1,000', '1.000,00', '1e3', '1+2', '1,5'])(
    'never infers numeric separators/calculation from %s',
    async (literal) => {
      const h = createHarness({
        bodyText: `ABC-12 ${literal}`,
        response: {
          items: [
            {
              rawText: 'ABC-12',
              sku: 'ABC-12',
              quantity: 1000,
              evidence: {
                sourceId: 'body',
                windowId: 'body:w0',
                quote: `ABC-12 ${literal}`,
                occurrence: 0,
              },
            },
          ],
        },
      });
      await expect(
        h.service.extractMessage(threadId, messageId, actor),
      ).rejects.toMatchObject({ status: 502 });
    },
  );

  it.each(['12-ABC', '12+ABC', '12/ABC', '1+2', '-12', '+12', '12_ABC'])(
    'rejects an identifier/sign/expression numeric prefix in %s',
    async (text) => {
      const h = createHarness({
        bodyText: text,
        response: {
          items: [
            {
              rawText: text,
              sku: text,
              quantity: text === '1+2' ? 1 : 12,
              evidence: {
                sourceId: 'body',
                windowId: 'body:w0',
                quote: text,
                occurrence: 0,
              },
            },
          ],
        },
      });
      await expect(
        h.service.extractMessage(threadId, messageId, actor),
      ).rejects.toMatchObject({ status: 502 });
    },
  );

  it('reports empty unknown capture as completed coverage instead of no_text', async () => {
    const h = createHarness({ bodyText: ' ' });
    const capture = h.sources.captureSnapshot.bind(h.sources);
    jest
      .spyOn(h.sources, 'captureSnapshot')
      .mockImplementation(async (...args) => ({
        ...(await capture(...args)),
        captureKnown: false,
      }));
    expect(
      await h.service.extractMessage(threadId, messageId, actor),
    ).toMatchObject({
      status: 'completed',
      sourceCoverage: { status: 'unknown' },
      items: [],
    });
    expect(h.completionCreate).not.toHaveBeenCalled();
  });

  it.each([
    ['12.5', 12.5],
    ['0.25', 0.25],
    ['0', 0],
  ] as const)(
    'retains an unambiguous decimal %s without conversion',
    async (literal, quantity) => {
      const h = createHarness({
        bodyText: `ABC-12 ${literal}`,
        response: {
          items: [
            {
              rawText: 'ABC-12',
              quantity,
              evidence: {
                sourceId: 'body',
                windowId: 'body:w0',
                quote: `ABC-12 ${literal}`,
                occurrence: 0,
              },
            },
          ],
        },
      });
      expect(
        await h.service.extractMessage(threadId, messageId, actor),
      ).toMatchObject({ items: [{ quantity }] });
    },
  );

  it.each([
    ['0.00001', 0.00001],
    ['9007199254740993', 9007199254740992],
  ] as const)(
    'rejects numeric evidence that would change during persistence: %s',
    async (literal, quantity) => {
      const h = createHarness({
        bodyText: `ABC-12 ${literal}`,
        response: {
          items: [
            {
              rawText: 'ABC-12',
              quantity,
              evidence: {
                sourceId: 'body',
                windowId: 'body:w0',
                quote: `ABC-12 ${literal}`,
                occurrence: 0,
              },
            },
          ],
        },
      });
      await expect(
        h.service.extractMessage(threadId, messageId, actor),
      ).rejects.toMatchObject({ status: 502 });
    },
  );
  it('rejects fabricated facts without verifiable source evidence', async () => {
    const harness = createHarness({
      response: {
        items: [{ rawText: 'ABC-123', sku: 'ABC-123', quantity: 999 }],
      },
    });
    await expect(
      harness.service.extractMessage(threadId, messageId, actor),
    ).rejects.toMatchObject({
      status: 502,
      response: { reason: 'INVALID_RESPONSE' },
    });
    expect(harness.getSavedItems()).toEqual([]);
  });
  it('reclaims a legacy null-token row exactly five minutes after its update', async () => {
    const harness = createHarness();
    await harness.service.extractMessage(threadId, messageId, actor);
    const now = new Date('2026-10-11T01:00:00.000Z');
    harness.setClock(now);
    Object.assign(harness.getSavedJob()!, {
      status: 'processing',
      leaseToken: null,
      leaseUntil: null,
      completedAt: null,
      updatedAt: new Date(now.getTime() - 5 * 60_000),
    });
    await expect(
      harness.service.extractMessage(threadId, messageId, actor),
    ).resolves.toMatchObject({ status: 'completed' });
    expect(harness.completionCreate).toHaveBeenCalledTimes(2);
    expect(harness.getSavedJob()!.leaseToken).toEqual(expect.any(String));
    expect(harness.getSavedItems()).toHaveLength(1);
  });

  it('rejects completion exactly at lease expiry without changing the processing snapshot', async () => {
    const harness = createHarness();
    let release!: (value: unknown) => void;
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    harness.completionCreate.mockImplementationOnce(() => {
      start();
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    const run = harness.service
      .extractMessage(threadId, messageId, actor)
      .catch((error: unknown) => error);
    await started;
    harness.setClock(harness.getSavedJob()!.leaseUntil as Date);
    const before = structuredClone(harness.getSavedJob());
    release({
      id: 'expired',
      choices: [{ message: { content: '{"items":[]}' } }],
    });
    const error = await run;
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'EMAIL_EXTRACTION_ATTEMPT_LOST',
    });
    expect(harness.getSavedJob()).toEqual(before);
    expect(harness.getSavedItems()).toEqual([]);
    expect(harness.deleteItems).not.toHaveBeenCalled();
  });

  it('allows reclaim at exact expiry, preserving the captured old token', async () => {
    const harness = createHarness();
    let release!: (value: unknown) => void;
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    harness.completionCreate.mockImplementationOnce(() => {
      start();
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    const old = harness.service
      .extractMessage(threadId, messageId, actor)
      .catch((error: unknown) => error);
    await started;
    const token = harness.getSavedJob()!.leaseToken;
    harness.setClock(harness.getSavedJob()!.leaseUntil as Date);
    await harness.service.extractMessage(threadId, messageId, actor);
    const winner = structuredClone(harness.getSavedJob());
    expect(winner!.leaseToken).not.toBe(token);
    release({
      id: 'expired',
      choices: [{ message: { content: '{"items":[]}' } }],
    });
    expect(await old).toBeInstanceOf(ConflictException);
    expect(harness.getSavedJob()).toEqual(winner);
  });

  it('rolls back item insertion failure without translating it to provider failure', async () => {
    const harness = createHarness();
    harness.createItems.mockImplementationOnce(() => {
      return Promise.reject(new Error('synthetic storage failure'));
    });
    await expect(
      harness.service.extractMessage(threadId, messageId, actor),
    ).rejects.toThrow('synthetic storage failure');
    expect(harness.getSavedJob()).toMatchObject({
      status: 'processing',
      completedAt: null,
    });
    expect(harness.getSavedItems()).toEqual([]);
    expect(
      harness.updateJobMany.mock.calls.some(
        ([args]) => args.data.status === 'failed',
      ),
    ).toBe(false);
  });

  it('propagates matching persistence failure without marking the job failed', async () => {
    const harness = createHarness();
    jest
      .spyOn(harness.products, 'matchItems')
      .mockRejectedValueOnce(new Error('synthetic catalog failure'));
    await expect(
      harness.service.extractMessage(threadId, messageId, actor),
    ).rejects.toThrow('synthetic catalog failure');
    expect(harness.getSavedJob()).toMatchObject({ status: 'processing' });
    expect(harness.updateJobMany).not.toHaveBeenCalled();
    expect(harness.getSavedItems()).toEqual([]);
  });

  it('returns a sanitized 502 for an owned invalid provider response and keeps its token', async () => {
    const harness = createHarness({
      response: { unexpected: 'private-response' },
    });
    await expect(
      harness.service.extractMessage(threadId, messageId, actor),
    ).rejects.toMatchObject({
      status: 502,
      response: { code: 'EMAIL_EXTRACTION_FAILED', reason: 'INVALID_RESPONSE' },
    });
    expect(harness.getSavedJob()).toMatchObject({
      status: 'failed',
      leaseUntil: null,
      errorCode: 'INVALID_RESPONSE',
    });
    expect(harness.getSavedJob()!.leaseToken).toEqual(expect.any(String));
    expect(harness.getSavedItems()).toEqual([]);
  });

  it('fences an expired provider failure while its successor is processing', async () => {
    const harness = createHarness();
    let rejectOld!: (error: Error) => void;
    let started!: () => void;
    const oldStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    harness.completionCreate.mockImplementationOnce(() => {
      started();
      return new Promise((_resolve, reject) => {
        rejectOld = reject;
      });
    });
    const old = harness.service.extractMessage(threadId, messageId, actor);
    const oldResult = old.catch((error: unknown) => error);
    await oldStarted;
    Object.assign(harness.getSavedJob()!, {
      updatedAt: new Date(Date.now() - 6 * 60_000),
      leaseUntil: new Date(Date.now() - 1),
    });
    let releaseNew!: (value: unknown) => void;
    let newStarted!: () => void;
    const successorStarted = new Promise<void>((resolve) => {
      newStarted = resolve;
    });
    harness.completionCreate.mockImplementationOnce(() => {
      newStarted();
      return new Promise((resolve) => {
        releaseNew = resolve;
      });
    });
    const successor = harness.service.extractMessage(
      threadId,
      messageId,
      actor,
    );
    await successorStarted;
    const successorSnapshot = structuredClone(harness.getSavedJob());
    rejectOld(new Error('private provider error'));
    const error = await oldResult;
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'EMAIL_EXTRACTION_ATTEMPT_LOST',
    });
    expect(harness.getSavedJob()).toEqual(successorSnapshot);
    releaseNew({
      id: 'successor',
      choices: [{ message: { content: '{"items":[]}' } }],
    });
    await successor;
  });

  it('returns disabled without creating a job or calling an AI provider', async () => {
    const harness = createHarness({ available: false });

    await expect(
      harness.service.extractMessage(threadId, messageId, actor),
    ).resolves.toMatchObject({
      status: 'disabled',
      reason: 'AI_PROVIDER_NOT_CONFIGURED',
      items: [],
    });
    expect(harness.aiFactory.getClientBundle).not.toHaveBeenCalled();
    expect(harness.completionCreate).not.toHaveBeenCalled();
    expect(harness.createJob).not.toHaveBeenCalled();
  });

  it('requires mailbox read access and loads only the exact incoming message in the actor tenant', async () => {
    const harness = createHarness();

    await harness.service.extractMessage(threadId, messageId, actor);

    expect(harness.inboxService.requireThreadCapability).toHaveBeenCalledWith(
      threadId,
      actor,
      'read',
    );
    expect(harness.findMessage).toHaveBeenCalledWith({
      where: {
        id: messageId,
        threadId,
        direction: 'incoming',
        thread: { tenantId, sourceType: 'email' },
      },
    });
    expect(harness.createJob).toHaveBeenCalledWith(
      expect.objectContaining({
        // Jest asymmetric matchers have untyped declarations in this version.
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        data: expect.objectContaining({ tenantId, threadId, messageId }),
      }),
    );
  });

  it('bounds model input, persists structured results, and matches only exact tenant catalog identifiers', async () => {
    const longBody = `Please quote 2 units of ABC-123 ${'A'.repeat(12_000)}UNSENT-TAIL`;
    const harness = createHarness({
      bodyText: longBody,
      products: [
        {
          id: productId(3),
          internalCode: 'ABC-123',
          defaultName: 'Cutter ABC',
          manufacturerPartNumber: null,
          brandName: 'ToolCo',
          manufacturerName: null,
          identifiers: [],
        },
      ],
    });

    const result = await harness.service.extractMessage(
      threadId,
      messageId,
      actor,
    );
    const completionRequest = harness.completionCreate.mock.calls[0]![0] as {
      messages: Array<{ content: string }>;
      max_tokens?: number;
      max_completion_tokens?: number;
    };

    expect(result).toMatchObject({
      status: 'completed',
      inputTruncated: true,
      items: [
        {
          sku: 'ABC-123',
          matchStatus: 'matched',
          matchedProductId: productId(3),
        },
      ],
    });
    expect(completionRequest.messages[1]!.content).toContain('A'.repeat(100));
    expect(completionRequest.messages[1]!.content).not.toContain('UNSENT-TAIL');
    expect(
      completionRequest.max_tokens ?? completionRequest.max_completion_tokens,
    ).toBe(1_800);
    expect(harness.prisma.catalogProduct.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        where: expect.objectContaining({
          tenantId,
          isActive: true,
          // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
          OR: expect.arrayContaining([
            { internalCode: { in: ['ABC-123'], mode: 'insensitive' } },
          ]),
        }),
        take: 100,
      }),
    );
    expect(harness.createItems).toHaveBeenCalledTimes(1);
    expect(harness.getSavedItems()[0]).toMatchObject({
      tenantId,
      jobId,
      matchedProductId: productId(3),
      matchStatus: 'matched',
    });
  });

  it('leaves multiple exact product matches ambiguous for human review', async () => {
    const harness = createHarness({
      products: [
        {
          id: productId(3),
          internalCode: 'ABC-123',
          defaultName: 'Cutter A',
          manufacturerPartNumber: null,
          brandName: null,
          manufacturerName: null,
          identifiers: [],
        },
        {
          id: productId(4),
          internalCode: null,
          defaultName: 'Cutter B',
          manufacturerPartNumber: 'ABC-123',
          brandName: null,
          manufacturerName: null,
          identifiers: [],
        },
      ],
    });

    await expect(
      harness.service.extractMessage(threadId, messageId, actor),
    ).resolves.toMatchObject({
      items: [
        {
          matchStatus: 'ambiguous',
          matchedProductId: null,
          matchCandidates: [{ id: productId(3) }, { id: productId(4) }],
        },
      ],
    });
  });

  it('does not auto-select a match when the tenant catalog scan is truncated', async () => {
    const harness = createHarness({
      response: {
        items: [
          {
            rawText: 'ABC-123',
            evidence: {
              sourceId: 'body',
              windowId: 'body:w0',
              quote: 'ABC-123',
              occurrence: 0,
            },
            sku: 'ABC-123',
            mpn: null,
            brand: null,
            description: null,
            quantity: null,
            unit: null,
            unitPrice: null,
            currencyCode: null,
            confidence: 0.9,
          },
          {
            rawText: 'DEF-456',
            evidence: {
              sourceId: 'body',
              windowId: 'body:w0',
              quote: 'DEF-456',
              occurrence: 0,
            },
            sku: 'DEF-456',
            mpn: null,
            brand: null,
            description: null,
            quantity: null,
            unit: null,
            unitPrice: null,
            currencyCode: null,
            confidence: 0.9,
          },
        ],
      },
      products: [
        {
          id: productId(5),
          internalCode: 'ABC-123',
          defaultName: 'Cutter ABC',
          manufacturerPartNumber: null,
          brandName: null,
          manufacturerName: null,
          identifiers: [],
        },
        ...Array.from({ length: 99 }, (_, index) => ({
          id: productId(100 + index),
          internalCode: 'DEF-456',
          defaultName: 'Cutter DEF',
          manufacturerPartNumber: null,
          brandName: null,
          manufacturerName: null,
          identifiers: [],
        })),
      ],
    });

    await expect(
      harness.service.extractMessage(threadId, messageId, actor),
    ).resolves.toMatchObject({
      items: [
        {
          sku: 'ABC-123',
          matchStatus: 'ambiguous',
          matchedProductId: null,
          matchCandidatesTruncated: true,
        },
        {
          sku: 'DEF-456',
          matchStatus: 'ambiguous',
          matchedProductId: null,
          matchCandidatesTruncated: true,
        },
      ],
    });
  });

  it('returns a completed prior extraction without paying for another provider call', async () => {
    const harness = createHarness();
    await harness.service.extractMessage(threadId, messageId, actor);
    const callsAfterFirstRun = harness.completionCreate.mock.calls.length;

    await harness.service.extractMessage(threadId, messageId, actor);

    expect(harness.completionCreate).toHaveBeenCalledTimes(callsAfterFirstRun);
    expect(harness.createJob).toHaveBeenCalledTimes(1);
  });

  it('rejects changed source content instead of silently reprocessing it', async () => {
    const harness = createHarness();
    await harness.service.extractMessage(threadId, messageId, actor);
    harness.findMessage.mockResolvedValue({
      id: messageId,
      threadId,
      bodyText: 'Body changed since the prior extraction.',
    });

    await expect(
      harness.service.extractMessage(threadId, messageId, actor),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(harness.completionCreate).toHaveBeenCalledTimes(1);
  });

  it('does not analyze outgoing or cross-tenant messages', async () => {
    const outgoing = createHarness({ direction: 'outgoing' });
    outgoing.findMessage.mockResolvedValue(null);
    await expect(
      outgoing.service.extractMessage(threadId, messageId, actor),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(outgoing.completionCreate).not.toHaveBeenCalled();

    const foreign = createHarness();
    foreign.findMessage.mockResolvedValue(null);
    await expect(
      foreign.service.getExtraction(threadId, messageId, actor),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(foreign.aiFactory.isAvailable).not.toHaveBeenCalled();
  });

  it('rejects non-email source threads before checking provider availability', async () => {
    const telegram = createHarness({ sourceType: 'telegram' });

    await expect(
      telegram.service.extractMessage(threadId, messageId, actor),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(telegram.aiFactory.isAvailable).not.toHaveBeenCalled();
    expect(telegram.completionCreate).not.toHaveBeenCalled();
  });
});

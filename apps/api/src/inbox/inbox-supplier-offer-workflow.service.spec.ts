/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
import { Prisma } from '@prisma/client';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../users/audit.service';
import { InboxController } from './inbox.controller';
import { InboxSupplierOfferWorkflowService } from './inbox-supplier-offer-workflow.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ACTOR_ID = '20202020-2020-4020-8020-202020202020';
const THREAD_ID = '33333333-3333-4333-8333-333333333333';
const COMPANY_ID = '44444444-4444-4444-8444-444444444444';
const INQUIRY_ID = '55555555-5555-4555-8555-555555555555';
const RESPONSE_ID = '66666666-6666-4666-8666-666666666666';
const REVISION_ID = '77777777-7777-4777-8777-777777777777';
const INQUIRY_LINE_1 = '88888888-8888-4888-8888-888888888888';
const INQUIRY_LINE_2 = '99999999-9999-4999-8999-999999999999';
const DEMAND_ITEM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PRODUCT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MESSAGE_LATEST = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function actor(): AuthUser {
  return {
    id: ACTOR_ID,
    tenantId: TENANT_ID,
    login: 'buyer',
    displayName: 'Buyer',
    roles: ['procurement'],
    permissions: ['inbox.write', 'purchase_order.write'],
  };
}

function otherActor(): AuthUser {
  return {
    ...actor(),
    id: OTHER_ACTOR_ID,
    login: 'second-buyer',
    displayName: 'Second Buyer',
  };
}

const inquiryLines = [
  {
    id: INQUIRY_LINE_1,
    lineNo: 1,
    requestedText: 'Drill 10 mm',
    quantity: new Prisma.Decimal(10),
    uom: 'pcs',
    requestedDueDate: null,
    supplierProductCode: 'SUP-10',
    demandItemId: DEMAND_ITEM_ID,
    productId: PRODUCT_ID,
  },
  {
    id: INQUIRY_LINE_2,
    lineNo: 2,
    requestedText: 'Drill 12 mm',
    quantity: new Prisma.Decimal(5),
    uom: 'pcs',
    requestedDueDate: null,
    supplierProductCode: 'SUP-12',
    demandItemId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    productId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  },
];

function parsed(lines: Array<Record<string, unknown>>) {
  return {
    parsed: {
      supplierCompanyName: 'Supplier',
      supplierReference: 'Q-42',
      lines,
      totalAmount: null,
      currencyCode: 'USD',
      leadTimeDays: 7,
      validUntil: null,
      paymentTerms: null,
      incoterm: null,
      notes: null,
    },
    rawOutput: '{}',
    provider: 'openai' as const,
    providerResponseId: 'provider-response-test',
    model: 'test-model',
    promptVersion: 'email-offer-v2',
    parserInputHash: 'a'.repeat(64),
    parserInputCanonical: '{}',
  };
}

function parsedLine(lineNo: number) {
  return {
    inquiryLineNo: lineNo,
    supplierCode: `SUP-${lineNo}`,
    productName: `Line ${lineNo}`,
    unitPrice: 10,
    currencyCode: 'USD',
    quantity: 2,
    uom: 'pcs',
    moq: null,
    qtyMultiple: null,
    leadTimeDays: 7,
    validUntil: null,
    supplierNote: null,
    notQuoted: false,
  };
}

function createParseHarness(parsedLines: Array<Record<string, unknown>>) {
  const threadFindFirst = jest.fn(async () => ({
    id: THREAD_ID,
    tenantId: TENANT_ID,
    sourceType: 'email',
    companyId: COMPANY_ID,
    company: { id: COMPANY_ID, displayName: 'Supplier' },
    subject: 'Quote',
    senderText: 'sales@supplier.test',
    messages: [
      {
        id: MESSAGE_LATEST,
        senderText: 'sales@supplier.test',
        bodyText: 'latest quote',
        receivedAt: new Date('2026-07-12T10:00:00Z'),
      },
      {
        id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        senderText: 'sales@supplier.test',
        bodyText: 'older quote',
        receivedAt: new Date('2026-07-11T10:00:00Z'),
      },
    ],
  }));
  const inquiry = {
    id: INQUIRY_ID,
    inquiryNo: 'INQ-42',
    lines: inquiryLines,
  };
  const responseBase = {
    id: RESPONSE_ID,
    tenantId: TENANT_ID,
    supplierInquiryId: INQUIRY_ID,
    sourceThreadId: THREAD_ID,
    sourceMessageId: MESSAGE_LATEST,
    sourceKind: 'email',
    subjectSnapshot: 'Quote',
    senderSnapshot: 'sales@supplier.test',
    bodyTextSnapshot: 'latest quote',
    receivedAtSnapshot: new Date('2026-07-12T10:00:00Z'),
    parseStatus: 'pending',
    evidenceManifestHash: 'manifest-hash',
    parseFailure: null,
    createdAt: new Date('2026-07-12T10:01:00Z'),
    sourceMessage: {
      emailAttachmentDescriptorSealedAt: new Date('2026-07-12T10:00:30Z'),
      emailAttachmentDescriptorStatus: 'accepted',
      emailAttachmentDescriptorCount: 0,
      emailAttachments: [],
    },
    supplierInquiry: inquiry,
    revisions: [],
  };
  let responseFindCalls = 0;
  const responseFindFirst = jest.fn(async () => {
    responseFindCalls += 1;
    if (responseFindCalls === 1) return null;
    return responseBase;
  });
  const responseCreate = jest.fn(async () => responseBase);
  const responseUpdate = jest.fn(async (args: any) => ({
    ...responseBase,
    parseStatus: args.data.parseStatus,
    parseFailure: args.data.parseFailure ?? null,
  }));
  const revisionCreate = jest.fn(async (args: any) => ({
    id: REVISION_ID,
    tenantId: TENANT_ID,
    responseId: RESPONSE_ID,
    version: 1,
    kind: 'extracted',
    status: 'draft',
    supersedesRevisionId: null,
    supplierReference: args.data.supplierReference,
    currencyCode: args.data.currencyCode,
    validUntil: null,
    leadTimeDays: args.data.leadTimeDays,
    paymentTerms: null,
    incoterm: null,
    notes: null,
    createdAt: new Date('2026-07-12T10:02:00Z'),
    lines: args.data.lines.create.map((line: any, index: number) => ({
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      ...line,
      createdAt: new Date('2026-07-12T10:02:00Z'),
    })),
  }));
  let operationRow: Record<string, any> | null = null;
  const operationCreate = jest.fn(async ({ data }: any) => {
    operationRow = { id: 'op-1', retryCount: 0, ...data };
    return operationRow;
  });
  const tx = {
    $executeRaw: jest.fn(async () => 1),
    salesIntakeThread: { findFirst: threadFindFirst },
    procSupplierInquiry: { findFirst: jest.fn(async () => inquiry) },
    procSupplierResponse: {
      findFirst: responseFindFirst,
      findMany: jest.fn(async () => []),
      create: responseCreate,
      update: responseUpdate,
    },
    procSupplierResponseOperation: {
      findUnique: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
      findFirst: jest.fn(async () => operationRow),
      create: operationCreate,
      update: jest.fn(async ({ data }: any) => {
        if (!operationRow) throw new Error('operation missing');
        Object.assign(operationRow, data);
        return operationRow;
      }),
      updateMany: jest.fn(async ({ data }: any) => {
        if (!operationRow) return { count: 0 };
        Object.assign(operationRow, data);
        return { count: 1 };
      }),
    },
    procSupplierParseEvidenceBinding: {
      createMany: jest.fn(async () => ({ count: 1 })),
    },
    procSupplierResponseRevision: { create: revisionCreate },
    task: {
      findFirst: jest.fn(async () => null),
      update: jest.fn(async () => ({})),
    },
    taskEvent: { create: jest.fn(async () => ({})) },
  };
  const prisma = {
    connectionEnabled: true,
    ...tx,
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const parser = { parseEvidence: jest.fn(async () => parsed(parsedLines)) };
  const responseEvidence = {
    prepareEmailParserEvidence: jest.fn(async (input: any) => ({
      status: 'ready',
      replayedExtractions: true,
      bundle: {
        responseId: input.responseId,
        evidenceManifestHash: 'manifest-hash',
        bundleHash: 'bundle-hash',
        subject: 'Quote',
        senderText: 'sales@supplier.test',
        body: {
          artifactId: '12121212-1212-4212-8212-121212121212',
          text: 'latest quote',
          byteHash: 'body-hash',
          textHash: 'body-hash',
        },
        attachments: [],
      },
    })),
  };
  const audit = { recordEventDurably: jest.fn(), rememberEvent: jest.fn() };
  const ensureCaptureTask = jest.fn(async () => ({
    id: '16161616-1616-4616-8616-161616161616',
    status: 'open',
  }));
  const resolveControlledSourceTask = jest.fn(async () => ({
    task: null,
    audits: [],
  }));
  const transitionControlledSourceTask = jest.fn(async () => ({
    task: null,
    audits: [],
  }));
  const service = new InboxSupplierOfferWorkflowService(
    prisma as never,
    { getTenantId: () => TENANT_ID } as never,
    parser as never,
    audit as never,
    { convertCross: jest.fn() } as never,
    {
      ensureCaptureTask,
      resolveControlledSourceTask,
      transitionControlledSourceTask,
    } as never,
    { reloadFromDb: jest.fn() } as never,
    responseEvidence as never,
    {} as never,
    {
      requireThreadCapability: jest.fn().mockResolvedValue(undefined),
    } as never,
  );
  return {
    service,
    prisma,
    parser,
    threadFindFirst,
    responseCreate,
    revisionCreate,
    ensureCaptureTask,
    resolveControlledSourceTask,
    transitionControlledSourceTask,
    responseBase,
    responseEvidence,
    getOperationRow: () => operationRow,
  };
}

describe('InboxSupplierOfferWorkflowService', () => {
  it('returns parse history as the array consumed by the controller/UI and exposes no legacy authority routes', async () => {
    const harness = createParseHarness([]);
    const controller = new InboxController(
      {} as never,
      {} as never,
      {} as never,
      harness.service,
      {} as never,
    );

    await expect(
      controller.getSupplierOfferParseHistory(THREAD_ID, actor()),
    ).resolves.toEqual([]);
    expect(
      Array.isArray(await harness.service.getParseHistory(THREAD_ID, actor())),
    ).toBe(true);
    expect(InboxController.prototype).not.toHaveProperty('parseSupplierOffer');
    expect(InboxController.prototype).not.toHaveProperty(
      'createOfferFromParsed',
    );
  });

  it.each([
    ['no extracted lines', []],
    ['an omitted inquiry line', [parsedLine(1)]],
  ])('creates correctable full coverage for %s', async (_label, lines) => {
    const harness = createParseHarness(lines);

    const result = await harness.service.createParse(
      THREAD_ID,
      { inquiryId: INQUIRY_ID },
      actor(),
      'parse-1',
    );

    expect(result.parseStatus).toBe('parsed');
    const createdLines = harness.revisionCreate.mock.calls[0]![0].data.lines
      .create as Array<Record<string, unknown>>;
    expect(
      createdLines.filter((line) => line.inquiryLineId === INQUIRY_LINE_1),
    ).toHaveLength(1);
    expect(
      createdLines.filter((line) => line.inquiryLineId === INQUIRY_LINE_2),
    ).toHaveLength(1);
    expect(
      createdLines.find((line) => line.inquiryLineId === INQUIRY_LINE_2),
    ).toMatchObject({
      disposition: 'unresolved',
      descriptionSnapshot: 'Drill 12 mm',
      uom: 'pcs',
    });
  });

  it('selects the true latest incoming email and asks Prisma for newest-first evidence', async () => {
    const harness = createParseHarness([parsedLine(1), parsedLine(2)]);

    await harness.service.createParse(
      THREAD_ID,
      { inquiryId: INQUIRY_ID },
      actor(),
      'parse-latest',
    );

    expect(harness.threadFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          messages: expect.objectContaining({
            orderBy: { receivedAt: 'desc' },
            take: 3,
          }),
        }),
      }),
    );
    expect(harness.responseCreate.mock.calls[0]![0].data).toMatchObject({
      sourceMessageId: MESSAGE_LATEST,
      bodyTextSnapshot: 'latest quote',
    });
  });

  it('rejects a manual response reservation before email parsing or task work', async () => {
    const harness = createParseHarness([parsedLine(1), parsedLine(2)]);
    jest.spyOn(harness.service as any, 'reserveParse').mockResolvedValue({
      operationId: 'manual-response-operation',
      responseId: RESPONSE_ID,
      replay: null,
    });
    harness.prisma.procSupplierResponse.findFirst
      .mockReset()
      .mockResolvedValue({
        id: RESPONSE_ID,
        tenantId: TENANT_ID,
        supplierInquiryId: INQUIRY_ID,
        sourceThreadId: null,
        sourceMessageId: null,
        sourceKind: 'manual',
        sourceChannel: 'phone',
        sourceAuthenticity: 'human_attested',
        subjectSnapshot: 'Phone quotation',
        senderSnapshot: 'Supplier contact',
        bodyTextSnapshot: 'Quoted by phone',
        receivedAtSnapshot: new Date('2026-07-12T10:00:00Z'),
        parseStatus: 'pending',
        parseFailure: null,
        createdAt: new Date('2026-07-12T10:01:00Z'),
        supplierInquiry: {
          id: INQUIRY_ID,
          inquiryNo: 'INQ-42',
          lines: inquiryLines,
        },
        revisions: [],
      });

    let thrown: unknown;
    try {
      await harness.service.createParse(
        THREAD_ID,
        { inquiryId: INQUIRY_ID },
        actor(),
        'manual-response-must-not-enter-email-parser',
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ConflictException);
    expect((thrown as ConflictException).getResponse()).toMatchObject({
      code: 'SUPPLIER_RESPONSE_EMAIL_SOURCE_REQUIRED',
    });
    expect(harness.parser.parseEvidence).not.toHaveBeenCalled();
    expect(harness.ensureCaptureTask).not.toHaveBeenCalled();
    expect(harness.resolveControlledSourceTask).not.toHaveBeenCalled();
  });

  it('lets another same-tenant purchaser deliberately retry and resolve the original recovery task', async () => {
    const harness = createParseHarness([parsedLine(1), parsedLine(2)]);
    const failedResponse = {
      id: RESPONSE_ID,
      tenantId: TENANT_ID,
      supplierInquiryId: INQUIRY_ID,
      sourceThreadId: THREAD_ID,
      sourceMessageId: MESSAGE_LATEST,
      sourceKind: 'email',
      parseStatus: 'failed',
      parseFailure: 'provider timeout',
      evidenceManifestHash: 'manifest-hash',
      createdAt: new Date(),
      revisions: [],
    };
    harness.prisma.procSupplierResponse.findFirst
      .mockReset()
      .mockResolvedValueOnce(failedResponse)
      .mockResolvedValueOnce({
        ...failedResponse,
        parseStatus: 'pending',
        supplierInquiry: {
          id: INQUIRY_ID,
          inquiryNo: 'INQ-42',
          lines: inquiryLines,
        },
        subjectSnapshot: 'Quote',
        senderSnapshot: 'supplier',
        bodyTextSnapshot: 'latest quote',
        sourceMessage: harness.responseBase.sourceMessage,
      })
      .mockResolvedValueOnce({ ...failedResponse, parseStatus: 'pending' });

    const result = await harness.service.createParse(
      THREAD_ID,
      { inquiryId: INQUIRY_ID },
      otherActor(),
      'new-key-after-failure',
    );

    expect(harness.parser.parseEvidence).toHaveBeenCalledTimes(1);
    expect(harness.prisma.procSupplierResponse.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ parseStatus: 'pending' }),
      }),
    );
    expect(result.parseStatus).toBe('parsed');
    expect(harness.transitionControlledSourceTask).toHaveBeenCalledWith(
      {
        sourceType: 'email',
        sourceId: MESSAGE_LATEST,
        status: 'in_progress',
        nextAction: expect.stringContaining('Review'),
        transition: 'supplier_offer_parsed',
      },
      otherActor(),
      expect.anything(),
    );
  });

  it('retries a P2034 reservation and invokes the provider once', async () => {
    const harness = createParseHarness([parsedLine(1), parsedLine(2)]);
    const transaction = harness.prisma.$transaction;
    let first = true;
    transaction.mockImplementation(
      async (callback: (client: any) => unknown) => {
        if (first) {
          first = false;
          throw new Prisma.PrismaClientKnownRequestError('serialization', {
            code: 'P2034',
            clientVersion: 'test',
          });
        }
        return callback(harness.prisma as never);
      },
    );

    await harness.service.createParse(
      THREAD_ID,
      { inquiryId: INQUIRY_ID },
      actor(),
      'parse-p2034',
    );

    expect(transaction).toHaveBeenCalledTimes(4);
    expect(harness.parser.parseEvidence).toHaveBeenCalledTimes(1);
  });

  it('converges a concurrent same-key caller on the completed response', async () => {
    const harness = createParseHarness([parsedLine(1), parsedLine(2)]);
    const replay = {
      id: RESPONSE_ID,
      inquiryId: INQUIRY_ID,
      sourceThreadId: THREAD_ID,
      sourceMessageId: MESSAGE_LATEST,
      parseStatus: 'parsed' as const,
      parseFailure: null,
      createdAt: new Date().toISOString(),
      latestRevision: null,
    };
    jest.spyOn(harness.service as any, 'reserveParse').mockResolvedValue({
      operationId: 'operation-1',
      responseId: RESPONSE_ID,
      replay: null,
      waitForCompletion: true,
    });
    (harness.prisma.procSupplierResponseOperation as any).findFirst = jest.fn(
      async () => ({
        status: 'completed',
        responseJson: replay,
        leaseUntil: null,
      }),
    );

    await expect(
      harness.service.createParse(
        THREAD_ID,
        { inquiryId: INQUIRY_ID },
        actor(),
        'same-key',
      ),
    ).resolves.toEqual(replay);
    expect(harness.parser.parseEvidence).not.toHaveBeenCalled();
  });

  it('makes a different-key concurrent parse a terminal follower without a second provider call', async () => {
    const harness = createParseHarness([parsedLine(1), parsedLine(2)]);
    const leaderId = '17171717-1717-4717-8717-171717171717';
    const followerResult = {
      id: RESPONSE_ID,
      inquiryId: INQUIRY_ID,
      sourceThreadId: THREAD_ID,
      sourceMessageId: MESSAGE_LATEST,
      parseStatus: 'parsed' as const,
      parseFailure: null,
      createdAt: new Date().toISOString(),
      latestRevision: null,
    };
    const pendingResponse = {
      id: RESPONSE_ID,
      tenantId: TENANT_ID,
      supplierInquiryId: INQUIRY_ID,
      sourceThreadId: THREAD_ID,
      sourceMessageId: MESSAGE_LATEST,
      sourceKind: 'email',
      parseStatus: 'pending',
      parseFailure: null,
      createdAt: new Date(),
      revisions: [],
    };
    harness.prisma.procSupplierResponse.findFirst
      .mockReset()
      .mockResolvedValueOnce(pendingResponse);
    harness.prisma.procSupplierResponseOperation.findMany.mockResolvedValueOnce(
      [
        {
          id: leaderId,
          leaseUntil: new Date(Date.now() + 10_000),
          responseJson: { responseId: RESPONSE_ID },
        },
      ],
    );
    harness.prisma.procSupplierResponseOperation.findFirst = jest
      .fn()
      .mockResolvedValueOnce({
        status: 'completed',
        responseJson: followerResult,
        leaseUntil: null,
      })
      .mockResolvedValueOnce({
        id: 'follower',
        status: 'running',
        responseJson: { responseId: RESPONSE_ID, leaderOperationId: leaderId },
      });

    await expect(
      harness.service.createParse(
        THREAD_ID,
        { inquiryId: INQUIRY_ID },
        actor(),
        'different-key',
      ),
    ).resolves.toEqual(followerResult);
    expect(harness.parser.parseEvidence).not.toHaveBeenCalled();
    expect(
      harness.prisma.procSupplierResponseOperation.create,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'running',
          responseJson: {
            responseId: RESPONSE_ID,
            leaderOperationId: leaderId,
          },
        }),
      }),
    );
    expect(
      harness.prisma.procSupplierResponseOperation.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: expect.any(String),
          leaseToken: expect.any(String),
          status: 'running',
          leaseUntil: { gt: expect.any(Date) },
        }),
        data: expect.objectContaining({
          status: 'completed',
          responseJson: followerResult,
        }),
      }),
    );
  });

  it('leader finalization terminal-completes followers without a live HTTP waiter', async () => {
    const harness = createParseHarness([parsedLine(1), parsedLine(2)]);
    const leaderId = 'op-1';
    const followerId = '19191919-1919-4919-8919-191919191919';
    harness.prisma.procSupplierResponseOperation.findMany.mockResolvedValueOnce(
      [
        {
          id: leaderId,
          leaseToken: expect.any(String),
          responseJson: { responseId: RESPONSE_ID },
        },
        {
          id: followerId,
          leaseToken: '19191919-1919-4919-8919-191919191919',
          responseJson: {
            responseId: RESPONSE_ID,
            leaderOperationId: leaderId,
          },
        },
      ],
    );

    const result = await harness.service.createParse(
      THREAD_ID,
      { inquiryId: INQUIRY_ID },
      actor(),
      'leader-with-abandoned-follower',
    );

    expect(result.parseStatus).toBe('parsed');
    expect(
      harness.prisma.procSupplierResponseOperation.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: leaderId,
          status: 'running',
        }),
        data: expect.objectContaining({
          status: 'completed',
          leaseUntil: null,
        }),
      }),
    );
  });

  it('renews the same parse lease through long evidence preparation and provider work', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-12T12:00:00.000Z'));
    try {
      const harness = createParseHarness([parsedLine(1), parsedLine(2)]);
      const leaseToken = 'heartbeat-lease-token';
      await harness.prisma.procSupplierResponseOperation.create({
        data: {
          id: 'op-heartbeat',
          tenantId: TENANT_ID,
          responseId: RESPONSE_ID,
          kind: 'parse',
          status: 'running',
          leaseToken,
          leaseUntil: new Date(Date.now() + 5 * 60_000),
        },
      });
      harness.prisma.procSupplierResponseOperation.updateMany.mockImplementation(
        async ({ where, data }: any) => {
          const row = harness.getOperationRow();
          const cutoff = where.leaseUntil?.gt as Date | undefined;
          if (
            !row ||
            row.id !== where.id ||
            row.status !== where.status ||
            row.leaseToken !== where.leaseToken ||
            !cutoff ||
            !(row.leaseUntil instanceof Date) ||
            row.leaseUntil <= cutoff
          ) {
            return { count: 0 };
          }
          Object.assign(row, data);
          return { count: 1 };
        },
      );

      let releasePrepare!: () => void;
      let prepareStarted!: () => void;
      const prepareGate = new Promise<void>((resolve) => {
        releasePrepare = resolve;
      });
      const prepareStartedGate = new Promise<void>((resolve) => {
        prepareStarted = resolve;
      });
      let releaseProvider!: () => void;
      let providerStarted!: () => void;
      const providerGate = new Promise<void>((resolve) => {
        releaseProvider = resolve;
      });
      const providerStartedGate = new Promise<void>((resolve) => {
        providerStarted = resolve;
      });
      const defaultPrepare =
        harness.responseEvidence.prepareEmailParserEvidence.getMockImplementation()!;
      const defaultParse =
        harness.parser.parseEvidence.getMockImplementation()!;
      harness.responseEvidence.prepareEmailParserEvidence.mockImplementation(
        async (...args: any[]) => {
          prepareStarted();
          await prepareGate;
          return defaultPrepare(...args);
        },
      );
      harness.parser.parseEvidence.mockImplementation(
        async (...args: any[]) => {
          providerStarted();
          await providerGate;
          return defaultParse(...args);
        },
      );
      const reservation = {
        operationId: 'op-heartbeat',
        responseId: RESPONSE_ID,
        leaseToken,
        replay: null,
      };
      const run = (async () => {
        const prepared = await (harness.service as any).withParseLeaseHeartbeat(
          TENANT_ID,
          reservation,
          () =>
            harness.responseEvidence.prepareEmailParserEvidence({
              responseId: RESPONSE_ID,
            }),
        );
        const provider = await (harness.service as any).withParseLeaseHeartbeat(
          TENANT_ID,
          reservation,
          () => harness.parser.parseEvidence(prepared),
        );
        return provider;
      })();

      await prepareStartedGate;
      await jest.advanceTimersByTimeAsync(6 * 60_000);
      expect(
        (harness.getOperationRow()!.leaseUntil as Date).getTime(),
      ).toBeGreaterThan(Date.now());
      const prepareTakeoverCanWin =
        (harness.getOperationRow()!.leaseUntil as Date) <= new Date();
      expect(prepareTakeoverCanWin).toBe(false);
      releasePrepare();
      await providerStartedGate;
      await jest.advanceTimersByTimeAsync(6 * 60_000);
      const providerTakeoverCanWin =
        (harness.getOperationRow()!.leaseUntil as Date) <= new Date();
      expect(providerTakeoverCanWin).toBe(false);
      releaseProvider();
      await expect(run).resolves.toMatchObject({ provider: 'openai' });
      expect(harness.parser.parseEvidence).toHaveBeenCalledTimes(1);
      expect(
        harness.prisma.procSupplierResponseOperation.updateMany.mock.calls
          .length,
      ).toBeGreaterThanOrEqual(24);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not let a losing provider failure overwrite an already parsed response', async () => {
    const harness = createParseHarness([]);
    const parsedResponse = {
      id: RESPONSE_ID,
      tenantId: TENANT_ID,
      supplierInquiryId: INQUIRY_ID,
      sourceThreadId: THREAD_ID,
      sourceMessageId: MESSAGE_LATEST,
      sourceKind: 'email',
      subjectSnapshot: 'Quote',
      senderSnapshot: 'supplier',
      parseStatus: 'parsed',
      parseFailure: null,
      createdAt: new Date(),
      revisions: [],
    };
    harness.prisma.procSupplierResponse.findFirst
      .mockReset()
      .mockResolvedValueOnce(parsedResponse);

    harness.prisma.procSupplierResponseOperation.findFirst.mockResolvedValue({
      status: 'running',
      responseJson: null,
      leaseToken: 'winner-lease',
    });
    await expect(
      (harness.service as any).finalizeParseFailure(
        TENANT_ID,
        {
          operationId: 'op-loser',
          responseId: RESPONSE_ID,
          leaseToken: 'loser-lease',
          replay: null,
        },
        'late provider failure',
        actor(),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'SUPPLIER_PARSE_LEASE_LOST' }),
    });
    expect(harness.prisma.procSupplierResponse.update).not.toHaveBeenCalled();
    expect(
      harness.prisma.procSupplierResponseOperation.updateMany,
    ).not.toHaveBeenCalled();
    expect(harness.ensureCaptureTask).not.toHaveBeenCalled();
  });

  it('atomically controls provider failure as one visible task', async () => {
    const harness = createParseHarness([]);
    harness.parser.parseEvidence.mockRejectedValueOnce(
      new Error('provider down'),
    );

    const result = await harness.service.createParse(
      THREAD_ID,
      { inquiryId: INQUIRY_ID },
      actor(),
      'parse-failure-task',
    );

    expect(result).toMatchObject({
      parseStatus: 'failed',
      parseFailure: 'provider down',
    });
    expect(harness.ensureCaptureTask).toHaveBeenCalledTimes(1);
    expect(harness.ensureCaptureTask).toHaveBeenCalledWith(
      expect.objectContaining({
        captureId: RESPONSE_ID,
        durableSourceId: MESSAGE_LATEST,
        sourceType: 'email',
        responsibleRoleCode: 'procurement',
        assigneeId: ACTOR_ID,
        processKey: 'procurement_supplier_response',
        nextAction: expect.stringContaining('retry offer extraction'),
      }),
      expect.anything(),
    );
    expect(harness.prisma.task.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'open',
          priority: 'high',
          exceptionReason: 'provider down',
        }),
      }),
    );
  });

  it.each([
    ['failed', 'open', 'failed'],
    ['needs_manual', 'open', 'failed'],
    ['in_progress', 'waiting', 'pending'],
  ] as const)(
    'suppresses parser and keeps one message Task when extraction is %s',
    async (extractionStatus, taskStatus, parseStatus) => {
      const harness = createParseHarness([parsedLine(1)]);
      harness.responseEvidence.prepareEmailParserEvidence.mockResolvedValueOnce(
        {
          status: extractionStatus,
          responseId: RESPONSE_ID,
          artifactId: '12121212-1212-4212-8212-121212121212',
          failureCode: `EXTRACTION_${extractionStatus.toUpperCase()}`,
          failureDetail: `Extraction is ${extractionStatus}`,
          retryable: extractionStatus !== 'needs_manual',
          recoveryAction:
            extractionStatus === 'needs_manual'
              ? 'manual_transcription'
              : extractionStatus === 'in_progress'
                ? 'wait'
                : 'retry',
        },
      );

      const result = await harness.service.createParse(
        THREAD_ID,
        { inquiryId: INQUIRY_ID },
        actor(),
        `extraction-${extractionStatus}`,
      );

      expect(result.parseStatus).toBe(parseStatus);
      expect(harness.parser.parseEvidence).not.toHaveBeenCalled();
      expect(harness.ensureCaptureTask).toHaveBeenCalledTimes(1);
      expect(harness.ensureCaptureTask).toHaveBeenCalledWith(
        expect.objectContaining({ durableSourceId: MESSAGE_LATEST }),
        expect.anything(),
      );
      expect(harness.prisma.task.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: taskStatus }),
        }),
      );
      if (extractionStatus === 'in_progress') {
        expect(harness.prisma.task.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              waitingPartyType: 'system',
              waitingPartyName: 'Supplier evidence extraction',
              exceptionReason: null,
            }),
          }),
        );
      }
    },
  );

  it('reuses a durable provider checkpoint after finalizer failure without a second provider call', async () => {
    const harness = createParseHarness([parsedLine(1), parsedLine(2)]);
    harness.transitionControlledSourceTask.mockRejectedValueOnce(
      new Error('finalizer crashed'),
    );
    harness.prisma.procSupplierResponseOperation.findUnique.mockImplementation(
      async () => harness.getOperationRow(),
    );

    await expect(
      harness.service.createParse(
        THREAD_ID,
        { inquiryId: INQUIRY_ID },
        actor(),
        'checkpoint-retry',
      ),
    ).rejects.toThrow('finalizer crashed');

    await expect(
      harness.service.createParse(
        THREAD_ID,
        { inquiryId: INQUIRY_ID },
        actor(),
        'checkpoint-retry',
      ),
    ).resolves.toMatchObject({ parseStatus: 'parsed' });
    expect(harness.parser.parseEvidence).toHaveBeenCalledTimes(1);
  });

  it('marks a resumed checkpoint stale with a visible Task when evidence changes', async () => {
    const harness = createParseHarness([parsedLine(1), parsedLine(2)]);
    harness.transitionControlledSourceTask.mockRejectedValueOnce(
      new Error('finalizer crashed'),
    );
    harness.prisma.procSupplierResponseOperation.findUnique.mockImplementation(
      async () => harness.getOperationRow(),
    );

    await expect(
      harness.service.createParse(
        THREAD_ID,
        { inquiryId: INQUIRY_ID },
        actor(),
        'checkpoint-drift',
      ),
    ).rejects.toThrow('finalizer crashed');
    harness.responseEvidence.prepareEmailParserEvidence.mockResolvedValueOnce({
      status: 'ready',
      replayedExtractions: false,
      bundle: {
        responseId: RESPONSE_ID,
        evidenceManifestHash: 'changed-manifest',
        bundleHash: 'changed-bundle',
        subject: 'Quote',
        senderText: 'sales@supplier.test',
        body: {
          artifactId: '12121212-1212-4212-8212-121212121212',
          text: 'changed quote',
          byteHash: 'changed-body-hash',
          textHash: 'changed-body-hash',
        },
        attachments: [],
      },
    });

    await expect(
      harness.service.createParse(
        THREAD_ID,
        { inquiryId: INQUIRY_ID },
        actor(),
        'checkpoint-drift',
      ),
    ).resolves.toMatchObject({
      parseStatus: 'failed',
      parseFailure: expect.stringContaining('SUPPLIER_PARSE_EVIDENCE_CHANGED'),
    });
    expect(harness.parser.parseEvidence).toHaveBeenCalledTimes(1);
    expect(harness.getOperationRow()).toMatchObject({
      status: 'stale',
      leaseToken: null,
      leaseUntil: null,
    });
    expect(harness.ensureCaptureTask).toHaveBeenCalled();
    expect(harness.prisma.task.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'open', priority: 'high' }),
      }),
    );
  });

  it('turns a checkpoint seal race into a visible failed attempt without relabeling provider output', async () => {
    const harness = createParseHarness([parsedLine(1)]);
    harness.prisma.procSupplierParseEvidenceBinding.createMany.mockRejectedValueOnce(
      new Error('manifest changed before seal'),
    );

    await expect(
      harness.service.createParse(
        THREAD_ID,
        { inquiryId: INQUIRY_ID },
        actor(),
        'checkpoint-seal-race',
      ),
    ).resolves.toMatchObject({
      parseStatus: 'failed',
      parseFailure: expect.stringContaining(
        'SUPPLIER_PARSE_CHECKPOINT_SEAL_FAILED',
      ),
    });
    expect(harness.parser.parseEvidence).toHaveBeenCalledTimes(1);
    expect(harness.getOperationRow()).toMatchObject({
      status: 'completed',
    });
    expect(harness.getOperationRow()?.providerResultJson).toBeUndefined();
    expect(harness.ensureCaptureTask).toHaveBeenCalled();
  });

  it('replays malformed provider output as controlled failure without a durable checkpoint', async () => {
    const harness = createParseHarness([]);
    harness.parser.parseEvidence.mockRejectedValueOnce(
      new BadRequestException({
        code: 'SUPPLIER_PARSE_PROVIDER_OUTPUT_INVALID',
        message: 'Provider validUntil is invalid',
      }),
    );
    harness.prisma.procSupplierResponseOperation.findUnique.mockImplementation(
      async () => harness.getOperationRow(),
    );

    const first = await harness.service.createParse(
      THREAD_ID,
      { inquiryId: INQUIRY_ID },
      actor(),
      'malformed-provider-output',
    );
    const replay = await harness.service.createParse(
      THREAD_ID,
      { inquiryId: INQUIRY_ID },
      actor(),
      'malformed-provider-output',
    );
    expect(first).toMatchObject({
      parseStatus: 'failed',
      parseFailure: expect.stringContaining('Provider validUntil is invalid'),
    });
    expect(replay).toEqual(first);
    expect(harness.parser.parseEvidence).toHaveBeenCalledTimes(1);
    expect(harness.getOperationRow()).toMatchObject({
      status: 'completed',
      leaseToken: null,
      leaseUntil: null,
    });
    expect(harness.getOperationRow()?.providerResultJson).toBeUndefined();
    expect(harness.ensureCaptureTask).toHaveBeenCalledTimes(1);
  });

  it('blocks parsing until the source message descriptor set is fully stored', async () => {
    const harness = createParseHarness([parsedLine(1)]);
    harness.responseBase.sourceMessage = {
      emailAttachmentDescriptorSealedAt: new Date('2026-07-12T10:00:30Z'),
      emailAttachmentDescriptorStatus: 'accepted',
      emailAttachmentDescriptorCount: 1,
      emailAttachments: [
        {
          ordinal: 0,
          status: 'observed',
          attachmentId: null,
          actualSize: null,
          contentHash: null,
        },
      ],
    } as never;
    harness.responseEvidence.prepareEmailParserEvidence.mockResolvedValueOnce({
      status: 'failed',
      responseId: RESPONSE_ID,
      artifactId: 'manifest',
      failureCode: 'SUPPLIER_EVIDENCE_EMAIL_SET_NOT_STORED',
      failureDetail: 'Supplier email attachment set is not fully stored',
      retryable: true,
      recoveryAction: 'retry',
    });

    const result = await harness.service.createParse(
      THREAD_ID,
      { inquiryId: INQUIRY_ID },
      actor(),
      'parse-pending-manifest',
    );

    expect(result).toMatchObject({
      parseStatus: 'failed',
      parseFailure: expect.stringContaining('attachment'),
    });
    expect(harness.parser.parseEvidence).not.toHaveBeenCalled();
    expect(harness.ensureCaptureTask).toHaveBeenCalledWith(
      expect.objectContaining({ durableSourceId: MESSAGE_LATEST }),
      expect.anything(),
    );
    expect(
      harness.responseEvidence.prepareEmailParserEvidence,
    ).toHaveBeenCalled();
  });

  it.each([
    {
      descriptorState: 'missing',
      sourceMessage: null,
    },
    {
      descriptorState: 'unsealed',
      sourceMessage: {
        emailAttachmentDescriptorSealedAt: null,
        emailAttachmentDescriptorStatus: 'accepted',
        emailAttachmentDescriptorCount: 0,
        emailAttachments: [],
      },
    },
    {
      descriptorState: 'not accepted',
      sourceMessage: {
        emailAttachmentDescriptorSealedAt: new Date('2026-07-12T10:00:30Z'),
        emailAttachmentDescriptorStatus: 'rejected',
        emailAttachmentDescriptorCount: 0,
        emailAttachments: [],
      },
    },
  ])(
    'suppresses parsing and controls the same message task when descriptors are $descriptorState',
    async ({ descriptorState, sourceMessage }) => {
      const harness = createParseHarness([parsedLine(1)]);
      harness.responseBase.sourceMessage = sourceMessage as never;
      harness.responseEvidence.prepareEmailParserEvidence.mockResolvedValueOnce(
        {
          status: 'failed',
          responseId: RESPONSE_ID,
          artifactId: 'descriptor',
          failureCode: 'SUPPLIER_EVIDENCE_EMAIL_SET_NOT_ACCEPTED',
          failureDetail: 'Supplier email attachment descriptor set is invalid',
          retryable: true,
          recoveryAction: 'retry',
        },
      );

      const result = await harness.service.createParse(
        THREAD_ID,
        { inquiryId: INQUIRY_ID },
        actor(),
        `parse-descriptor-${descriptorState}`,
      );

      expect(result).toMatchObject({
        parseStatus: 'failed',
        parseFailure: expect.stringContaining('descriptor'),
      });
      expect(harness.parser.parseEvidence).not.toHaveBeenCalled();
      expect(harness.ensureCaptureTask).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceType: 'email',
          durableSourceId: MESSAGE_LATEST,
        }),
        expect.anything(),
      );
    },
  );

  it('does not misclassify post-parse finalization failure as a provider failure', async () => {
    const harness = createParseHarness([parsedLine(1), parsedLine(2)]);
    harness.transitionControlledSourceTask.mockRejectedValueOnce(
      new Error('task audit unavailable'),
    );

    await expect(
      harness.service.createParse(
        THREAD_ID,
        { inquiryId: INQUIRY_ID },
        actor(),
        'post-parse-finalizer-failure',
      ),
    ).rejects.toThrow('task audit unavailable');
    expect(harness.parser.parseEvidence).toHaveBeenCalledTimes(1);
    expect(harness.ensureCaptureTask).not.toHaveBeenCalled();
    expect(harness.prisma.procSupplierResponse.update).toHaveBeenCalledTimes(1);
    expect(harness.prisma.procSupplierResponse.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ parseStatus: 'parsed' }),
      }),
    );
    expect(
      harness.prisma.procSupplierResponseOperation.updateMany,
    ).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'completed' }),
      }),
    );
  });

  it('publishes committed task audits into a prewarmed AuditService cache immediately', async () => {
    const harness = createParseHarness([parsedLine(1), parsedLine(2)]);
    const { warmAudit, resumeAudit, doneAudit } = committedTaskAuditFixture(harness);
    await expect(warmAudit.listEvents()).resolves.toEqual([]);

    await harness.service.createParse(
      THREAD_ID,
      { inquiryId: INQUIRY_ID },
      otherActor(),
      'warm-audit-cache-success',
    );

    await expect(warmAudit.listEvents()).resolves.toEqual([
      doneAudit,
      resumeAudit,
    ]);
    await expect(
      warmAudit.listEntityEvents(
        'Task',
        '16161616-1616-4616-8616-161616161616',
      ),
    ).resolves.toEqual([doneAudit, resumeAudit]);
  });

  it('does not publish phantom task audits when the outer finalizer rolls back', async () => {
    const harness = createParseHarness([parsedLine(1), parsedLine(2)]);
    // Stage the audits, then fail the outer commit: no durable rows may escape.
    const { warmAudit } = committedTaskAuditFixture(harness, true);
    await expect(warmAudit.listEvents()).resolves.toEqual([]);

    await expect(
      harness.service.createParse(
        THREAD_ID,
        { inquiryId: INQUIRY_ID },
        otherActor(),
        'warm-audit-cache-rollback',
      ),
    ).rejects.toThrow('outer transaction rolled back');
    await expect(warmAudit.listEvents()).resolves.toEqual([]);
    await expect(
      warmAudit.listEntityEvents(
        'Task',
        '16161616-1616-4616-8616-161616161616',
      ),
    ).resolves.toEqual([]);
  });

  it('denies a cross-tenant recovery actor before provider or task work', async () => {
    const harness = createParseHarness([]);
    const foreignActor = {
      ...otherActor(),
      tenantId: '21212121-2121-4121-8121-212121212121',
    };

    await expect(
      harness.service.createParse(
        THREAD_ID,
        { inquiryId: INQUIRY_ID },
        foreignActor,
        'cross-tenant-recovery',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(harness.parser.parseEvidence).not.toHaveBeenCalled();
    expect(harness.ensureCaptureTask).not.toHaveBeenCalled();
    expect(harness.resolveControlledSourceTask).not.toHaveBeenCalled();
  });

  it('fails closed when the visible failure task cannot be persisted', async () => {
    const harness = createParseHarness([]);
    harness.parser.parseEvidence.mockRejectedValueOnce(
      new Error('provider down'),
    );
    harness.ensureCaptureTask.mockRejectedValueOnce(
      new Error('task unavailable'),
    );

    await expect(
      harness.service.createParse(
        THREAD_ID,
        { inquiryId: INQUIRY_ID },
        actor(),
        'parse-failure-task-rollback',
      ),
    ).rejects.toThrow('task unavailable');
  });

  it('blocks review until lead time is explicitly known', () => {
    const harness = createParseHarness([]);
    const revision = reviewRevisionRow();
    revision.response.sourceMessageId = MESSAGE_LATEST;
    revision.leadTimeDays = null;
    revision.lines[0]!.leadTimeDays = null;

    let thrown: unknown;
    try {
      (harness.service as any).validateReview(
        revision,
        revision.response.supplierInquiry.lines,
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ConflictException);
    expect((thrown as ConflictException).getResponse()).toMatchObject({
      code: 'SUPPLIER_OFFER_LEAD_TIME_REQUIRED',
    });
  });

  it('blocks review when the parsed evidence binding no longer matches the response manifest', () => {
    const harness = createParseHarness([]);
    const revision = reviewRevisionRow();
    revision.response.parseEvidenceManifestHash = 'other-manifest';

    let thrown: unknown;
    try {
      (harness.service as any).assertReviewEvidenceBinding(revision.response);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ConflictException);
    expect((thrown as ConflictException).getResponse()).toMatchObject({
      code: 'SUPPLIER_OFFER_EVIDENCE_BINDING_STALE',
    });
  });

  it('persists a cross-currency base snapshot and server-derived canonical mappings on review', async () => {
    const offerCreate = jest.fn(async (args: any) => ({
      id: 'abababab-abab-4bab-8bab-abababababab',
      offerNo: args.data.offerNo,
      status: 'reviewed',
    }));
    const revision = reviewRevisionRow();
    const tx = {
      $executeRaw: jest.fn(async () => 1),
      procSupplierResponseOperation: {
        findUnique: jest.fn(async () => null),
        create: jest.fn(async () => ({})),
      },
      procSupplierResponseRevision: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(revision)
          .mockResolvedValueOnce({ id: REVISION_ID, version: 1 }),
        update: jest.fn(async () => ({})),
      },
      catalogProduct: { count: jest.fn(async () => 0) },
      procSupplierOffer: { create: offerCreate },
      procSupplierInquiry: {
        updateMany: jest.fn(async () => ({ count: 1 })),
        findFirst: jest.fn(),
      },
      authAuditEvent: { upsert: jest.fn() },
    };
    const auditEvent = {
      id: 'audit',
      tenantId: TENANT_ID,
      actorUserId: ACTOR_ID,
      actorLogin: 'buyer',
      action: 'procurement.supplier_offer_reviewed',
      entityType: 'supplier_offer',
      entityId: 'offer',
      entityLabel: 'offer',
      detail: null,
      createdAt: new Date().toISOString(),
    };
    const audit = {
      recordEventDurably: jest.fn(async () => auditEvent),
      rememberEvent: jest.fn(),
    };
    const convertCross = jest.fn(async () => 12.5);
    const reloadFromDb = jest.fn(async () => undefined);
    const resolveInquirySourceTask = jest.fn(async () => ({
      task: null,
      audits: [],
    }));
    const prisma = {
      connectionEnabled: true,
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx),
      ),
    };
    const service = new InboxSupplierOfferWorkflowService(
      prisma as never,
      { getTenantId: () => TENANT_ID } as never,
      { parseEvidence: jest.fn() } as never,
      audit as never,
      { convertCross } as never,
      { resolveControlledSourceTask: resolveInquirySourceTask } as never,
      { reloadFromDb } as never,
    );

    await service.reviewRevision(REVISION_ID, actor(), 'review-1');

    expect(convertCross).toHaveBeenCalledWith(10, 'USD', 'ILS');
    expect(resolveInquirySourceTask).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: 'email',
        sourceId: MESSAGE_LATEST,
        resolution: 'supplier_response_reviewed',
      }),
      expect.objectContaining({ id: ACTOR_ID }),
      tx,
    );
    expect(resolveInquirySourceTask).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: 'email',
        sourceId: INQUIRY_ID,
        resolution: 'supplier_response_reviewed',
      }),
      expect.objectContaining({ id: ACTOR_ID }),
      tx,
    );
    const canonical = offerCreate.mock.calls[0]![0].data.offerLines.create[0];
    expect(canonical).toMatchObject({
      demandItemId: DEMAND_ITEM_ID,
      productId: PRODUCT_ID,
      unitPriceBase: new Prisma.Decimal('12.5'),
      sourceRevisionLineId: revision.lines[0]!.id,
    });
    expect(audit.rememberEvent).toHaveBeenCalledWith(auditEvent);
    expect(reloadFromDb).toHaveBeenCalledTimes(1);
  });

  it('retries correction P2034 and fails closed when durable audit cannot be written', async () => {
    const source = correctionSourceRow();
    const created = correctionCreatedRow();
    const tx = {
      $executeRaw: jest.fn(async () => 1),
      procSupplierResponseOperation: {
        findUnique: jest.fn(async () => null),
        create: jest.fn(async () => ({})),
      },
      procSupplierResponseRevision: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(source)
          .mockResolvedValueOnce({
            id: REVISION_ID,
            version: 1,
            status: 'draft',
          }),
        create: jest.fn(async () => created),
      },
      procSupplierInquiryLine: { count: jest.fn(async () => 1) },
      catalogProduct: { count: jest.fn(async () => 0) },
    };
    let first = true;
    const transaction = jest.fn(
      async (callback: (client: typeof tx) => unknown) => {
        if (first) {
          first = false;
          throw new Prisma.PrismaClientKnownRequestError('serialization', {
            code: 'P2034',
            clientVersion: 'test',
          });
        }
        return callback(tx);
      },
    );
    const audit = {
      recordEventDurably: jest.fn(async () => {
        throw new Error('audit unavailable');
      }),
      rememberEvent: jest.fn(),
    };
    const service = new InboxSupplierOfferWorkflowService(
      { connectionEnabled: true, $transaction: transaction } as never,
      { getTenantId: () => TENANT_ID } as never,
      {} as never,
      audit as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.correctRevision(
        REVISION_ID,
        {
          expectedVersion: 1,
          currencyCode: 'USD',
          lines: [
            {
              inquiryLineId: INQUIRY_LINE_1,
              disposition: 'quoted',
              description: 'Drill 10 mm',
              quotedQty: '10',
              uom: 'pcs',
              unitPrice: '10',
              currencyCode: 'USD',
            },
          ],
        },
        actor(),
        'edit-1',
      ),
    ).rejects.toThrow('audit unavailable');
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(audit.rememberEvent).not.toHaveBeenCalled();
  });
});

function reviewRevisionRow() {
  const revisionLine = {
    id: '12121212-1212-4212-8212-121212121212',
    inquiryLineId: INQUIRY_LINE_1,
    lineNo: 1,
    disposition: 'quoted',
    descriptionSnapshot: 'Drill 10 mm',
    supplierProductCode: 'SUP-10',
    quotedQty: new Prisma.Decimal(10),
    uom: 'pcs',
    unitPrice: new Prisma.Decimal(10),
    currencyCode: 'USD',
    leadTimeDays: 5,
    moq: null,
    qtyMultiple: null,
    validUntil: null,
    alternativeProductId: null,
    supplierNote: null,
    createdAt: new Date(),
  };
  return {
    id: REVISION_ID,
    tenantId: TENANT_ID,
    responseId: RESPONSE_ID,
    version: 1,
    kind: 'extracted',
    status: 'draft',
    supersedesRevisionId: null,
    supplierReference: null,
    currencyCode: 'USD',
    validUntil: null,
    leadTimeDays: 5,
    paymentTerms: null,
    incoterm: null,
    notes: null,
    createdAt: new Date(),
    lines: [revisionLine],
    reviewedOffer: null,
    response: {
      sourceKind: 'email',
      sourceAuthenticity: 'provider_observed',
      sourceChannel: 'email',
      sourceOccurredAt: new Date('2026-07-12T10:00:00.000Z'),
      sourceFingerprint: 'email-source-fingerprint',
      sourceMessageId: MESSAGE_LATEST,
      bodyTextSnapshot: 'latest quote',
      attestedByUserId: null,
      attestedAt: null,
      attestationNote: null,
      parseStatus: 'parsed',
      parsedOperationId: '18181818-1818-4818-8818-181818181818',
      evidenceManifestHash: 'manifest-hash',
      parseEvidenceManifestHash: 'manifest-hash',
      parseEvidenceBundleHash: 'bundle-hash',
      parseInputHash: 'input-hash',
      parseProvider: 'openai',
      parseProviderResponseId: 'provider-response',
      parseModel: 'gpt-test',
      parsePromptVersion: 'prompt-v1',
      parsedOperation: {
        id: '18181818-1818-4818-8818-181818181818',
        status: 'completed',
        providerResultHash: 'a'.repeat(64),
        providerCompletedAt: new Date(),
      },
      evidenceArtifacts: [],
      supplierInquiry: {
        id: INQUIRY_ID,
        supplierCompanyName: 'Supplier',
        linkedOrderNo: 'RFQ-42',
        demandGroupId: '13131313-1313-4313-8313-131313131313',
        demandGroup: { baseCurrency: 'ILS' },
        lines: [inquiryLines[0]],
      },
    },
  };
}

function taskAuditItem(id: string, status: string) {
  return {
    id,
    tenantId: TENANT_ID,
    actorUserId: OTHER_ACTOR_ID,
    actorLogin: 'second-buyer',
    action: 'task.status_changed',
    entityType: 'Task',
    entityId: '16161616-1616-4616-8616-161616161616',
    entityLabel: 'TASK-001',
    detail: { status },
    createdAt: new Date().toISOString(),
  };
}

function committedTaskAuditFixture(harness: ReturnType<typeof createParseHarness>, rollback = false) {
  const resumeAudit = taskAuditItem('resume-audit', 'in_progress');
  const doneAudit = taskAuditItem('done-audit', 'done');
  type Item = ReturnType<typeof taskAuditItem>;
  const durable: Item[] = [];
  let staged: Item[] | null = null;
  const warmAudit = new AuditService({
    connectionEnabled: true,
    authAuditEvent: { findMany: jest.fn(async ({ where }: { where: { tenantId: string } }) =>
      durable.filter(event => event.tenantId === where.tenantId).slice().reverse().map(({ detail, createdAt, ...event }) =>
        ({ ...event, detailJson: detail, createdAt: new Date(createdAt) }))),
    },
  } as never, { getTenantId: () => TENANT_ID } as never, { get: () => null } as never);
  harness.prisma.$transaction.mockImplementation(async callback => {
    const ownStaged: Item[] = [];
    staged = ownStaged;
    try {
      const result = await callback(harness.prisma as never);
      if (rollback && ownStaged.length) throw new Error('outer transaction rolled back');
      durable.push(...ownStaged);
      return result;
    } finally { staged = null; }
  });
  harness.transitionControlledSourceTask.mockImplementation(async () => {
    if (!staged) throw new Error('Task transition must run inside transaction');
    staged.push(resumeAudit, doneAudit);
    return { task: null, audits: [resumeAudit, doneAudit] };
  });
  (harness.service as any).auditService = warmAudit;
  return { warmAudit, resumeAudit, doneAudit };
}

function correctionSourceRow() {
  return {
    id: REVISION_ID,
    tenantId: TENANT_ID,
    responseId: RESPONSE_ID,
    version: 1,
    status: 'draft',
    response: {
      supplierInquiryId: INQUIRY_ID,
      supplierInquiry: { id: INQUIRY_ID },
    },
  };
}

function correctionCreatedRow() {
  return {
    id: '14141414-1414-4414-8414-141414141414',
    tenantId: TENANT_ID,
    responseId: RESPONSE_ID,
    version: 2,
    kind: 'manual_correction',
    status: 'draft',
    supersedesRevisionId: REVISION_ID,
    supplierReference: null,
    currencyCode: 'USD',
    validUntil: null,
    leadTimeDays: null,
    paymentTerms: null,
    incoterm: null,
    notes: null,
    createdAt: new Date(),
    lines: [
      {
        id: '15151515-1515-4515-8515-151515151515',
        inquiryLineId: INQUIRY_LINE_1,
        lineNo: 1,
        disposition: 'quoted',
        descriptionSnapshot: 'Drill 10 mm',
        supplierProductCode: null,
        quotedQty: new Prisma.Decimal(10),
        uom: 'pcs',
        unitPrice: new Prisma.Decimal(10),
        currencyCode: 'USD',
        leadTimeDays: null,
        moq: null,
        qtyMultiple: null,
        validUntil: null,
        alternativeProductId: null,
        supplierNote: null,
        createdAt: new Date(),
      },
    ],
  };
}

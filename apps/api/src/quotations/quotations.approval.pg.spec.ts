import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { QuotationsService } from './quotations.service';
import type { QuotationRevision } from './quotations.types';
import { quotationRevisionSnapshotHash } from './quotation-revision-snapshot';

jest.setTimeout(60_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres = testPostgresUrl ? describe : describe.skip;

describePostgres('quotation revision approval PostgreSQL contract', () => {
  const tenantId = `u15-approval-pg-${randomUUID()}`;
  const quotationId = randomUUID();
  const failingQuotationId = randomUUID();
  const concurrentRequestQuotationId = randomUUID();
  const staleSnapshotQuotationId = randomUUID();
  const rejectReplayQuotationId = randomUUID();
  const decisionRaceQuotationId = randomUUID();
  const keyConflictQuotationId = randomUUID();
  const invariantQuotationId = randomUUID();
  const foreignQuotationId = randomUUID();
  const foreignTenantId = `u15-approval-foreign-pg-${randomUUID()}`;
  const revisionId = `${quotationId}-r1`;
  const requester: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'sales.pg@example.test',
    displayName: 'PG Sales Requester',
    roles: ['sales_manager'],
    permissions: ['quotation.read', 'quotation.manage'],
  };
  const approver: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'director.pg@example.test',
    displayName: 'PG Director Approver',
    roles: ['director'],
    permissions: ['quotation.read', 'quotation.manage', 'quotation.approve'],
  };
  const secondApprover: AuthUser = {
    ...approver,
    id: randomUUID(),
    login: 'commercial-director.pg@example.test',
    displayName: 'PG Commercial Director',
    roles: ['commercial_director'],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  let prisma: PrismaService;
  let audit: AuditService;
  let connected = false;

  function revision(id: string): QuotationRevision {
    return {
      revisionId: `${id}-r1`,
      revisionNo: 1,
      status: 'draft',
      createdAt: '2026-07-14T08:00:00.000Z',
      sentAt: null,
      currencyCode: 'USD',
      exchangeRateAtQuote: '1.000000',
      validUntil: '2099-12-31T23:59:59.000Z',
      incoterm: 'EXW',
      paymentTerms: 'Net 30',
      subtotal: 'USD 100.00',
      totalAmount: 'USD 100.00',
      lines: [
        {
          id: `${id}-line-1`,
          requestedText: 'Disposable approval line',
          productName: 'Disposable product',
          quantity: 1,
          uom: 'pcs',
          costPrice: 'USD 80.00',
          unitPrice: 'USD 100.00',
          lineTotal: 'USD 100.00',
          marginBand: 'healthy',
          marginPct: 20,
        },
      ],
    };
  }

  function approvalRequest(id: string, reason?: string) {
    const currentRevision = revision(id);
    return {
      revisionId: currentRevision.revisionId,
      revisionNo: currentRevision.revisionNo,
      revisionSnapshotHash:
        quotationRevisionSnapshotHash(currentRevision),
      ...(reason ? { reason } : {}),
    };
  }

  function createService(auditService: AuditService = audit): QuotationsService {
    return new QuotationsService(
      { registerQuotation: jest.fn() } as never,
      prisma,
      { getQuotationWorkspace: jest.fn() } as never,
      auditService,
      {
        getMinimumMarginPct: () => 10,
        getPricingForLine: jest.fn().mockResolvedValue({
          costPrice: 80,
          sellingPrice: 100,
          markupPct: 25,
          marginPct: 20,
          belowMinMargin: false,
          appliedRule: null,
        }),
      } as never,
      {
        createAlert: jest.fn(),
        resolveByEntity: jest.fn(),
      } as never,
      tenantContext as never,
      {
        createHandoff: jest.fn(),
        cancelPendingForEntity: jest.fn(),
      } as never,
      { getRateForDate: jest.fn().mockResolvedValue('1.000000') } as never,
    );
  }

  async function insertQuotation(
    id: string,
    ownerTenantId = tenantId,
  ): Promise<void> {
    const rowRevision = revision(id);
    await prisma.salesQuotation.create({
      data: {
        id,
        tenantId: ownerTenantId,
        quotationNo: `QT-PG-${id}`,
        status: 'draft',
        currentRevisionNo: 1,
        requesterCompanyName: 'Disposable PG Customer',
        responsibleUserName: requester.displayName,
        currencyCode: 'USD',
        totalAmount: rowRevision.totalAmount,
        validUntil: rowRevision.validUntil,
        approvalRequired: true,
        approvalState: 'required',
        revisionsJson: [rowRevision],
        timelineJson: [],
      },
    });
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    connected = true;
    audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => undefined } as never,
    );
    await insertQuotation(quotationId);
    await insertQuotation(failingQuotationId);
    await insertQuotation(concurrentRequestQuotationId);
    await insertQuotation(staleSnapshotQuotationId);
    await insertQuotation(rejectReplayQuotationId);
    await insertQuotation(decisionRaceQuotationId);
    await insertQuotation(keyConflictQuotationId);
    await insertQuotation(invariantQuotationId);
    await insertQuotation(foreignQuotationId, foreignTenantId);
  });

  afterAll(async () => {
    if (connected) {
      await prisma.authAuditEvent.deleteMany({
        where: { tenantId: { in: [tenantId, foreignTenantId] } },
      });
      await prisma.salesQuotation.deleteMany({
        where: { tenantId: { in: [tenantId, foreignTenantId] } },
      });
      await prisma.$disconnect();
      connected = false;
    }
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalDatabaseAutoConnect === undefined) {
      delete process.env.DATABASE_AUTO_CONNECT;
    } else {
      process.env.DATABASE_AUTO_CONNECT = originalDatabaseAutoConnect;
    }
  });

  it('roundtrips request/reload/replay and allows only one concurrent decision', async () => {
    const requestCommand = approvalRequest(quotationId, 'PG margin review');
    const requested = await createService().requestApproval(
      quotationId,
      requestCommand,
      requester,
      'pg-request-key',
    );
    expect(requested.quotation.approval).toMatchObject({
      state: 'requested',
      revisionId,
      requestedBy: { userId: requester.id },
    });

    const reloaded = await createService().getQuotationWorkspace(
      quotationId,
      requester,
    );
    expect(reloaded.quotation.approval).toEqual(requested.quotation.approval);

    await createService().requestApproval(
      quotationId,
      requestCommand,
      requester,
      'pg-request-key',
    );
    expect(
      await prisma.authAuditEvent.count({
        where: {
          tenantId,
          entityId: quotationId,
          action: 'quotation.approval_requested',
        },
      }),
    ).toBe(1);

    await expect(
      createService().approveQuotation(
        quotationId,
        { revisionId, revisionNo: 1 },
        {
          ...requester,
          roles: [...requester.roles, 'director'],
          permissions: [...requester.permissions, 'quotation.approve'],
        },
        'pg-self-approve',
      ),
    ).rejects.toThrow(/own/i);

    const decisions = await Promise.allSettled([
      createService().approveQuotation(
        quotationId,
        { revisionId, revisionNo: 1 },
        approver,
        'pg-approve-a',
      ),
      createService().approveQuotation(
        quotationId,
        { revisionId, revisionNo: 1 },
        approver,
        'pg-approve-b',
      ),
    ]);
    expect(decisions.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(decisions.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const approvedIndex = decisions.findIndex(
      (result) => result.status === 'fulfilled',
    );
    const approvedResponse = (
      decisions[approvedIndex] as PromiseFulfilledResult<
        Awaited<ReturnType<QuotationsService['approveQuotation']>>
      >
    ).value;
    const approvedKey = approvedIndex === 0 ? 'pg-approve-a' : 'pg-approve-b';
    expect(
      await prisma.authAuditEvent.count({
        where: { tenantId, entityId: quotationId, action: 'quotation.approved' },
      }),
    ).toBe(1);

    const durable = await prisma.salesQuotation.findFirstOrThrow({
      where: { id: quotationId, tenantId },
    });
    expect(durable.status).toBe('approved');
    expect(durable.approvalState).toBe('approved');
    expect(durable.approvalContextJson).toMatchObject({
      revisionId,
      state: 'approved',
      decidedBy: { userId: approver.id },
    });

    await prisma.salesQuotation.update({
      where: { id: quotationId },
      data: { status: 'accepted' },
    });
    const requestReplayAfterDecision = await createService().requestApproval(
      quotationId,
      requestCommand,
      requester,
      'pg-request-key',
    );
    expect(requestReplayAfterDecision).toEqual(requested);
    const approveReplayAfterLaterState = await createService().approveQuotation(
      quotationId,
      { revisionId, revisionNo: 1 },
      approver,
      approvedKey,
    );
    expect(approveReplayAfterLaterState).toEqual(approvedResponse);
  });

  it('serializes DB-concurrent requests with different keys to one transition', async () => {
    const command = approvalRequest(
      concurrentRequestQuotationId,
      'Concurrent request proof',
    );
    const results = await Promise.allSettled([
      createService().requestApproval(
        concurrentRequestQuotationId,
        command,
        requester,
        'pg-concurrent-request-a',
      ),
      createService().requestApproval(
        concurrentRequestQuotationId,
        command,
        requester,
        'pg-concurrent-request-b',
      ),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(
      await prisma.salesQuotationApprovalOperation.count({
        where: {
          tenantId,
          quotationId: concurrentRequestQuotationId,
          action: 'request',
        },
      }),
    ).toBe(1);
    expect(
      await prisma.authAuditEvent.count({
        where: {
          tenantId,
          entityId: concurrentRequestQuotationId,
          action: 'quotation.approval_requested',
        },
      }),
    ).toBe(1);
  });

  it('rejects a stale same-id/no snapshot without approval, operation, or audit mutation', async () => {
    const staleCommand = approvalRequest(
      staleSnapshotQuotationId,
      'Request from an outdated workspace',
    );
    const editedRevision: QuotationRevision = {
      ...revision(staleSnapshotQuotationId),
      layoutRows: [
        {
          id: randomUUID(),
          type: 'section',
          text: 'Concurrent layout edit',
        },
        {
          type: 'product',
          lineId: `${staleSnapshotQuotationId}-line-1`,
        },
      ],
    };
    expect(quotationRevisionSnapshotHash(editedRevision)).not.toBe(
      staleCommand.revisionSnapshotHash,
    );
    await prisma.salesQuotation.update({
      where: { id: staleSnapshotQuotationId },
      data: { revisionsJson: [editedRevision] },
    });

    await expect(
      createService().requestApproval(
        staleSnapshotQuotationId,
        staleCommand,
        requester,
        'pg-stale-snapshot-request',
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({
        code: 'QUOTATION_APPROVAL_STALE_SNAPSHOT',
      }),
    });

    const durable = await prisma.salesQuotation.findFirstOrThrow({
      where: { id: staleSnapshotQuotationId, tenantId },
    });
    expect(durable).toMatchObject({
      status: 'draft',
      approvalState: 'required',
      approvalContextJson: null,
    });
    expect(
      await prisma.salesQuotationApprovalOperation.count({
        where: { tenantId, quotationId: staleSnapshotQuotationId },
      }),
    ).toBe(0);
    expect(
      await prisma.authAuditEvent.count({
        where: {
          tenantId,
          entityId: staleSnapshotQuotationId,
          action: 'quotation.approval_requested',
        },
      }),
    ).toBe(0);
  });

  it('replays the original rejected response after a later request', async () => {
    const command = approvalRequest(
      rejectReplayQuotationId,
      'Reject replay request',
    );
    await createService().requestApproval(
      rejectReplayQuotationId,
      command,
      requester,
      'pg-reject-request',
    );
    const decision = { ...command, reason: 'Correct the commercial basis' };
    const rejected = await createService().rejectQuotationApproval(
      rejectReplayQuotationId,
      decision,
      approver,
      'pg-reject-key',
    );
    await createService().requestApproval(
      rejectReplayQuotationId,
      command,
      requester,
      'pg-reject-later-request',
    );

    const replay = await createService().rejectQuotationApproval(
      rejectReplayQuotationId,
      decision,
      approver,
      'pg-reject-key',
    );
    expect(replay).toEqual(rejected);
    expect(replay.quotation.approvalState).toBe('rejected');
    expect(
      (
        await createService().getQuotationWorkspace(
          rejectReplayQuotationId,
          requester,
        )
      ).quotation.approvalState,
    ).toBe('requested');
    expect(
      await prisma.authAuditEvent.count({
        where: {
          tenantId,
          entityId: rejectReplayQuotationId,
          action: 'quotation.approval_rejected',
        },
      }),
    ).toBe(1);
  });

  it('allows only one winner in an approve-versus-reject race', async () => {
    const command = approvalRequest(
      decisionRaceQuotationId,
      'Decision race request',
    );
    await createService().requestApproval(
      decisionRaceQuotationId,
      command,
      requester,
      'pg-decision-race-request',
    );

    const results = await Promise.allSettled([
      createService().approveQuotation(
        decisionRaceQuotationId,
        command,
        approver,
        'pg-decision-race-approve',
      ),
      createService().rejectQuotationApproval(
        decisionRaceQuotationId,
        { ...command, reason: 'Race rejection reason' },
        secondApprover,
        'pg-decision-race-reject',
      ),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(
      await prisma.salesQuotationApprovalOperation.count({
        where: {
          tenantId,
          quotationId: decisionRaceQuotationId,
          action: { in: ['approve', 'reject'] },
        },
      }),
    ).toBe(1);
    expect(
      await prisma.authAuditEvent.count({
        where: {
          tenantId,
          entityId: decisionRaceQuotationId,
          action: {
            in: ['quotation.approved', 'quotation.approval_rejected'],
          },
        },
      }),
    ).toBe(1);
  });

  it('rejects an Idempotency-Key reused with a different request', async () => {
    const revisionRef = approvalRequest(keyConflictQuotationId);
    await createService().requestApproval(
      keyConflictQuotationId,
      { ...revisionRef, reason: 'Original request' },
      requester,
      'pg-conflicting-key',
    );

    await expect(
      createService().requestApproval(
        keyConflictQuotationId,
        { ...revisionRef, reason: 'Changed request' },
        requester,
        'pg-conflicting-key',
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'IDEMPOTENCY_CONFLICT' }),
    });
  });

  it('cannot read or mutate a quotation owned by another tenant', async () => {
    await expect(
      createService().requestApproval(
        foreignQuotationId,
        approvalRequest(foreignQuotationId),
        requester,
        'pg-cross-tenant-request',
      ),
    ).rejects.toThrow(/not found/i);

    const foreign = await prisma.salesQuotation.findFirstOrThrow({
      where: { id: foreignQuotationId, tenantId: foreignTenantId },
    });
    expect(foreign.status).toBe('draft');
    expect(foreign.approvalState).toBe('required');
    expect(
      await prisma.salesQuotationApprovalOperation.count({
        where: { quotationId: foreignQuotationId },
      }),
    ).toBe(0);
  });

  it.each([
    ['invalid action', { action: 'escalate' }],
    ['non-positive revision number', { revisionNo: 0 }],
    ['empty revision id', { revisionId: '   ' }],
    ['invalid revision hash', { revisionSnapshotHash: '' }],
    ['invalid operation-key hash', { operationKeyHash: '' }],
    ['invalid request hash', { requestHash: '' }],
  ])('DB rejects %s', async (_label, invalidPatch) => {
    const validHash = 'a'.repeat(64);
    await expect(
      prisma.salesQuotationApprovalOperation.create({
        data: {
          id: randomUUID(),
          tenantId,
          quotationId: invariantQuotationId,
          revisionId: `${invariantQuotationId}-r1`,
          revisionNo: 1,
          revisionSnapshotHash: validHash,
          actorUserId: requester.id,
          action: 'request',
          operationKeyHash: validHash,
          requestHash: validHash,
          responseJson: { stable: true },
          auditEventId: randomUUID(),
          ...invalidPatch,
        },
      }),
    ).rejects.toThrow();
  });

  it('DB rejects an approval operation whose tenant differs from its quotation', async () => {
    const validHash = 'b'.repeat(64);
    await expect(
      prisma.salesQuotationApprovalOperation.create({
        data: {
          id: randomUUID(),
          tenantId: foreignTenantId,
          quotationId: invariantQuotationId,
          revisionId: `${invariantQuotationId}-r1`,
          revisionNo: 1,
          revisionSnapshotHash: validHash,
          actorUserId: requester.id,
          action: 'request',
          operationKeyHash: validHash,
          requestHash: validHash,
          responseJson: { stable: true },
          auditEventId: randomUUID(),
        },
      }),
    ).rejects.toThrow();
  });

  it('rolls back quotation state and operation when durable audit fails', async () => {
    const failingAudit = {
      recordEventDurably: jest.fn().mockRejectedValue(new Error('audit unavailable')),
      rememberEvent: jest.fn(),
    } as never as AuditService;
    const service = createService(failingAudit);

    await expect(
      service.requestApproval(
        failingQuotationId,
        approvalRequest(failingQuotationId),
        requester,
        'pg-audit-failure',
      ),
    ).rejects.toThrow('audit unavailable');

    const durable = await prisma.salesQuotation.findFirstOrThrow({
      where: { id: failingQuotationId, tenantId },
    });
    expect(durable.status).toBe('draft');
    expect(durable.approvalState).toBe('required');
    expect(durable.approvalContextJson).toBeNull();
    expect(
      await prisma.salesQuotationApprovalOperation.count({
        where: { tenantId, quotationId: failingQuotationId },
      }),
    ).toBe(0);
  });
});

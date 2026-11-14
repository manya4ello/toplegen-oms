import { RfqsService } from './rfqs.service';

const actor = {
  id: 'user-1',
  login: 'sales@example.com',
  displayName: 'Sales User',
  tenantId: 'tenant-1',
  roles: ['sales'],
} as never;

const captureActor = {
  actorType: 'human' as const,
  actorId: 'user-1',
  actorName: 'Sales User',
  actorRoleCode: 'sales',
};

describe('RfqsService capture retry safety', () => {
  it('does not cache a reviewed RFQ when durable audit fails inside the commit boundary', async () => {
    const prisma = {
      connectionEnabled: true,
      salesRfq: {
        create: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([]),
      },
      task: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      taskEvent: { create: jest.fn().mockResolvedValue({}) },
      handoff: { findFirst: jest.fn().mockResolvedValue(null) },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation(
      async (fn: (tx: typeof prisma) => unknown) => await fn(prisma),
    );
    const capture = {
      receive: jest.fn().mockResolvedValue({
        capture: {
          id: 'capture-audit-failure',
          primaryEntityType: null,
          primaryEntityId: null,
          controlledTaskId: null,
          classificationStatus: 'pending',
          disposition: null,
        },
        reserved: true,
        duplicate: false,
        requiresProcessing: true,
      }),
      linkOperational: jest.fn().mockResolvedValue({}),
      classify: jest.fn().mockResolvedValue({}),
      ensureControlled: jest
        .fn()
        .mockResolvedValue({ controlledTaskId: 'task-1' }),
    };
    const audit = {
      recordEvent: jest.fn().mockResolvedValue(undefined),
      recordEventDurably: jest
        .fn()
        .mockRejectedValue(new Error('durable audit unavailable')),
      rememberEvent: jest.fn(),
    };
    const service = new RfqsService(
      {} as never,
      prisma as never,
      audit as never,
      {} as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      { createHandoff: jest.fn().mockResolvedValue(undefined) } as never,
      capture as never,
    );
    const bucket = Promise.resolve([] as unknown[]);
    (
      service as unknown as { rfqsByTenant: Map<string, Promise<unknown[]>> }
    ).rfqsByTenant.set('tenant-1', bucket);

    await expect(
      service.createManual(
        {
          requesterCompanyName: 'Acme',
          responsibleUserId: actor.id,
          responsibleRoleCode: 'sales',
          responsibleUser: actor.displayName,
          nextAction: 'Review request',
          notes: 'Source evidence',
          lines: [{ requestedText: 'Widget', quantity: 1, uom: 'pcs' }],
        },
        actor,
        {
          sourceType: 'phone',
          sourceChannel: 'phone:manual-intake',
          deduplicationKey: 'audit-failure',
          requestFingerprint: '{"request":"audit-failure"}',
          externalRef: 'audit-failure',
          actor: captureActor,
        },
      ),
    ).rejects.toThrow('durable audit unavailable');
    expect(await bucket).toEqual([]);
    expect(audit.rememberEvent).not.toHaveBeenCalled();
  });

  it('uses responsible user id for handoff when actor and assignee share a display name', async () => {
    const existing = {
      rfq: {
        id: '80000000-0000-0000-0000-000000000001',
        rfqNo: 'RFQ-2026-0001',
        status: 'new',
        requesterCompanyId: null,
        requesterContactId: null,
        requesterCompanyName: 'Acme',
        requesterContactName: null,
        responsibleUser: actor.displayName,
        assignedPurchaser: null,
        receivedAt: '2026-07-12T00:00:00.000Z',
        targetResponseAt: null,
        linesCount: 1,
        dealerCompanyName: null,
        endCustomerCompanyName: null,
        sourceThreadId: null,
        notes: 'Source evidence',
        nextAction: 'Review request',
      },
      lines: [
        {
          id: 'line-1',
          requestedText: 'Widget',
          productId: null,
          productName: null,
          quantity: 1,
          uom: 'pcs',
          targetPrice: null,
          requestedDueDate: null,
        },
      ],
      sourceThread: null,
      sourceCapture: null,
      linkedQuotations: [],
      timeline: [],
    };
    const prisma = {
      connectionEnabled: true,
      task: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      taskEvent: { create: jest.fn().mockResolvedValue({}) },
      handoff: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation(
      async (fn: (tx: typeof prisma) => unknown) => await fn(prisma),
    );
    const capture = {
      receive: jest.fn().mockResolvedValue({
        capture: {
          id: 'capture-retry',
          primaryEntityType: 'rfq',
          primaryEntityId: existing.rfq.id,
          controlledTaskId: null,
          classificationStatus: 'succeeded',
          disposition: null,
        },
        reserved: false,
        duplicate: true,
        requiresProcessing: true,
      }),
      linkOperational: jest.fn().mockResolvedValue({}),
      classify: jest.fn().mockResolvedValue({}),
      ensureControlled: jest
        .fn()
        .mockResolvedValue({ controlledTaskId: 'task-retry' }),
    };
    const auditEvent = { id: 'capture-retry' };
    const audit = {
      recordEvent: jest.fn(),
      recordEventDurably: jest.fn().mockResolvedValue(auditEvent),
      rememberEvent: jest.fn(),
    };
    const handoffs = {
      createHandoff: jest.fn().mockResolvedValue({ id: 'handoff-1' }),
    };
    const service = new RfqsService(
      {} as never,
      prisma as never,
      audit as never,
      {} as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      handoffs as never,
      capture as never,
    );
    (
      service as unknown as { rfqsByTenant: Map<string, Promise<unknown[]>> }
    ).rfqsByTenant.set('tenant-1', Promise.resolve([existing]));

    const result = await service.createManual(
      {
        requesterCompanyName: 'Acme',
        responsibleUserId: '10000000-0000-0000-0000-000000000002',
        responsibleRoleCode: 'sales_manager',
        responsibleUser: 'Other Owner',
        nextAction: 'Review request',
        notes: 'Source evidence',
        lines: [{ requestedText: 'Widget', quantity: 1, uom: 'pcs' }],
      },
      actor,
      {
        sourceType: 'mcp',
        sourceChannel: 'mcp:public-api',
        deduplicationKey: 'retry-existing',
        requestFingerprint: '{"request":"retry-existing"}',
        externalRef: 'retry-existing',
        actor: captureActor,
      },
    );

    expect(result.rfq.id).toBe(existing.rfq.id);
    expect(capture.ensureControlled).toHaveBeenCalledWith(
      'capture-retry',
      expect.any(Object),
      captureActor,
      prisma,
    );
    expect(audit.recordEventDurably).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: existing.rfq.id }),
      'capture-retry',
      prisma,
    );
    expect(audit.rememberEvent).toHaveBeenCalledWith(auditEvent);
    expect(prisma.handoff.findFirst).toHaveBeenCalledWith({
      where: {
        tenantId: 'tenant-1',
        entityType: 'rfq',
        entityId: existing.rfq.id,
        status: 'pending',
        toUserId: '10000000-0000-0000-0000-000000000002',
      },
      select: { id: true },
    });
    expect(handoffs.createHandoff).toHaveBeenCalledWith(
      expect.objectContaining({
        entityId: existing.rfq.id,
        controlledTaskId: 'task-retry',
      }),
      { client: prisma, strict: true },
    );
  });

  it('refreshes a stale RFQ cache when a duplicate capture already links a DB RFQ', async () => {
    const existing = {
      rfq: {
        id: '80000000-0000-0000-0000-000000000099',
        rfqNo: 'RFQ-2026-0099',
        status: 'new',
        requesterCompanyId: null,
        requesterContactId: null,
        requesterCompanyName: 'Acme',
        requesterContactName: null,
        responsibleUser: actor.displayName,
        assignedPurchaser: null,
        receivedAt: '2026-07-12T00:00:00.000Z',
        targetResponseAt: null,
        linesCount: 1,
        dealerCompanyName: null,
        endCustomerCompanyName: null,
        sourceThreadId: null,
        notes: 'Source evidence',
        nextAction: 'Review request',
      },
      lines: [
        {
          id: 'line-99',
          requestedText: 'Widget',
          productId: null,
          productName: null,
          quantity: 1,
          uom: 'pcs',
          targetPrice: null,
          requestedDueDate: null,
        },
      ],
      sourceThread: null,
      sourceCapture: null,
      linkedQuotations: [],
      timeline: [],
    };
    const prisma = {
      connectionEnabled: true,
      task: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      taskEvent: { create: jest.fn().mockResolvedValue({}) },
      handoff: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation(
      async (fn: (tx: typeof prisma) => unknown) => await fn(prisma),
    );
    const capture = {
      receive: jest.fn().mockResolvedValue({
        capture: {
          id: 'capture-stale',
          primaryEntityType: 'rfq',
          primaryEntityId: existing.rfq.id,
          controlledTaskId: 'task-stale',
          classificationStatus: 'succeeded',
          disposition: 'controlled_new',
        },
        reserved: false,
        duplicate: true,
        requiresProcessing: false,
      }),
      linkOperational: jest.fn().mockResolvedValue({}),
      ensureControlled: jest
        .fn()
        .mockResolvedValue({ controlledTaskId: 'task-stale' }),
    };
    const service = new RfqsService(
      {} as never,
      prisma as never,
      {
        recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit-stale' }),
        rememberEvent: jest.fn(),
      } as never,
      {} as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      { createHandoff: jest.fn() } as never,
      capture as never,
    );
    (
      service as unknown as { rfqsByTenant: Map<string, Promise<unknown[]>> }
    ).rfqsByTenant.set('tenant-1', Promise.resolve([]));
    jest
      .spyOn(service as never, 'loadFromPrisma' as never)
      .mockResolvedValue([existing] as never);

    const result = await service.createManual(
      {
        requesterCompanyName: 'Acme',
        responsibleUserId: actor.id,
        responsibleRoleCode: 'sales',
        responsibleUser: actor.displayName,
        nextAction: 'Review request',
        notes: 'Source evidence',
        lines: [{ requestedText: 'Widget', quantity: 1, uom: 'pcs' }],
      },
      actor,
      {
        sourceType: 'mcp',
        sourceChannel: 'mcp:public-api',
        deduplicationKey: 'stale',
        requestFingerprint: '{"request":"stale"}',
        externalRef: 'stale',
        actor: captureActor,
      },
    );

    expect(result.rfq.id).toBe(existing.rfq.id);
  });

  it('retries the atomic RFQ transaction after control failure without caching the rolled-back attempt', async () => {
    const prisma = {
      connectionEnabled: true,
      salesRfq: {
        create: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([]),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation(
      async (fn: (tx: typeof prisma) => unknown) => await fn(prisma),
    );
    const capture = {
      receive: jest.fn().mockResolvedValueOnce({
        capture: {
          id: 'capture-1',
          primaryEntityType: null,
          primaryEntityId: null,
          controlledTaskId: null,
          disposition: null,
        },
        reserved: true,
        duplicate: false,
        requiresProcessing: true,
      }),
      linkOperational: jest.fn().mockResolvedValue({}),
      classify: jest.fn().mockResolvedValue({}),
      ensureControlled: jest
        .fn()
        .mockRejectedValueOnce(new Error('task database unavailable'))
        .mockResolvedValueOnce({ controlledTaskId: 'task-1' }),
    };
    const service = new RfqsService(
      {} as never,
      prisma as never,
      {
        recordEvent: jest.fn().mockResolvedValue(undefined),
        recordEventDurably: jest.fn().mockResolvedValue({ id: 'capture-1' }),
        rememberEvent: jest.fn(),
      } as never,
      {} as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      { createHandoff: jest.fn().mockResolvedValue(undefined) } as never,
      capture as never,
    );
    (
      service as unknown as {
        rfqsByTenant: Map<string, Promise<unknown[]>>;
      }
    ).rfqsByTenant.set('tenant-1', Promise.resolve([]));
    const context = {
      sourceType: 'mcp' as const,
      sourceChannel: 'mcp:public-api',
      deduplicationKey: 'submission-1',
      requestFingerprint: '{"request":"one"}',
      externalRef: 'submission-1',
      actor: captureActor,
    };
    const request = {
      requesterCompanyName: 'Acme',
      lines: [{ requestedText: 'Widget', quantity: 2, uom: 'pcs' }],
    };

    await expect(service.createManual(request, actor, context)).rejects.toThrow(
      'task database unavailable',
    );
    const firstAttemptId = prisma.salesRfq.create.mock.calls[0]?.[0]?.data?.id;
    expect(
      await (
        service as unknown as {
          rfqsByTenant: Map<string, Promise<unknown[]>>;
        }
      ).rfqsByTenant.get('tenant-1'),
    ).toEqual([]);
    capture.receive.mockResolvedValueOnce({
      capture: {
        id: 'capture-1',
        primaryEntityType: null,
        primaryEntityId: null,
        controlledTaskId: null,
        classificationStatus: 'pending',
        disposition: null,
      },
      reserved: false,
      duplicate: true,
      requiresProcessing: true,
    });

    const retry = await service.createManual(request, actor, context);

    expect(retry.rfq.id).not.toBe(firstAttemptId);
    expect(prisma.salesRfq.create).toHaveBeenCalledTimes(2);
    expect(capture.ensureControlled).toHaveBeenCalledTimes(2);
    expect(capture.linkOperational).toHaveBeenCalledWith(
      'capture-1',
      expect.objectContaining({ entityType: 'rfq' }),
      captureActor,
      prisma,
    );
  });

  it('persists reviewed contact, due date and real product UUID and links the controlled task', async () => {
    const prisma = {
      connectionEnabled: true,
      salesRfq: {
        create: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([]),
      },
      task: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      taskEvent: { create: jest.fn().mockResolvedValue({}) },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation(
      async (fn: (tx: typeof prisma) => unknown) => await fn(prisma),
    );
    const capture = {
      receive: jest.fn().mockResolvedValue({
        capture: {
          id: 'capture-2',
          primaryEntityType: null,
          primaryEntityId: null,
          controlledTaskId: null,
          disposition: null,
        },
        reserved: true,
        duplicate: false,
        requiresProcessing: true,
      }),
      linkOperational: jest.fn().mockResolvedValue({}),
      classify: jest.fn().mockResolvedValue({}),
      ensureControlled: jest.fn().mockResolvedValue({
        controlledTaskId: '70000000-0000-0000-0000-000000000001',
      }),
    };
    const service = new RfqsService(
      {} as never,
      prisma as never,
      {
        recordEvent: jest.fn().mockResolvedValue(undefined),
        recordEventDurably: jest.fn().mockResolvedValue({ id: 'capture-2' }),
        rememberEvent: jest.fn(),
      } as never,
      {} as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      { createHandoff: jest.fn().mockResolvedValue(undefined) } as never,
      capture as never,
    );
    (
      service as unknown as {
        rfqsByTenant: Map<string, Promise<unknown[]>>;
      }
    ).rfqsByTenant.set('tenant-1', Promise.resolve([]));
    const targetResponseAt = '2026-07-12T12:00:00.000Z';
    const requesterContactId = '30000000-0000-0000-0000-000000000001';
    const productId = '40000000-0000-0000-0000-000000000001';

    const workspace = await service.createManual(
      {
        requesterCompanyId: '20000000-0000-0000-0000-000000000001',
        requesterContactId,
        requesterCompanyName: 'Acme',
        requesterContactName: 'Jane Buyer',
        responsibleUserId: actor.id,
        responsibleRoleCode: 'sales_manager',
        responsibleUser: actor.displayName,
        targetResponseAt,
        incotermCode: 'CIP',
        incotermPlace: 'Haifa Port, Israel',
        nextAction: 'Wait for technical confirmation',
        waitingPartyType: 'customer',
        waitingPartyName: 'Jane Buyer',
        sourceNotes: undefined,
        notes: 'Phone call notes',
        lines: [
          {
            requestedText: 'Verified widget',
            productId,
            productName: 'Verified Widget',
            quantity: 2,
            uom: 'pcs',
          },
        ],
      } as never,
      actor,
      {
        sourceType: 'phone',
        sourceChannel: 'phone:manual-intake',
        deduplicationKey: 'phone-2',
        requestFingerprint: '{"phone":2}',
        externalRef: 'phone-2',
        actor: captureActor,
      },
    );

    expect(prisma.salesRfq.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        requesterContactId,
        targetResponseAt: new Date(targetResponseAt),
        incotermCode: 'CIP',
        incotermPlace: 'Haifa Port, Israel',
        lines: {
          create: [expect.objectContaining({ productId })],
        },
      }),
    });
    expect(capture.ensureControlled).toHaveBeenCalledWith(
      'capture-2',
      expect.objectContaining({
        assigneeId: actor.id,
        responsibleRoleCode: 'sales_manager',
        dueAt: targetResponseAt,
        waitingPartyType: 'customer',
      }),
      captureActor,
      prisma,
    );
    expect(prisma.task.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          rfqId: expect.any(String),
          dueDate: new Date(targetResponseAt),
          status: 'waiting',
          nextAction: 'Wait for technical confirmation',
        }),
      }),
    );
    expect(workspace.sourceCapture).toEqual({
      id: 'capture-2',
      sourceType: 'phone',
    });
  });
});

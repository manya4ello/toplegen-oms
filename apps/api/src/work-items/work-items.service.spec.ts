/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/require-await */
import { ForbiddenException } from '@nestjs/common';
import { WorkItemsService } from './work-items.service';
import type { AuthUser } from '../auth/auth.types';

const tenantId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';

function actor(oversee = false): AuthUser {
  return {
    id: userId,
    tenantId,
    login: 'manager@example.test',
    displayName: 'Manager',
    roles: oversee ? ['director'] : ['sales_manager'],
    permissions: (oversee
      ? ['tasks.read', 'tasks.oversee']
      : ['tasks.read']) as AuthUser['permissions'],
  };
}

function createHarness() {
  const task = {
    findMany: jest.fn(async () => [
      {
        id: '33333333-3333-4333-8333-333333333333',
        taskNo: 'TASK-001',
        title: 'Clarify RFQ',
        status: 'open',
        priority: 'high',
        dueDate: new Date('2026-07-12T00:00:00.000Z'),
        notes: null,
        assigneeId: userId,
        assigneeName: 'Manager',
        creatorId: userId,
        creatorName: 'Manager',
        completedAt: null,
        createdAt: new Date('2026-07-11T08:00:00.000Z'),
        updatedAt: new Date('2026-07-11T08:00:00.000Z'),
        controlVersion: 1,
        processKey: 'sales',
        responsibleRoleCode: 'sales_manager',
        executorType: 'human',
        executorId: userId,
        executorName: 'Manager',
        nextAction: 'Call customer',
        waitingPartyType: null,
        waitingPartyId: null,
        waitingPartyName: null,
        waitingReason: null,
        sourceType: 'phone',
        sourceId: null,
        sourceLabel: 'Incoming call',
        exceptionReason: null,
        staleAt: null,
        activatedAt: new Date('2026-07-11T08:00:00.000Z'),
        rfqId: null,
        rfqNo: null,
        quotationId: null,
        quotationNo: null,
        salesOrderId: null,
        salesOrderNo: null,
        purchaseOrderId: null,
        purchaseOrderNo: null,
        shipmentId: null,
        shipmentNo: null,
        companyId: null,
        companyName: null,
        claimId: null,
        claimNo: null,
        alerts: [{ id: '44444444-4444-4444-8444-444444444444' }],
      },
    ]),
    count: jest.fn(async () => 1),
  };
  const prisma = {
    task,
    captureRecord: {
      findMany: jest.fn(async () => [
        {
          primaryEntityId: '55555555-5555-4555-8555-555555555555',
          controlledTaskId: '33333333-3333-4333-8333-333333333333',
        },
      ]),
    },
    $transaction: jest.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  const service = new WorkItemsService(
    prisma as never,
    { getTenantId: () => tenantId } as never,
  );
  return { service, task };
}

describe('WorkItemsService controlled-work read model', () => {
  it('reads the authoritative Task table with tenant scope and pagination', async () => {
    const { service, task } = createHarness();

    const result = await service.getWorkItems(actor(false), {
      limit: 25,
      offset: 0,
      status: ['open'],
    } as never);

    expect(task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId,
          OR: expect.arrayContaining([
            { assigneeId: userId },
            { creatorId: userId },
          ]),
        }),
        take: 25,
        skip: 0,
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        total: 1,
        limit: 25,
        offset: 0,
        items: [
          expect.objectContaining({
            taskNo: 'TASK-001',
            nextAction: 'Call customer',
            responsibleRoleCode: 'sales_manager',
            isException: true,
            openAlertCount: 1,
            sourceThreadId: '55555555-5555-4555-8555-555555555555',
          }),
        ],
      }),
    );
  });

  it('lets an overseer query all work without silently applying a personal scope', async () => {
    const { service, task } = createHarness();

    await service.getWorkItems(actor(true), {
      limit: 50,
      offset: 0,
      scope: 'all',
    } as never);

    const call = task.findMany.mock.calls[0]?.[0] as {
      where: Record<string, unknown>;
    };
    expect(call.where).toEqual(expect.objectContaining({ tenantId }));
    expect(call.where).not.toHaveProperty('OR');
  });

  it('refuses all-work scope to a user without tasks.oversee instead of quietly narrowing it to personal work', async () => {
    const { service, task } = createHarness();

    await expect(
      service.getWorkItems(actor(false), { limit: 50, offset: 0, scope: 'all' } as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(task.findMany).not.toHaveBeenCalled();
    expect(task.count).not.toHaveBeenCalled();
  });

  it('treats an open alert as an exception and applies an exclusive next-day due boundary', async () => {
    const { service, task } = createHarness();

    await service.getWorkItems(actor(false), {
      limit: 25,
      offset: 0,
      exception: true,
      dueTo: '2026-07-11',
    } as never);

    const findCall = task.findMany.mock.calls[0]?.[0] as {
      where: Record<string, unknown>;
      orderBy: Array<Record<string, unknown>>;
    };
    expect(findCall.where).toEqual(
      expect.objectContaining({
        dueDate: { lt: new Date('2026-07-12T00:00:00.000Z') },
        AND: expect.arrayContaining([
          {
            OR: [
              { exceptionReason: { not: null } },
              { alerts: { some: { status: 'open' } } },
            ],
          },
        ]),
      }),
    );
    expect(findCall.orderBy).toEqual(expect.arrayContaining([{ id: 'asc' }]));

    // count() order: page total, summary total, open, waiting, overdue,
    // stale, exceptions, uncontrolled (BUG-190 added the summary total).
    const exceptionSummaryCall = task.count.mock.calls[6]?.[0];
    expect(exceptionSummaryCall).toEqual({
      where: expect.objectContaining({
        AND: expect.arrayContaining([
          {
            OR: [
              { exceptionReason: { not: null } },
              { alerts: { some: { status: 'open' } } },
            ],
          },
        ]),
      }),
    });
  });

  it('excludes both explicit exceptions and open alerts when requested', async () => {
    const { service, task } = createHarness();

    await service.getWorkItems(actor(false), {
      limit: 25,
      offset: 0,
      exception: false,
    } as never);

    const call = task.findMany.mock.calls[0]?.[0] as {
      where: { AND?: unknown[] };
    };
    expect(call.where.AND).toEqual(
      expect.arrayContaining([
        {
          exceptionReason: null,
          alerts: { none: { status: 'open' } },
        },
      ]),
    );
  });
});

describe('BUG-190 a filter must not redefine its own denominator', () => {
  // count() order: [0] page total (filtered), [1] summary total, [2] open,
  // [3] waiting, [4] overdue, [5] stale, [6] exceptions, [7] uncontrolled.
  const SUMMARY_TOTAL = 1;
  const OPEN = 2;
  const EXCEPTIONS = 6;

  function whereOf(task: { count: jest.Mock }, index: number): string {
    return JSON.stringify(task.count.mock.calls[index]![0].where);
  }

  it('keeps the summary on the whole queue while the rows follow Exceptions only', async () => {
    const { service, task } = createHarness();

    await service.getWorkItems(actor(true), {
      scope: 'all',
      limit: 25,
      offset: 0,
      exception: true,
    } as never);

    // The listed rows are the exception subset.
    expect(
      JSON.stringify(task.findMany.mock.calls[0]![0].where),
    ).toContain('exceptionReason');
    // The counters they are read against are not, so Open work stays the
    // full queue and Exceptions stays a genuine subset of it.
    expect(whereOf(task, SUMMARY_TOTAL)).not.toContain('exceptionReason');
    expect(whereOf(task, OPEN)).not.toContain('exceptionReason');
    // The exceptions counter still counts exceptions.
    expect(whereOf(task, EXCEPTIONS)).toContain('exceptionReason');
  });

  it('keeps every other filter scoping the summary', async () => {
    const { service, task } = createHarness();

    await service.getWorkItems(actor(true), {
      scope: 'all',
      limit: 25,
      offset: 0,
      processKey: 'inbox',
      exception: true,
    } as never);

    expect(whereOf(task, SUMMARY_TOTAL)).toContain('inbox');
  });

  it('does not let a stale filter zero out its own stale counter either', async () => {
    const { service, task } = createHarness();

    await service.getWorkItems(actor(true), {
      scope: 'all',
      limit: 25,
      offset: 0,
      stale: true,
    } as never);

    expect(JSON.stringify(task.findMany.mock.calls[0]![0].where)).toContain(
      'staleAt',
    );
    expect(whereOf(task, SUMMARY_TOTAL)).not.toContain('staleAt');
  });
});

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/require-await */
import type { AuthUser } from '../auth/auth.types';
import { TasksService } from './tasks.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ACTOR_ID = '55555555-5555-4555-8555-555555555555';
const TASK_ID = '33333333-3333-4333-8333-333333333333';
const RESPONSE_ID = '44444444-4444-4444-8444-444444444444';

function actor(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: ACTOR_ID,
    tenantId: TENANT_ID,
    login: 'buyer@example.test',
    displayName: 'Buyer',
    roles: ['procurement_manager'],
    permissions: ['tasks.read', 'tasks.write'],
    ...overrides,
  };
}

function waitingTask() {
  return {
    id: TASK_ID,
    tenantId: TENANT_ID,
    taskSeq: 1,
    taskNo: 'TASK-001',
    title: 'Resolve supplier offer extraction failure',
    status: 'waiting',
    priority: 'high',
    dueDate: null,
    notes: 'Provider unavailable',
    assigneeId: ACTOR_ID,
    assigneeName: 'Buyer',
    creatorId: ACTOR_ID,
    creatorName: 'Buyer',
    completedAt: null,
    controlVersion: 1,
    processKey: 'procurement_supplier_response',
    responsibleRoleCode: 'procurement_manager',
    executorType: 'human',
    executorId: ACTOR_ID,
    executorName: 'Buyer',
    nextAction: 'Retry supplier offer extraction',
    waitingPartyType: 'system',
    waitingPartyId: null,
    waitingPartyName: 'AI provider',
    waitingReason: 'Provider unavailable',
    sourceType: 'email',
    sourceId: RESPONSE_ID,
    sourceLabel: 'Supplier offer',
    exceptionReason: 'Provider unavailable',
    staleAt: null,
    activatedAt: new Date('2026-07-12T00:00:00.000Z'),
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
    createdAt: new Date('2026-07-12T00:00:00.000Z'),
    updatedAt: new Date('2026-07-12T00:00:00.000Z'),
  };
}

describe('TasksService.resolveControlledSourceTask', () => {
  it('lets a permitted source workflow initiator resume and complete another owners waiting task', async () => {
    let current = waitingTask();
    const events: Array<Record<string, unknown>> = [];
    const tx = {
      $executeRaw: jest.fn(async () => 1),
      task: {
        findFirst: jest.fn(async () => current),
        findFirstOrThrow: jest.fn(async () => current),
        updateMany: jest.fn(
          async ({ data }: { data: Record<string, unknown> }) => {
            current = { ...current, ...data } as typeof current;
            return { count: 1 };
          },
        ),
      },
      taskEvent: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          events.push(data);
          return data;
        }),
      },
    };
    const cancelPendingForEntity = jest.fn(async () => undefined);
    const recordEventDurably = jest.fn(async () => ({ id: 'audit' }));
    const service = new TasksService(
      {} as never,
      { getTenantId: () => TENANT_ID } as never,
      { recordEventDurably } as never,
      { cancelPendingForEntity } as never,
    );

    const initiator = actor({
      id: OTHER_ACTOR_ID,
      login: 'second-buyer@example.test',
      displayName: 'Second Buyer',
    });
    const result = await service.resolveControlledSourceTask(
      {
        sourceType: 'email',
        sourceId: RESPONSE_ID,
        resolution: 'supplier_offer_parsed',
      },
      initiator,
      tx as never,
    );

    expect(result.task?.status).toBe('done');
    expect(result.audits).toHaveLength(2);
    expect(tx.task.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({ status: 'waiting' }),
        data: expect.objectContaining({
          status: 'in_progress',
          waitingReason: null,
        }),
      }),
    );
    expect(tx.task.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({ status: 'in_progress' }),
        data: expect.objectContaining({ status: 'done' }),
      }),
    );
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      eventType: 'status_changed',
      detailJson: expect.objectContaining({
        previousStatus: 'waiting',
        status: 'in_progress',
        transition: 'resumed',
      }),
    });
    expect(events[1]).toMatchObject({
      eventType: 'status_changed',
      detailJson: expect.objectContaining({
        previousStatus: 'in_progress',
        status: 'done',
      }),
    });
    expect(recordEventDurably).toHaveBeenCalledTimes(2);
    expect(recordEventDurably).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        actorUserId: OTHER_ACTOR_ID,
        actorLogin: 'second-buyer@example.test',
        action: 'task.status_changed',
        entityType: 'Task',
        entityId: TASK_ID,
        entityLabel: 'TASK-001',
        detail: expect.objectContaining({
          previousStatus: 'waiting',
          status: 'in_progress',
          transition: 'resumed',
        }),
      }),
      expect.any(String),
      tx,
    );
    expect(recordEventDurably).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        action: 'task.status_changed',
        entityType: 'Task',
        entityId: TASK_ID,
        detail: expect.objectContaining({
          previousStatus: 'in_progress',
          status: 'done',
        }),
      }),
      expect.any(String),
      tx,
    );
    expect(cancelPendingForEntity).toHaveBeenCalledWith('task', TASK_ID, tx);
  });

  it('stops before completion and handoff cleanup when durable resume audit fails', async () => {
    const current = waitingTask();
    const updateMany = jest.fn(async () => ({ count: 1 }));
    const tx = {
      $executeRaw: jest.fn(async () => 1),
      task: {
        findFirst: jest.fn(async () => current),
        findFirstOrThrow: jest.fn(async () => ({
          ...current,
          status: 'in_progress',
          waitingPartyType: null,
          waitingPartyName: null,
          waitingReason: null,
        })),
        updateMany,
      },
      taskEvent: { create: jest.fn(async () => ({})) },
    };
    const cancelPendingForEntity = jest.fn(async () => undefined);
    const service = new TasksService(
      {} as never,
      { getTenantId: () => TENANT_ID } as never,
      {
        recordEventDurably: jest.fn(async () => {
          throw new Error('audit unavailable');
        }),
      } as never,
      { cancelPendingForEntity } as never,
    );

    await expect(
      service.resolveControlledSourceTask(
        {
          sourceType: 'email',
          sourceId: RESPONSE_ID,
          resolution: 'supplier_offer_parsed',
        },
        actor(),
        tx as never,
      ),
    ).rejects.toThrow('audit unavailable');
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(cancelPendingForEntity).not.toHaveBeenCalled();
  });
});

describe('TasksService.cancelFalsePositiveCaptureTask', () => {
  function serviceWithTask(taskOverrides: Record<string, unknown> = {}) {
    const task = {
      ...waitingTask(),
      status: 'open',
      creatorId: null,
      creatorName: 'Toplegen',
      processKey: 'inbox',
      sourceType: 'email',
      sourceId: RESPONSE_ID,
      ...taskOverrides,
    };
    const tx = {
      $executeRaw: jest.fn(async () => 1),
      task: {
        findFirst: jest.fn(async () => task),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      taskEvent: {
        findMany: jest.fn(async () => [
          { eventType: 'created', actorType: 'system' },
        ]),
        create: jest.fn(async () => ({})),
      },
      handoff: { findMany: jest.fn(async () => []) },
    };
    const cancelPendingForEntity = jest.fn(async () => 0);
    const service = new TasksService(
      {} as never,
      { getTenantId: () => TENANT_ID } as never,
      {} as never,
      { cancelPendingForEntity } as never,
    );
    return { service, tx, cancelPendingForEntity };
  }

  it('cancels an untouched automatic Inbox task and its pending handoff', async () => {
    const { service, tx, cancelPendingForEntity } = serviceWithTask();

    await expect(
      service.cancelFalsePositiveCaptureTask(
        {
          taskId: TASK_ID,
          captureId: 'capture-1',
          durableSourceId: RESPONSE_ID,
        },
        actor(),
        tx as never,
      ),
    ).resolves.toEqual({
      status: 'canceled',
      taskId: TASK_ID,
      reasonCode: 'false_positive_inbox_capture',
      canceledHandoffIds: [],
    });
    expect(tx.task.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'canceled' }) }),
    );
    expect(cancelPendingForEntity).toHaveBeenCalledWith('task', TASK_ID, tx);
  });

  it.each([
    ['human edit', {}, [{ eventType: 'updated', actorType: 'human' }], [], 'task_human_modified'],
    ['business link', { rfqId: 'rfq-1' }, [{ eventType: 'created', actorType: 'system' }], [], 'task_business_linked'],
    ['non Inbox provenance', { processKey: 'procurement' }, [{ eventType: 'created', actorType: 'system' }], [], 'task_non_inbox_source'],
    ['accepted handoff', {}, [{ eventType: 'created', actorType: 'system' }], [{ id: 'handoff-1', status: 'accepted' }], 'task_protected_handoff'],
  ])(
    'protects %s without changing the task',
    async (_label, taskOverrides, events, handoffs, reasonCode) => {
      const { service, tx, cancelPendingForEntity } = serviceWithTask(taskOverrides);
      tx.taskEvent.findMany.mockResolvedValueOnce(events);
      tx.handoff.findMany.mockResolvedValueOnce(handoffs);

      await expect(
        service.cancelFalsePositiveCaptureTask(
          {
            taskId: TASK_ID,
            captureId: 'capture-1',
            durableSourceId: RESPONSE_ID,
          },
          actor(),
          tx as never,
        ),
      ).resolves.toEqual({
        status: 'protected',
        taskId: TASK_ID,
        reasonCode,
        canceledHandoffIds: [],
      });
      expect(tx.task.updateMany).not.toHaveBeenCalled();
      expect(cancelPendingForEntity).not.toHaveBeenCalled();
    },
  );
});

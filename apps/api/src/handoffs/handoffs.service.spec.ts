/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/require-await */
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { HandoffsService } from './handoffs.service';
import type { AuthUser } from '../auth/auth.types';

const tenantId = '11111111-1111-4111-8111-111111111111';
const taskId = '22222222-2222-4222-8222-222222222222';
const recipientId = '33333333-3333-4333-8333-333333333333';

function actor(): AuthUser {
  return {
    id: recipientId,
    tenantId,
    login: 'buyer@example.test',
    displayName: 'Buyer',
    roles: ['purchaser'],
    permissions: ['tasks.read', 'tasks.write'],
  };
}

function handoffRow(overrides: Record<string, unknown> = {}) {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    tenantId,
    entityType: 'task',
    entityId: taskId,
    entityLabel: 'TASK-001',
    fromUserId: '55555555-5555-4555-8555-555555555555',
    fromUserName: 'Owner',
    fromRoleCode: 'director',
    toUserId: recipientId,
    toUserName: 'Buyer',
    toRoleCode: 'purchaser',
    controlledTaskId: taskId,
    status: 'pending',
    slaHours: 24,
    dueAt: new Date('2026-07-12T08:00:00.000Z'),
    reason: 'Task reassignment',
    escalationReason: null,
    createdAt: new Date('2026-07-11T08:00:00.000Z'),
    acceptedAt: null,
    acceptedByUserId: null,
    acceptedByUserName: null,
    escalatedAt: null,
    canceledAt: null,
    updatedAt: new Date('2026-07-11T08:00:00.000Z'),
    ...overrides,
  };
}

function createHarness(row = handoffRow()) {
  const tx = {
    authUser: {
      findFirst: jest.fn(async () => ({
        id: recipientId,
        displayName: 'Buyer',
      })),
      findMany: jest.fn(async () => [
        { id: recipientId, displayName: 'Buyer' },
      ]),
    },
    handoff: {
      updateMany: jest.fn(async () => ({ count: 1 })),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...row,
        ...data,
      })),
      findFirstOrThrow: jest.fn(async () => ({
        ...row,
        status: 'accepted',
        acceptedAt: new Date('2026-07-11T09:00:00.000Z'),
        acceptedByUserId: recipientId,
        acceptedByUserName: 'Buyer',
      })),
    },
    taskEvent: {
      create: jest.fn(async () => ({})),
      createMany: jest.fn(async () => ({ count: 0 })),
    },
  };
  const prisma = {
    connectionEnabled: true,
    authUser: tx.authUser,
    handoff: {
      ...tx.handoff,
      findFirst: jest.fn(async () => row),
      findMany: jest.fn(async () => []),
    },
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const audit = { recordEvent: jest.fn(async () => ({})) };
  const service = new HandoffsService(
    prisma as never,
    {
      getTenantId: () => tenantId,
      runUnscoped: (fn: () => unknown) => fn(),
    } as never,
    audit as never,
  );
  return { service, prisma, tx, audit };
}

describe('HandoffsService controlled-work transitions', () => {
  it('does not touch Prisma when the database-backed handoff store is offline', async () => {
    const { service, prisma } = createHarness();
    prisma.connectionEnabled = false;

    await expect(
      service.createHandoff({
        entityType: 'rfq',
        entityId: 'rfq-offline',
        fromUserName: 'Owner',
        toUserName: 'Buyer',
      }),
    ).resolves.toBeNull();
    expect(prisma.authUser.findMany).not.toHaveBeenCalled();
    expect(prisma.handoff.updateMany).not.toHaveBeenCalled();
  });

  it('persists roles, SLA deadline, reason, and task history in the same client transaction', async () => {
    const { service, tx } = createHarness();

    await service.createHandoff(
      {
        entityType: 'task',
        entityId: taskId,
        entityLabel: 'TASK-001',
        controlledTaskId: taskId,
        fromUserId: '55555555-5555-4555-8555-555555555555',
        fromUserName: 'Owner',
        fromRoleCode: 'director',
        toUserName: 'Buyer',
        toRoleCode: 'purchaser',
        slaHours: 8,
        reason: 'Task reassignment',
      },
      { client: tx as never, strict: true },
    );

    expect(tx.handoff.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          controlledTaskId: taskId,
          fromRoleCode: 'director',
          toRoleCode: 'purchaser',
          reason: 'Task reassignment',
          dueAt: expect.any(Date),
          pendingKey: 'pending',
        }),
      }),
    );
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ taskId, eventType: 'handoff_created' }),
      }),
    );
  });

  it('binds an explicit recipient id to the active tenant user and persists the canonical name', async () => {
    const { service, tx } = createHarness();

    await service.createHandoff(
      {
        entityType: 'task',
        entityId: taskId,
        fromUserName: 'Owner',
        toUserId: recipientId,
        toUserName: 'Outdated display name',
      },
      { client: tx as never, strict: true },
    );

    expect(tx.authUser.findFirst).toHaveBeenCalledWith({
      where: { id: recipientId, tenantId, isActive: true },
      select: { id: true, displayName: true },
    });
    expect(tx.handoff.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          toUserId: recipientId,
          toUserName: 'Buyer',
        }),
      }),
    );
  });

  it('rejects an explicit recipient id that is not an active user in the tenant', async () => {
    const { service, tx } = createHarness();
    tx.authUser.findFirst.mockResolvedValueOnce(null);

    await expect(
      service.createHandoff(
        {
          entityType: 'task',
          entityId: taskId,
          fromUserName: 'Owner',
          toUserId: recipientId,
          toUserName: 'Buyer',
        },
        { client: tx as never, strict: true },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts only once and records recipient identity in task history and generic audit', async () => {
    const { service, tx, audit } = createHarness();

    const result = await service.acceptHandoff(handoffRow().id, actor());

    expect(result.status).toBe('accepted');
    expect(tx.handoff.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId, status: 'pending' }),
        data: expect.objectContaining({
          acceptedByUserId: recipientId,
          acceptedByUserName: 'Buyer',
          pendingKey: null,
        }),
      }),
    );
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'handoff_accepted',
          taskId,
        }),
      }),
    );
    expect(audit.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'handoff.accepted' }),
    );
  });

  it('rejects acceptance when the pending row was concurrently consumed', async () => {
    const { service, tx } = createHarness();
    tx.handoff.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.acceptHandoff(handoffRow().id, actor()),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('does not authorize a same-named actor when the handoff is bound to another user id', async () => {
    const { service } = createHarness(
      handoffRow({
        toUserId: '66666666-6666-4666-8666-666666666666',
        toUserName: 'Buyer',
      }),
    );

    await expect(
      service.acceptHandoff(handoffRow().id, actor()),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects legacy name-only acceptance when the display name is not unique', async () => {
    const { service, tx } = createHarness(
      handoffRow({ toUserId: null, toUserName: 'Buyer' }),
    );
    tx.authUser.findMany.mockResolvedValueOnce([
      { id: recipientId, displayName: 'Buyer' },
      {
        id: '77777777-7777-4777-8777-777777777777',
        displayName: 'Buyer',
      },
    ]);

    await expect(
      service.acceptHandoff(handoffRow().id, actor()),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('keeps uniquely resolved legacy name-only handoffs acceptable', async () => {
    const { service, tx } = createHarness(
      handoffRow({ toUserId: null, toUserName: 'Buyer' }),
    );

    await expect(
      service.acceptHandoff(handoffRow().id, actor()),
    ).resolves.toEqual(expect.objectContaining({ status: 'accepted' }));
    expect(tx.handoff.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ toUserId: recipientId }),
      }),
    );
  });

  it('does not expose ambiguous legacy name-only handoffs in the personal workspace', async () => {
    const { service, prisma, tx } = createHarness();
    tx.authUser.findMany.mockResolvedValueOnce([
      { id: recipientId, displayName: 'Buyer' },
      {
        id: '77777777-7777-4777-8777-777777777777',
        displayName: 'Buyer',
      },
    ]);

    await service.getMyWorkspace(actor());

    expect(prisma.handoff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ toUserId: recipientId }],
        }),
      }),
    );
  });

  it('creates escalation history only for handoffs actually transitioned by this cron run', async () => {
    const first = handoffRow({
      id: '88888888-8888-4888-8888-888888888888',
      dueAt: new Date('2026-07-10T08:00:00.000Z'),
    });
    const second = handoffRow({
      id: '99999999-9999-4999-8999-999999999999',
      dueAt: new Date('2026-07-10T09:00:00.000Z'),
    });
    const { service, prisma, tx } = createHarness(first);
    prisma.handoff.findMany.mockResolvedValueOnce([first, second]);
    tx.handoff.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });

    await service.escalateOverdueHandoffs();

    expect(tx.handoff.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.handoff.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ pendingKey: null }),
      }),
    );
    expect(tx.taskEvent.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          taskId,
          detailJson: expect.objectContaining({ handoffId: second.id }),
        }),
      ],
    });
  });
});

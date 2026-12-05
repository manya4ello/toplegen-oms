/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/require-await */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { TasksService } from './tasks.service';
import { toTaskItem } from './task-mapper';
import type { AuthUser } from '../auth/auth.types';

const tenantId = '11111111-1111-4111-8111-111111111111';
const actorId = '22222222-2222-4222-8222-222222222222';
const assigneeId = '33333333-3333-4333-8333-333333333333';

function actor(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: actorId,
    tenantId,
    login: 'owner@example.test',
    displayName: 'Owner',
    roles: ['director'],
    permissions: [
      'tasks.read',
      'tasks.write',
      'tasks.oversee',
    ] as AuthUser['permissions'],
    ...overrides,
  };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    tenantId,
    taskSeq: 1,
    taskNo: 'TASK-001',
    title: 'Prepare supplier request',
    status: 'open',
    priority: 'normal',
    dueDate: null,
    notes: null,
    assigneeId,
    assigneeName: 'Buyer',
    creatorId: actorId,
    creatorName: 'Owner',
    completedAt: null,
    createdAt: new Date('2026-07-11T08:00:00.000Z'),
    updatedAt: new Date('2026-07-11T08:00:00.000Z'),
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
    controlVersion: 1,
    processKey: 'procurement',
    responsibleRoleCode: 'purchaser',
    executorType: 'human',
    executorId: assigneeId,
    executorName: 'Buyer',
    nextAction: 'Send normalized inquiry',
    waitingPartyType: null,
    waitingPartyId: null,
    waitingPartyName: null,
    waitingReason: null,
    sourceType: 'manual',
    sourceId: null,
    sourceLabel: 'Phone call',
    exceptionReason: null,
    staleAt: null,
    activatedAt: new Date('2026-07-11T08:00:00.000Z'),
    ...overrides,
  };
}

function createHarness(existing = row()) {
  let current = { ...existing };
  const tx = {
    $executeRaw: jest.fn(async () => 1),
    task: {
      findFirst: jest.fn(async (args?: { select?: { taskSeq?: boolean } }) =>
        args?.select?.taskSeq ? { taskSeq: current.taskSeq } : null,
      ),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        current = { ...current, ...data };
        return current;
      }),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        current = {
          ...current,
          ...data,
          updatedAt: new Date('2026-07-11T09:00:00.000Z'),
        };
        return current;
      }),
      updateMany: jest.fn(
        async ({ data }: { data: Record<string, unknown> }) => {
          current = {
            ...current,
            ...data,
            updatedAt: new Date('2026-07-11T09:00:00.000Z'),
          };
          return { count: 1 };
        },
      ),
      findFirstOrThrow: jest.fn(async () => current),
    },
    taskEvent: { create: jest.fn(async () => ({})) },
    handoff: {
      updateMany: jest.fn(async () => ({ count: 0 })),
      create: jest.fn(async () => ({})),
    },
    authUser: {
      findFirst: jest.fn(async () => ({
        id: assigneeId,
        displayName: 'Buyer',
        rolesJson: ['purchaser'],
      })),
      findMany: jest.fn(async () => [
        {
          id: assigneeId,
          tenantId,
          login: 'buyer@example.test',
          email: 'buyer@example.test',
          displayName: 'Buyer',
          rolesJson: ['purchaser'],
          permissionsJson: ['tasks.read', 'tasks.write'],
          isActive: true,
          lastLoginAt: null,
          inviteToken: null,
        },
      ]),
    },
  };
  const prisma = {
    task: {
      findFirst: jest.fn(async () => current),
      findMany: jest.fn(async () => [current]),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        current = { ...current, ...data };
        return current;
      }),
    },
    authUser: tx.authUser,
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const audit = { recordEvent: jest.fn(async () => ({})) };
  const handoffs = {
    createHandoff: jest.fn(async () => null),
    cancelPendingForEntity: jest.fn(async () => 0),
  };
  const service = new TasksService(
    prisma as never,
    { getTenantId: () => tenantId } as never,
    audit as never,
    handoffs as never,
  );
  return { service, prisma, tx, audit, handoffs, getCurrent: () => current };
}

describe('TasksService controlled-work contract', () => {
  const qualityStart = { action: 'start' as const, sourceKind: 'software_defect' as const, reference: 'DEF-14',
    containment: 'Restored previous parser', customerImpact: 'Two reports required correction' };
  const qualityPlan = { action: 'plan' as const, revision: 1, cause: 'Missing unit constraint', similarCases: 'Three reports checked',
    measure: 'Added a validation rule', criterion: 'No incorrect units across the next ten reports', dueDate: '2099-07-20' };

  it('keeps the corrective action open until the recorded criterion is verified, including two repeat checks', async () => {
    const { service, tx, getCurrent } = createHarness();
    const id = getCurrent().id;
    await service.updateTask(id, { correctiveAction: qualityStart }, actor());
    for (const status of ['done', 'canceled'] as const) {
      await expect(service.updateTask(id, { status }, actor())).rejects.toBeInstanceOf(ConflictException);
    }
    await service.updateTask(id, { correctiveAction: qualityPlan }, actor());
    await expect(service.updateTask(id, { dueDate: null }, actor())).rejects.toBeInstanceOf(ConflictException);
    const verify = { action: 'verify' as const, outcome: 'insufficient' as const, revision: 2, observation: 'Three reports correct', sourceReviewed: true };
    await expect(service.updateTask(id, { correctiveAction: verify }, actor())).rejects.toBeInstanceOf(BadRequestException);
    expect((await service.updateTask(id, { correctiveAction: { ...verify, nextDueDate: '2099-07-21' } }, actor())).status).toBe('in_progress');
    await expect(service.updateTask(id, { correctiveAction: { ...verify, nextDueDate: '2099-07-21' } }, actor())).rejects.toBeInstanceOf(ConflictException);
    const failed = await service.updateTask(id, { correctiveAction: { ...verify, revision: 3, outcome: 'ineffective', observation: 'One error repeated', nextDueDate: '2099-07-22' } }, actor());
    expect(failed.correctiveAction?.phase).toBe('rework');
    await expect(service.updateTask(id, { correctiveAction: { ...verify, revision: 4, outcome: 'effective' } }, actor())).rejects.toBeInstanceOf(ConflictException);
    await service.updateTask(id, { correctiveAction: { ...qualityPlan, revision: 4, measure: 'Corrected alternate input validator' } }, actor());
    const done = await service.updateTask(id, { correctiveAction: { ...verify, revision: 5, outcome: 'effective', observation: 'Ten dated reports passed. Evidence RUN-17.' } }, actor());
    expect(done).toMatchObject({ status: 'done', correctiveAction: { phase: 'closed', review: { actorId, outcome: 'effective' } } });
    expect(tx.taskEvent.create).toHaveBeenCalledTimes(6);
    await expect(service.updateTask(id, { status: 'open' }, actor())).rejects.toBeInstanceOf(ConflictException);
  });

  it('closes a motivated assessment without requiring a cause or a verification plan', async () => {
    const { service, getCurrent } = createHarness();
    const task = await service.createTask({ title: 'Review one observation', assigneeId, responsibleRoleCode: 'purchaser',
      nextAction: 'Assess impact', correctiveAction: qualityStart }, actor());
    expect(task.correctiveAction?.phase).toBe('assessment');
    const close = { action: 'not_required' as const, revision: 1, rationale: 'Confirmed isolated duplicate alert' };
    await expect(service.updateTask(getCurrent().id, { correctiveAction: close }, actor())).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.updateTask(getCurrent().id, { correctiveAction: { ...close, sourceReviewed: true } }, actor({ permissions: ['tasks.write'] }))).rejects.toBeInstanceOf(ForbiddenException);
    const done = await service.updateTask(getCurrent().id, { correctiveAction: { ...close, sourceReviewed: true } }, actor());
    expect(done).toMatchObject({ status: 'done', correctiveAction: { rationale: 'Confirmed isolated duplicate alert' } });
  });

  it('enforces source read authority and excludes system-owned tasks', async () => {
    const { service, getCurrent } = createHarness();
    await expect(service.updateTask(getCurrent().id, { correctiveAction: { ...qualityStart, sourceKind: 'claim' } }, actor())).rejects.toBeInstanceOf(ForbiddenException);
    const system = createHarness(row({ sourceType: 'system_alert', sourceId: 'controlled-alert' }));
    await expect(system.service.updateTask(system.getCurrent().id, { correctiveAction: qualityStart }, actor())).rejects.toBeInstanceOf(BadRequestException);
    for (const link of [{ claimId: actorId }, { claimNo: 'UNVERIFIED' }]) {
      await expect(service.createTask({ title: 'Audit', assigneeId, responsibleRoleCode: 'purchaser', nextAction: 'Assess', correctiveAction: qualityStart, ...link }, actor())).rejects.toBeInstanceOf(BadRequestException);
    }
  });
  it('keeps a date-only deadline due today until the next UTC day', () => {
    const now = new Date('2026-07-11T18:00:00.000Z');

    expect(
      toTaskItem(row({ dueDate: new Date('2026-07-11T00:00:00.000Z') }), now)
        .isOverdue,
    ).toBe(false);
    expect(
      toTaskItem(row({ dueDate: new Date('2026-07-10T00:00:00.000Z') }), now)
        .isOverdue,
    ).toBe(true);
  });
  it('requires responsibility and a next action for every new controlled task', async () => {
    const { service } = createHarness();

    await expect(
      service.createTask(
        {
          title: 'Prepare supplier request',
          assigneeId,
        } as never,
        actor(),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('persists stable responsibility separately from executor identity', async () => {
    const { service, tx, handoffs } = createHarness();

    await service.createTask(
      {
        title: 'Prepare supplier request',
        assigneeId,
        responsibleRoleCode: 'purchaser',
        executorType: 'human',
        executorId: assigneeId,
        executorName: 'Buyer',
        nextAction: 'Send normalized inquiry',
        processKey: 'procurement',
        sourceType: 'manual',
      } as never,
      actor(),
    );

    expect(tx.task.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          controlVersion: 1,
          responsibleRoleCode: 'purchaser',
          executorType: 'human',
          nextAction: 'Send normalized inquiry',
          sourceType: 'manual',
        }),
      }),
    );
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ eventType: 'created' }),
      }),
    );
    expect(handoffs.createHandoff).toHaveBeenCalledWith(
      expect.objectContaining({ toUserId: assigneeId }),
      expect.objectContaining({ client: tx, strict: true }),
    );
  });

  it('allocates task numbers by numeric tenant sequence past TASK-999', async () => {
    const { service, tx } = createHarness(
      row({ taskSeq: 999, taskNo: 'TASK-999' }),
    );

    await service.createTask(
      {
        title: 'Prepare supplier request',
        assigneeId,
        responsibleRoleCode: 'purchaser',
        nextAction: 'Send normalized inquiry',
      } as never,
      actor(),
    );

    expect(tx.task.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ taskSeq: 1000, taskNo: 'TASK-1000' }),
      }),
    );
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['priority', { priority: 'urgent' }],
    ['executorType', { executorType: 'robot' }],
    ['sourceType', { sourceType: 'legacy' }],
    ['sourceType', { sourceType: 'system_alert' }],
  ])(
    'rejects invalid or reserved public-create %s values',
    async (_field, invalid) => {
      const { service } = createHarness();

      await expect(
        service.createTask(
          {
            title: 'Prepare supplier request',
            assigneeId,
            responsibleRoleCode: 'purchaser',
            nextAction: 'Send normalized inquiry',
            ...invalid,
          } as never,
          actor(),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );

  it.each([
    ['status', { status: 'paused' }],
    ['priority', { priority: 'urgent' }],
    ['executorType', { executorType: 'robot' }],
    ['waitingPartyType', { waitingPartyType: 'warehouse' }],
  ])('rejects invalid update %s values at runtime', async (_field, invalid) => {
    const { service } = createHarness();

    await expect(
      service.updateTask(row().id, invalid as never, actor({ id: assigneeId })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns active tenant assignees without requiring users.read', async () => {
    const { service, prisma } = createHarness();

    await expect(service.listAssignees()).resolves.toEqual({
      items: [
        expect.objectContaining({
          id: assigneeId,
          displayName: 'Buyer',
          roles: ['purchaser'],
        }),
      ],
    });
    expect(prisma.authUser.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId, isActive: true, principalType: { not: 'service' } },
      }),
    );
  });

  it('includes executor-owned work in the personal task workspace', async () => {
    const { service, prisma } = createHarness();

    await service.getMyTasks(actorId);

    expect(prisma.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { assigneeId: actorId },
            { creatorId: actorId },
            { executorId: actorId },
          ],
        }),
      }),
    );
  });

  it('limits entity and detail reads to owner, creator, executor, or overseer', async () => {
    const ordinary = actor({
      id: '55555555-5555-4555-8555-555555555555',
      permissions: ['tasks.read'] as AuthUser['permissions'],
    });
    const { service, prisma } = createHarness();

    await service.getTasksByEntity({ rfqId: 'rfq-id' }, ordinary);
    await service.getTask(row().id, ordinary);

    const visibility = {
      OR: [
        { assigneeId: ordinary.id },
        { creatorId: ordinary.id },
        { executorId: ordinary.id },
      ],
    };
    expect(prisma.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining(visibility),
      }),
    );
    expect(prisma.task.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining(visibility),
      }),
    );
  });

  it('creates an alert exception task inside a supplied transaction without nesting', async () => {
    const { service, prisma, tx } = createHarness(
      row({ taskSeq: 41, taskNo: 'TASK-041' }),
    );

    await service.ensureAlertExceptionTask(
      {
        alertId: 'alert-1',
        title: 'Supplier response overdue',
        detail: 'No response within SLA',
        severity: 'critical',
        category: 'sla',
        entityType: 'other',
        entityId: 'external-1',
        entityLabel: 'External item',
      },
      tx as never,
    );

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.task.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ taskSeq: 42, taskNo: 'TASK-042' }),
      }),
    );
    expect(tx.taskEvent.create).toHaveBeenCalled();
  });

  it.each([
    ['status', { status: 'paused' }],
    ['priority', { priority: 'urgent' }],
    ['executorType', { executorType: 'robot' }],
    ['waitingPartyType', { waitingPartyType: 'warehouse' }],
  ])(
    'rejects invalid activation %s values at runtime',
    async (_field, invalid) => {
      const legacy = row({
        controlVersion: 0,
        responsibleRoleCode: null,
        executorType: null,
        executorId: null,
        executorName: null,
        activatedAt: null,
      });
      const { service } = createHarness(legacy);

      await expect(
        service.activateControlledTask(
          legacy.id,
          {
            assigneeId,
            responsibleRoleCode: 'purchaser',
            processKey: 'procurement',
            nextAction: 'Review legacy task',
            ...invalid,
          } as never,
          actor({ id: assigneeId }),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );

  it('requires a waiting party or reason before work can enter waiting', async () => {
    const { service } = createHarness();

    await expect(
      service.updateTask(
        row().id,
        { status: 'waiting' } as never,
        actor({ id: assigneeId }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('does not allow waiting work to appear complete without resuming it first', async () => {
    const { service } = createHarness(
      row({ status: 'waiting', waitingReason: 'Supplier reply pending' }),
    );

    await expect(
      service.updateTask(
        row().id,
        { status: 'done' } as never,
        actor({ id: assigneeId }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('allows an overseer to transition work while an unrelated ordinary user is denied', async () => {
    const ordinary = actor({
      id: '55555555-5555-4555-8555-555555555555',
      permissions: ['tasks.read', 'tasks.write'] as AuthUser['permissions'],
    });
    const overseer = actor({ id: '66666666-6666-4666-8666-666666666666' });
    const first = createHarness();
    const second = createHarness();

    await expect(
      first.service.updateTask(
        row().id,
        { nextAction: 'Call supplier' } as never,
        ordinary,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      second.service.updateTask(
        row().id,
        { nextAction: 'Call supplier' } as never,
        overseer,
      ),
    ).resolves.toEqual(
      expect.objectContaining({ nextAction: 'Call supplier' }),
    );
  });

  it('rejects stale concurrent updates before emitting history', async () => {
    const { service, tx } = createHarness();
    tx.task.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.updateTask(
        row().id,
        { nextAction: 'Call supplier' },
        actor({ id: assigneeId }),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
  });

  it('allows only one concurrent legacy activation to win', async () => {
    const legacy = row({
      controlVersion: 0,
      responsibleRoleCode: null,
      executorType: null,
      executorId: null,
      executorName: null,
      activatedAt: null,
    });
    const { service, tx } = createHarness(legacy);
    tx.task.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.activateControlledTask(
        legacy.id,
        {
          assigneeId,
          responsibleRoleCode: 'purchaser',
          processKey: 'procurement',
          nextAction: 'Review legacy task',
        },
        actor({ id: assigneeId }),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.taskEvent.create).not.toHaveBeenCalled();
  });

  it.each(['ai', 'hybrid'] as const)(
    'keeps the responsible role stable when the executor changes to %s',
    async (executorType) => {
      const { service, tx, getCurrent } = createHarness();

      await service.updateTask(
        row().id,
        {
          executorType,
          executorId: `${executorType}-executor`,
          executorName: `${executorType} executor`,
        },
        actor({ id: assigneeId }),
      );

      expect(getCurrent()).toEqual(
        expect.objectContaining({
          responsibleRoleCode: 'purchaser',
          executorType,
          executorId: `${executorType}-executor`,
        }),
      );
      expect(tx.taskEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            eventType: 'executor_changed',
            detailJson: expect.objectContaining({
              responsibleRoleCode: 'purchaser',
              executorType,
            }),
          }),
        }),
      );
    },
  );

  it('requires explicit activation before legacy work can transition', async () => {
    const legacy = row({
      controlVersion: 0,
      responsibleRoleCode: null,
      executorType: null,
      executorId: null,
      executorName: null,
      activatedAt: null,
    });
    const { service, tx } = createHarness(legacy);

    await expect(
      service.updateTask(
        legacy.id,
        {
          status: 'in_progress',
        },
        actor({ id: assigneeId }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.activateControlledTask(
        legacy.id,
        {
          assigneeId,
          responsibleRoleCode: 'purchaser',
          executorType: 'human',
          processKey: 'procurement',
          nextAction: 'Review and normalize the legacy request',
          status: 'in_progress',
        },
        actor({ id: assigneeId }),
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        controlVersion: 1,
        status: 'in_progress',
        responsibleRoleCode: 'purchaser',
        nextAction: 'Review and normalize the legacy request',
      }),
    );
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ eventType: 'activated' }),
      }),
    );
  });

  it('creates a capture clarification task with the real system provenance', async () => {
    const { service, prisma, tx } = createHarness();
    prisma.task.findFirst.mockResolvedValueOnce(null);

    await service.ensureCaptureTask({
      captureId: 'capture-1',
      durableSourceId: 'message-1',
      sourceType: 'email',
      sourceLabel: 'gmail/message-1',
      title: 'Clarify captured request',
      detail: 'Classifier could not resolve the customer',
      nextAction: 'Assign the customer and continue intake',
      responsibleRoleCode: 'purchaser',
      processKey: 'capture',
      exceptionReason: 'Ambiguous customer',
      actorType: 'system',
      actorName: 'Capture worker',
    });

    expect(tx.task.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sourceType: 'email',
          sourceId: 'message-1',
          creatorId: null,
          creatorName: 'Capture worker',
        }),
      }),
    );
    expect(tx.taskEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          actorType: 'system',
          actorId: null,
          actorName: 'Capture worker',
          detailJson: expect.objectContaining({ captureId: 'capture-1' }),
        }),
      }),
    );
  });

  it('reactivates a canceled capture task when deferred history is replayed', async () => {
    const existing = row({
      status: 'canceled',
      completedAt: new Date('2026-07-20T08:00:00.000Z'),
      sourceType: 'email',
      sourceId: 'message-1',
    });
    const { service, tx } = createHarness(existing);
    tx.task.findFirst.mockResolvedValue(existing);

    await expect(
      service.ensureCaptureTask({
        captureId: 'capture-1',
        durableSourceId: 'message-1',
        sourceType: 'email',
        title: 'Review replayed email',
        nextAction: 'Classify the email',
        responsibleRoleCode: 'purchaser',
        actorType: 'system',
        actorName: 'Capture worker',
      }),
    ).resolves.toMatchObject({
      id: existing.id,
      status: 'open',
      completedAt: null,
    });
    expect(tx.task.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'open',
          completedAt: null,
        }),
      }),
    );
  });

  it('normalizes sales and deterministically assigns an active sales_manager', async () => {
    const { service, tx } = createHarness();
    tx.task.findFirst.mockResolvedValueOnce(null);
    tx.authUser.findMany.mockResolvedValueOnce([
      {
        id: 'sales-2',
        displayName: 'Zed Sales',
        rolesJson: ['sales_manager'],
        isActive: true,
      },
      {
        id: 'sales-1',
        displayName: 'Ada Sales',
        rolesJson: ['sales_manager'],
        isActive: true,
      },
    ]);

    const created = await service.ensureCaptureTask({
      captureId: 'capture-sales',
      sourceType: 'offline',
      title: 'Handle request',
      nextAction: 'Review request',
      responsibleRoleCode: 'sales',
      actorType: 'system',
      actorName: 'Capture worker',
    });

    expect(created).toMatchObject({
      assigneeId: 'sales-1',
      responsibleRoleCode: 'sales_manager',
      controlVersion: 1,
      sourceType: 'offline',
    });
  });

  it('prefers the active actor when they have the exact requested role', async () => {
    const { service, tx } = createHarness();
    tx.task.findFirst.mockResolvedValueOnce(null);
    tx.authUser.findMany.mockResolvedValueOnce([
      {
        id: actorId,
        displayName: 'Owner Sales',
        rolesJson: ['sales_manager'],
      },
      {
        id: 'sales-1',
        displayName: 'Ada Sales',
        rolesJson: ['sales_manager'],
      },
    ]);

    const created = await service.ensureCaptureTask({
      captureId: 'capture-actor',
      sourceType: 'email',
      title: 'Handle request',
      nextAction: 'Review request',
      responsibleRoleCode: 'sales_manager',
      actorType: 'human',
      actorId,
      actorName: 'Owner Sales',
    });

    expect(created.assigneeId).toBe(actorId);
  });
});

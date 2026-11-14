import { BadRequestException, ConflictException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { InboxOutcomeService } from './inbox-outcome.service';

const actor = {
  id: '22222222-2222-4222-8222-222222222222',
  tenantId: 'tenant-1',
  login: 'oleg@example.com',
  displayName: 'Oleg',
  roles: ['system_admin'],
  permissions: ['inbox.read', 'inbox.write', 'tasks.oversee'],
} as AuthUser;

function harness(
  taskResult: Record<string, unknown>,
  idempotencyOverride?: IdempotencyService,
) {
  const updatedAt = new Date('2026-08-15T00:00:00.000Z');
  const nextUpdatedAt = new Date('2026-08-15T00:01:00.000Z');
  const thread = {
    id: 'thread-1',
    tenantId: 'tenant-1',
    status: 'new',
    subject: 'Delivery failure',
    updatedAt,
    linkedEntityType: 'task',
    linkedEntityId: 'task-1',
  };
  const capture = {
    id: 'capture-1',
    controlledTaskId: 'task-1',
    disposition: 'controlled_new',
  };
  const tx = {
    $executeRaw: jest.fn(async () => 1),
    salesIntakeThread: {
      findFirst: jest
        .fn()
        .mockResolvedValueOnce(thread)
        .mockResolvedValueOnce({ ...thread, status: 'archived', updatedAt: nextUpdatedAt }),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    salesIntakeMessage: {
      findFirst: jest.fn(async () => ({ id: 'message-1' })),
    },
    captureRecord: { findFirst: jest.fn(async () => capture) },
  };
  const prisma = {
    connectionEnabled: true,
    $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  const inbox = {
    requireThreadCapabilities: jest.fn(async () => undefined),
    rememberCommittedOutcome: jest.fn(),
  };
  const tasks = {
    cancelFalsePositiveCaptureTask: jest.fn(async () => taskResult),
  };
  const captureService = {
    correctNonActionable: jest.fn(async () => capture),
  };
  const auditEvent = { id: 'audit-1' };
  const audit = {
    recordEventDurably: jest.fn(async () => auditEvent),
    rememberEvent: jest.fn(),
  };
  const idempotency = {
    run: jest.fn(async (_context, fn: () => Promise<unknown>) => ({
      response: await fn(),
      replayed: false,
    })),
  };
  const service = new InboxOutcomeService(
    prisma as never,
    { getTenantId: () => 'tenant-1' } as never,
    (idempotencyOverride ?? idempotency) as never,
    inbox as never,
    captureService as never,
    tasks as never,
    audit as never,
  );
  return { service, tx, prisma, inbox, tasks, captureService, audit, updatedAt };
}

describe('InboxOutcomeService', () => {
  it('rejects malformed HTTP bodies as a bad request', async () => {
    const { service, inbox } = harness({
      status: 'canceled',
      taskId: 'task-1',
      reasonCode: 'false_positive_inbox_capture',
      canceledHandoffIds: [],
    });

    await expect(
      service.setOutcome('thread-1', { outcome: 'no_action_required', expectedVersion: 42 } as never, actor, 'request-key-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.setOutcome('thread-1', null as never, actor, 'request-key-2'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(inbox.requireThreadCapabilities).not.toHaveBeenCalled();
  });

  it('archives the thread, corrects capture, and cancels eligible false work', async () => {
    const h = harness({
      status: 'canceled',
      taskId: 'task-1',
      reasonCode: 'false_positive_inbox_capture',
      canceledHandoffIds: ['handoff-1'],
    });

    await expect(
      h.service.setOutcome(
        'thread-1',
        {
          outcome: 'no_action_required',
          expectedVersion: h.updatedAt.toISOString(),
          reason: 'System delivery notice',
        },
        actor,
        'outcome-key-1',
      ),
    ).resolves.toMatchObject({
      threadId: 'thread-1',
      threadStatus: 'archived',
      captureId: 'capture-1',
      canceledTaskId: 'task-1',
      canceledHandoffIds: ['handoff-1'],
      providerEffect: 'none',
    });
    expect(h.captureService.correctNonActionable).toHaveBeenCalled();
    expect(h.tx.salesIntakeThread.updateMany).toHaveBeenCalled();
    expect(h.audit.rememberEvent).toHaveBeenCalledWith({ id: 'audit-1' });
    expect(h.inbox.rememberCommittedOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 'thread-1', threadStatus: 'archived' }),
    );
  });

  it.each([
    'task_human_modified',
    'task_business_linked',
    'task_non_inbox_source',
    'task_protected_handoff',
  ])('returns stable protected dependency %s before any write', async (reasonCode) => {
    const h = harness({
      status: 'protected',
      taskId: 'task-1',
      reasonCode,
      canceledHandoffIds: [],
    });

    await expect(
      h.service.setOutcome(
        'thread-1',
        {
          outcome: 'no_action_required',
          expectedVersion: h.updatedAt.toISOString(),
        },
        actor,
        'outcome-key-2',
      ),
    ).rejects.toEqual(
      expect.objectContaining<Partial<ConflictException>>({
        message: expect.any(String),
      }),
    );
    expect(h.captureService.correctNonActionable).not.toHaveBeenCalled();
    expect(h.tx.salesIntakeThread.updateMany).not.toHaveBeenCalled();
  });

  it('replays the first result for the same idempotency key without duplicate writes', async () => {
    const idempotency = new IdempotencyService({
      connectionEnabled: false,
    } as never);
    const h = harness(
      {
        status: 'canceled',
        taskId: 'task-1',
        reasonCode: 'false_positive_inbox_capture',
        canceledHandoffIds: [],
      },
      idempotency,
    );
    const input = {
      outcome: 'no_action_required' as const,
      expectedVersion: h.updatedAt.toISOString(),
    };

    const first = await h.service.setOutcome(
      'thread-1',
      input,
      actor,
      'outcome-replay-key',
    );
    const second = await h.service.setOutcome(
      'thread-1',
      input,
      actor,
      'outcome-replay-key',
    );

    expect(second).toEqual(first);
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(h.audit.recordEventDurably).toHaveBeenCalledTimes(1);
    expect(h.captureService.correctNonActionable).toHaveBeenCalledTimes(1);
  });
});

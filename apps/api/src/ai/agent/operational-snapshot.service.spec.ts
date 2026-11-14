import type { AuthUser } from '../../auth/auth.types';
import type { TaskItem, TasksWorkspace } from '../../tasks/tasks.types';
import { OperationalSnapshotService } from './operational-snapshot.service';

const user: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: '22222222-2222-4222-8222-222222222222',
  login: 'buyer@example.test',
  displayName: 'Buyer',
  roles: ['procurement_manager'],
  permissions: ['ai.use'],
};

function task(overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    taskNo: 'TASK-2026-0001',
    title: 'Review an email whose attachments could not be stored',
    status: 'open',
    priority: 'high',
    dueDate: null,
    assigneeId: user.id,
    nextAction: 'Open the source mailbox and inspect the original message',
    exceptionReason: 'Email attachment intake failed',
    sourceType: 'email',
    sourceId: '44444444-4444-4444-8444-444444444444',
    sourceLabel: 'gmail/message-1',
    processKey: 'inbox',
    waitingReason: null,
    isException: true,
    ...overrides,
  } as TaskItem;
}

function workspace(items: TaskItem[]): TasksWorkspace {
  return {
    summary: {
      overdue: 0,
      dueToday: 0,
      upcoming: 0,
      waiting: 0,
      noDate: items.length,
      total: items.length,
    },
    items,
  };
}

describe('OperationalSnapshotService recovery task parity', () => {
  it('exposes assigned email recovery context and reflects the parsed-review transition without unassigned work', async () => {
    const recoveryTask = task();
    const unassignedTask = task({
      id: '55555555-5555-4555-8555-555555555555',
      assigneeId: null,
      title: 'Unassigned tenant work',
    });
    const parsedReviewTask = task({
      status: 'in_progress',
      nextAction: 'Review the extracted supplier offer and confirm corrections',
      exceptionReason: null,
      isException: false,
    });
    const getMyTasks = jest
      .fn()
      .mockResolvedValueOnce(workspace([recoveryTask, unassignedTask]))
      .mockResolvedValueOnce(workspace([parsedReviewTask, unassignedTask]));
    const service = new OperationalSnapshotService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { getMyTasks } as never,
      {} as never,
      {} as never,
    );
    const request = { skillId: 'daily_digest', lang: 'en' } as const;

    const recoverySnapshot = await service.buildForSkill(
      'daily_digest',
      request,
      user,
    );
    expect(recoverySnapshot.myTasks).toEqual([
      expect.objectContaining({
        id: recoveryTask.id,
        status: 'open',
        nextAction: recoveryTask.nextAction,
        exceptionReason: recoveryTask.exceptionReason,
        sourceType: 'email',
        sourceId: recoveryTask.sourceId,
        sourceLabel: recoveryTask.sourceLabel,
        processKey: 'inbox',
        isException: true,
      }),
    ]);

    const parsedSnapshot = await service.buildForSkill(
      'daily_digest',
      request,
      user,
    );
    expect(parsedSnapshot.myTasks).toEqual([
      expect.objectContaining({
        id: recoveryTask.id,
        status: 'in_progress',
        nextAction:
          'Review the extracted supplier offer and confirm corrections',
        isException: false,
      }),
    ]);
    expect(parsedSnapshot.myTasks?.[0]?.exceptionReason).toBeUndefined();
    expect(getMyTasks).toHaveBeenNthCalledWith(1, user.id);
    expect(getMyTasks).toHaveBeenNthCalledWith(2, user.id);
  });

  it('returns a bounded permission-checked receivables digest', async () => {
    const balancesUser: AuthUser = {
      ...user,
      permissions: ['ai.use', 'balances.read'],
    };
    const getBalancesWorkspace = jest.fn().mockResolvedValue({
      summary: {
        receivables: '1500.00',
        overdueCount: 1,
        itemsWithFollowUp: 1,
        criticalFollowUps: 1,
        arByCurrency: [{ currency: 'USD', native: 1500, ils: 5550 }],
      },
      receivables: [
        {
          id: '66666666-6666-4666-8666-666666666666',
          companyName: 'Example Customer',
          referenceNo: 'INV-1',
          currencyCode: 'USD',
          amount: '1500.00',
          openAmount: '1500.00',
          dueDate: '2026-07-01',
          status: 'overdue',
          followUpPriority: 'critical',
          nextFollowUpAt: '2026-08-01',
          reconciliationState: 'follow_up',
        },
      ],
    });
    const service = new OperationalSnapshotService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { getBalancesWorkspace } as never,
    );

    const result = await service.buildForSkill(
      'receivables_digest',
      { skillId: 'receivables_digest', lang: 'en' },
      balancesUser,
    );

    expect(result.receivables).toEqual({
      totalsByCurrency: [{ currency: 'USD', openAmount: 1500 }],
      overdueCount: 1,
      itemsWithFollowUp: 1,
      criticalFollowUps: 1,
      sourceEntryCount: 1,
      sourceEntryLimit: 100,
      truncated: false,
      entries: [
        expect.objectContaining({
          companyName: 'Example Customer',
          openAmount: '1500.00',
          status: 'overdue',
        }),
      ],
    });
    expect(getBalancesWorkspace).toHaveBeenCalledWith({ limit: 100, offset: 0 });
  });
});

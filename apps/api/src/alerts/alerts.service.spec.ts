import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import type { CreateAlertInput } from './alerts.types';
import { AlertsService } from './alerts.service';

type Row = Record<string, any>;

const DAY_MS = 24 * 3600 * 1000;

const overseer: AuthUser = {
  id: 'overseer-1',
  tenantId: 'tenant-1',
  login: 'boss',
  displayName: 'Boss',
  roles: ['system_admin'],
  permissions: ['tasks.oversee'],
};
const worker: AuthUser = {
  id: 'worker-1',
  tenantId: 'tenant-1',
  login: 'worker',
  displayName: 'Worker',
  roles: ['sales_manager'],
  permissions: ['tasks.write'],
};

function signal(overrides: Partial<CreateAlertInput> = {}): CreateAlertInput {
  return {
    severity: 'attention',
    category: 'overdue_payment',
    title: 'Payment overdue',
    detail: 'Invoice 100 is overdue',
    entityType: 'balance_entry',
    entityId: 'bal-1',
    entityLabel: 'Invoice 100',
    ...overrides,
  };
}

/**
 * `durable: true` runs against a small in-memory `sysAlert` table that, like
 * the real one, refuses a second open row with the same dedup key (P2002).
 */
function build(
  options: {
    durable?: boolean;
    rows?: Row[];
    taskOwners?: Record<string, Row>;
  } = {},
) {
  const rows: Row[] = options.rows ?? [];
  const durable = options.durable ?? false;
  const uniqueViolation = () =>
    Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
  const matches = (row: Row, where: Row) =>
    Object.entries(where).every(([key, value]) =>
      value && typeof value === 'object' && 'not' in value
        ? row[key] !== value.not
        : row[key] === value,
    );
  const prisma: Row = {
    connectionEnabled: durable,
    connectIfConfigured: jest.fn().mockResolvedValue(durable),
    $transaction: jest.fn(async (fn: (tx: Row) => unknown) => fn(prisma)),
    sysAlert: {
      count: jest.fn(async () => rows.length),
      upsert: jest.fn(async ({ create }: Row) => {
        rows.push({ createdAt: new Date(), ...create });
      }),
      findMany: jest.fn(async () => rows.map((row) => ({ ...row }))),
      findFirst: jest.fn(
        async ({ where }: Row) =>
          rows.find((row) => matches(row, where)) ?? null,
      ),
      create: jest.fn(async ({ data }: Row) => {
        if (
          data.dedupKey &&
          rows.some((row) => row.dedupKey === data.dedupKey)
        ) {
          throw uniqueViolation();
        }
        rows.push({
          createdAt: new Date(),
          acknowledgedAt: null,
          acknowledgedBy: null,
          ...data,
        });
      }),
      updateMany: jest.fn(async ({ where, data }: Row) => {
        const hit = rows.filter((row) => matches(row, where));
        hit.forEach((row) => Object.assign(row, data));
        return { count: hit.length };
      }),
    },
    task: {
      findFirst: jest.fn(async ({ where }: Row) => {
        const owner = options.taskOwners?.[where.id] ?? {};
        const allowed = (where.OR as Row[]).some((clause) =>
          Object.entries(clause).every(
            ([field, userId]) => owner[field] === userId,
          ),
        );
        return allowed ? { id: where.id } : null;
      }),
    },
  };
  let taskNumber = 0;
  const tasks = {
    ensureAlertExceptionTask: jest.fn(async () => ({
      id: `task-${++taskNumber}`,
    })),
  };
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const notifications = { dispatch: jest.fn().mockResolvedValue(undefined) };
  const sse = { emitAlertsCount: jest.fn() };
  const service = new AlertsService(
    prisma as never,
    audit as never,
    {} as never,
    notifications as never,
    { getTenantId: () => 'default' } as never,
    tasks as never,
    sse as never,
  );
  const items = async (category?: string) =>
    (await service.getAlertsWorkspace()).items.filter(
      (item) => !category || item.category === category,
    );
  return { service, prisma, rows, tasks, audit, notifications, sse, items };
}

describe('creating an alert without a database', () => {
  it('opens a new alert with a generated id, counts it by severity and notifies once', async () => {
    const { service, items, notifications, sse } = build();
    await service.onModuleInit();
    const before = (await service.getAlertsWorkspace()).summary;

    await service.createAlert(
      signal({ severity: 'critical', category: 'fresh' }),
    );

    const [created] = await items('fresh');
    expect(created).toMatchObject({ status: 'open', severity: 'critical' });
    expect(created.id).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    const after = (await service.getAlertsWorkspace()).summary;
    expect(after.open).toBe(before.open + 1);
    expect(after.critical).toBe(before.critical + 1);
    expect(notifications.dispatch).toHaveBeenCalledWith(
      expect.anything(),
      created.id,
    );
    expect(sse.emitAlertsCount).toHaveBeenLastCalledWith(after.open);
  });

  it('keeps one open alert per entity and category', async () => {
    const { service, items, notifications } = build();

    await service.createAlert(signal());
    await service.createAlert(signal());
    await service.createAlert(signal({ category: 'other_category' }));
    await service.createAlert(signal({ entityId: 'bal-2' }));

    expect(await items('overdue_payment')).toHaveLength(2);
    expect(await items('other_category')).toHaveLength(1);
    expect(notifications.dispatch).toHaveBeenCalledTimes(3);
  });

  it('does not repeat an alert acknowledged within the last 24 hours, but does after that', async () => {
    jest.useFakeTimers({ now: new Date('2026-06-01T10:00:00Z') });
    try {
      const { service, items } = build();
      await service.createAlert(signal());
      const [first] = await items('overdue_payment');
      await service.acknowledgeAlert(first.id, {}, worker);

      jest.setSystemTime(Date.now() + DAY_MS - 60_000);
      await service.createAlert(signal());
      expect(await items('overdue_payment')).toHaveLength(1);

      jest.setSystemTime(Date.now() + 120_000);
      await service.createAlert(signal());
      expect(await items('overdue_payment')).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('still keeps the alert when notification delivery fails', async () => {
    const { service, items, notifications } = build();
    notifications.dispatch.mockRejectedValueOnce(new Error('smtp down'));

    await service.createAlert(signal());

    expect(await items('overdue_payment')).toHaveLength(1);
  });
});

describe('acknowledging an alert without a database', () => {
  it('marks it acknowledged by the actor, audits it and updates the open count', async () => {
    const { service, items, audit, sse } = build();
    await service.createAlert(signal());
    const [alert] = await items('overdue_payment');

    const { alert: result } = await service.acknowledgeAlert(
      alert.id,
      {},
      worker,
    );

    expect(result).toMatchObject({
      status: 'acknowledged',
      acknowledgedBy: 'Worker',
    });
    expect(result.acknowledgedAt).toBeTruthy();
    expect(audit.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'alert.acknowledged',
        entityId: alert.id,
        detail: expect.objectContaining({
          category: 'overdue_payment',
          entityId: 'bal-1',
        }),
      }),
    );
    const open = (await service.getAlertsWorkspace()).summary.open;
    expect(sse.emitAlertsCount).toHaveBeenLastCalledWith(open);
  });

  it('refuses an unknown alert', async () => {
    await expect(
      build().service.acknowledgeAlert('missing', {}, worker),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('counts only open alerts as open and lists acknowledged ones separately', async () => {
    const { service, items } = build();
    await service.createAlert(signal({ entityId: 'a' }));
    await service.createAlert(signal({ entityId: 'b', severity: 'info' }));
    const [infoAlert] = (await items()).filter((item) => item.entityId === 'b');
    const baseline = (await service.getAlertsWorkspace()).summary;

    await service.acknowledgeAlert(infoAlert.id, {}, worker);

    const summary = (await service.getAlertsWorkspace()).summary;
    expect(summary.open).toBe(baseline.open - 1);
    expect(summary.info).toBe(baseline.info - 1);
    expect(summary.acknowledged).toBe(baseline.acknowledged + 1);
  });
});

describe('resolving alerts by entity', () => {
  it('acknowledges every unresolved alert for that entity and category and nothing else', async () => {
    const { service, items } = build();
    await service.createAlert(signal({ entityId: 'bal-1' }));
    await service.createAlert(signal({ entityId: 'bal-2' }));
    await service.createAlert(
      signal({ entityId: 'bal-1', category: 'other_category' }),
    );

    await service.resolveByEntity('balance_entry', 'bal-1', 'overdue_payment');

    const status = async (entityId: string, category: string) =>
      (await items(category)).find((item) => item.entityId === entityId)
        ?.status;
    expect(await status('bal-1', 'overdue_payment')).toBe('acknowledged');
    expect(await status('bal-2', 'overdue_payment')).toBe('open');
    expect(await status('bal-1', 'other_category')).toBe('open');
  });
});

describe('resolving alerts by entity with a database', () => {
  it('closes the stored alerts, frees their dedup key and leaves earlier acknowledgements untouched', async () => {
    const { service, rows, items } = build({ durable: true });
    await service.createAlert(signal());
    await service.createAlert(signal({ category: 'other_category' }));
    const [target] = await items('overdue_payment');
    rows.push({
      id: 'earlier',
      tenantId: 'default',
      status: 'acknowledged',
      category: 'overdue_payment',
      entityType: 'balance_entry',
      entityId: 'bal-1',
      acknowledgedAt: '2020-01-01T00:00:00.000Z',
      acknowledgedBy: 'Someone',
      dedupKey: null,
    });

    await service.resolveByEntity('balance_entry', 'bal-1', 'overdue_payment');

    const stored = (id: string) => rows.find((row) => row.id === id)!;
    expect(stored(target.id)).toMatchObject({
      status: 'acknowledged',
      dedupKey: null,
    });
    expect(stored('earlier').acknowledgedBy).toBe('Someone');
    expect(stored('earlier').acknowledgedAt).toBe('2020-01-01T00:00:00.000Z');
    expect(rows.find((row) => row.category === 'other_category')?.status).toBe(
      'open',
    );
  });
});

describe('listing alerts for an entity', () => {
  it('returns only that entity alerts', async () => {
    const { service } = build();
    await service.createAlert(
      signal({ entityType: 'shipment', entityId: 's-1', category: 'a' }),
    );
    await service.createAlert(
      signal({ entityType: 'shipment', entityId: 's-2', category: 'a' }),
    );
    await service.createAlert(
      signal({ entityType: 'order', entityId: 's-1', category: 'a' }),
    );

    const results = await service.listEntityAlerts('shipment', 's-1');

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      entityType: 'shipment',
      entityId: 's-1',
    });
    expect(await service.listEntityAlerts('shipment', 'unknown')).toEqual([]);
  });
});

describe('creating an alert with a database', () => {
  it('stores the alert once, linked to the task opened for it', async () => {
    const { service, rows, tasks } = build({ durable: true });

    await service.createAlert(signal());
    await service.createAlert(signal());

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'open',
      controlledTaskId: 'task-1',
    });
    expect(tasks.ensureAlertExceptionTask).toHaveBeenCalledTimes(1);
    expect(tasks.ensureAlertExceptionTask).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'overdue_payment',
        entityId: 'bal-1',
      }),
      expect.anything(),
    );
  });

  it('uses the task named by the caller instead of opening another', async () => {
    const { service, rows, tasks } = build({ durable: true });

    await service.createAlert(signal({ controlledTaskId: 'task-given' }));

    expect(rows[0].controlledTaskId).toBe('task-given');
    expect(tasks.ensureAlertExceptionTask).not.toHaveBeenCalled();
  });

  it('shows nothing and notifies nobody when the alert cannot be stored', async () => {
    const { service, tasks, items, notifications } = build({ durable: true });
    tasks.ensureAlertExceptionTask.mockRejectedValue(
      new Error('database unavailable'),
    );

    await service.createAlert(signal());

    expect(await items()).toEqual([]);
    expect(notifications.dispatch).not.toHaveBeenCalled();
  });

  it('keeps one alert and one notification when the same signal arrives concurrently', async () => {
    const { service, rows, notifications, items } = build({ durable: true });

    await Promise.all([
      service.createAlert(signal()),
      service.createAlert(signal()),
    ]);

    expect(rows).toHaveLength(1);
    expect(await items('overdue_payment')).toHaveLength(1);
    expect(notifications.dispatch).toHaveBeenCalledTimes(1);
  });

  it('retries a failed transaction with a fresh task rather than the rolled-back one', async () => {
    const { service, prisma, tasks, items } = build({ durable: true });
    prisma.sysAlert.create.mockRejectedValueOnce(
      Object.assign(new Error('task number collision'), { code: 'P2002' }),
    );

    await service.createAlert(signal());

    expect(tasks.ensureAlertExceptionTask).toHaveBeenCalledTimes(2);
    expect((await items())[0].controlledTaskId).toBe('task-2');
  });

  it('gives up after three failed attempts without publishing the alert', async () => {
    const { service, prisma, items, notifications } = build({ durable: true });
    prisma.sysAlert.create.mockRejectedValue(
      Object.assign(new Error('collision'), { code: 'P2002' }),
    );

    await service.createAlert(signal());

    expect(prisma.sysAlert.create).toHaveBeenCalledTimes(3);
    expect(await items()).toEqual([]);
    expect(notifications.dispatch).not.toHaveBeenCalled();
  });
});

describe('acknowledging an alert with a database', () => {
  async function withAlert(taskOwners: Record<string, Row> = {}) {
    const ctx = build({ durable: true, taskOwners });
    await ctx.service.createAlert(signal());
    const [alert] = await ctx.items('overdue_payment');
    return { ...ctx, alert };
  }

  it('stores the acknowledgement and frees the dedup key so a later signal can open a new alert', async () => {
    jest.useFakeTimers({ now: new Date('2026-06-01T10:00:00Z') });
    try {
      const { service, rows, alert } = await withAlert();

      await service.acknowledgeAlert(alert.id, {}, overseer);

      expect(rows[0]).toMatchObject({
        status: 'acknowledged',
        acknowledgedBy: 'Boss',
        dedupKey: null,
      });
      jest.setSystemTime(Date.now() + 2 * DAY_MS);
      await service.createAlert(signal());
      expect(rows.filter((row) => row.status === 'open')).toHaveLength(1);
      expect(rows).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ['assigned', 'assigneeId'],
    ['created', 'creatorId'],
    ['executing', 'executorId'],
  ])(
    'lets a user acknowledge an alert whose task they are %s',
    async (_label, field) => {
      const { service, alert } = await withAlert({
        'task-1': { [field]: worker.id },
      });

      await expect(
        service.acknowledgeAlert(alert.id, {}, worker),
      ).resolves.toMatchObject({
        alert: { status: 'acknowledged' },
      });
    },
  );

  it('refuses a user who has no part in the linked task and leaves the alert open', async () => {
    const { service, rows, alert } = await withAlert({
      'task-1': { assigneeId: 'someone-else' },
    });

    await expect(
      service.acknowledgeAlert(alert.id, {}, worker),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(rows[0].status).toBe('open');
  });

  it('refuses a non-overseer for an alert that has no task', async () => {
    const ctx = build({ durable: true });
    ctx.tasks.ensureAlertExceptionTask.mockResolvedValue(null as never);
    await ctx.service.createAlert(signal());
    const [alert] = await ctx.items();

    await expect(
      ctx.service.acknowledgeAlert(alert.id, {}, worker),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(ctx.rows[0].status).toBe('open');
  });

  it('lets an overseer acknowledge regardless of task ownership', async () => {
    const { service, alert } = await withAlert({
      'task-1': { assigneeId: 'someone-else' },
    });

    await expect(
      service.acknowledgeAlert(alert.id, {}, overseer),
    ).resolves.toBeDefined();
  });

  it('reports not found when the alert was already acknowledged elsewhere', async () => {
    const { service, rows, alert } = await withAlert();
    rows[0].status = 'acknowledged';

    await expect(
      service.acknowledgeAlert(alert.id, {}, overseer),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('alerts loaded from the database at startup', () => {
  const stored = (overrides: Row) => ({
    tenantId: 'default',
    status: 'open',
    severity: 'attention',
    category: 'c',
    title: 't',
    detail: 'd',
    dueAt: null,
    entityType: 'order',
    entityId: 'o',
    entityLabel: 'O',
    controlledTaskId: null,
    acknowledgedAt: null,
    acknowledgedBy: null,
    createdAt: new Date(),
    ...overrides,
  });

  it('opens a task for every open alert without one and keeps the others as they are', async () => {
    const { service, rows, tasks } = build({
      durable: true,
      rows: [
        stored({ id: 'open-no-task', entityId: 'a' }),
        stored({
          id: 'open-with-task',
          entityId: 'b',
          controlledTaskId: 'existing',
        }),
        stored({ id: 'closed', entityId: 'c', status: 'acknowledged' }),
      ],
    });

    await service.onModuleInit();

    expect(tasks.ensureAlertExceptionTask).toHaveBeenCalledTimes(1);
    expect(tasks.ensureAlertExceptionTask).toHaveBeenCalledWith(
      expect.objectContaining({ alertId: 'open-no-task' }),
    );
    expect(rows.map((row) => [row.id, row.controlledTaskId])).toEqual([
      ['open-no-task', 'task-1'],
      ['open-with-task', 'existing'],
      ['closed', null],
    ]);
    const shown = await service.getAlertsWorkspace();
    expect(
      shown.items.find((item) => item.id === 'open-no-task')?.controlledTaskId,
    ).toBe('task-1');
  });

  it('seeds an empty table once, giving only open alerts a dedup key', async () => {
    const { service, rows, prisma } = build({ durable: true });

    await service.seedIfNeeded();
    const seeded = rows.length;
    await service.seedIfNeeded();

    expect(seeded).toBeGreaterThan(0);
    expect(rows).toHaveLength(seeded);
    expect(prisma.sysAlert.upsert).toHaveBeenCalledTimes(seeded);
    for (const row of rows) {
      expect(row.dedupKey === null).toBe(row.status !== 'open');
    }
  });
});

import { ConflictException } from '@nestjs/common';
import { EmailSyncSchedulerService } from './email-sync-scheduler.service';

function makeService(input?: {
  connectionEnabled?: boolean;
  connectors?: Array<{
    id: string;
    tenantId: string;
    historySyncState?: string;
  }>;
}) {
  const prisma = {
    connectionEnabled: input?.connectionEnabled ?? true,
    emailConnector: {
      findMany: jest.fn().mockResolvedValue(input?.connectors ?? []),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const tenantContext = {
    runUnscoped: jest.fn((callback: () => unknown) => callback()),
    run: jest.fn((_tenantId: string, callback: () => unknown) => callback()),
  };
  const coordinator = { sync: jest.fn().mockResolvedValue({ processed: 0 }) };
  const service = new EmailSyncSchedulerService(
    prisma as never,
    tenantContext as never,
    coordinator as never,
  );
  return { service, prisma, tenantContext, coordinator };
}

describe('EmailSyncSchedulerService', () => {
  it('does nothing when PostgreSQL is unavailable', async () => {
    const { service, prisma, coordinator } = makeService({
      connectionEnabled: false,
    });

    await service.runScheduledSync();

    expect(prisma.emailConnector.findMany).not.toHaveBeenCalled();
    expect(coordinator.sync).not.toHaveBeenCalled();
  });

  it('runs every readable connector in its own tenant context', async () => {
    const connectors = [
      { id: 'connector-a', tenantId: 'tenant-a' },
      { id: 'connector-b', tenantId: 'tenant-b' },
    ];
    const { service, prisma, tenantContext, coordinator } = makeService({
      connectors,
    });

    await service.runScheduledSync();

    expect(tenantContext.runUnscoped).toHaveBeenCalledTimes(1);
    expect(prisma.emailConnector.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          lifecycle: { in: ['ACTIVE', 'DEGRADED'] },
          readHealth: { not: 'BLOCKED' },
        }),
      }),
    );
    expect(tenantContext.run).toHaveBeenNthCalledWith(
      1,
      'tenant-a',
      expect.any(Function),
    );
    expect(tenantContext.run).toHaveBeenNthCalledWith(
      2,
      'tenant-b',
      expect.any(Function),
    );
    expect(coordinator.sync).toHaveBeenCalledTimes(2);
    expect(coordinator.sync).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        tenantId: 'tenant-a',
        connectorId: 'connector-a',
        folderKey: 'INBOX',
        workerId: expect.stringMatching(/^email-sync-/),
      }),
    );
  });

  it('continues with the next connector after one sync fails', async () => {
    const { service, coordinator } = makeService({
      connectors: [
        { id: 'connector-a', tenantId: 'tenant-a' },
        { id: 'connector-b', tenantId: 'tenant-b' },
      ],
    });
    coordinator.sync
      .mockRejectedValueOnce(
        new ConflictException({ code: 'EMAIL_SYNC_LEASE_BUSY' }),
      )
      .mockResolvedValueOnce({ processed: 1 });

    await expect(service.runScheduledSync()).resolves.toBeUndefined();

    expect(coordinator.sync).toHaveBeenCalledTimes(2);
  });

  it('uses an independent history run only after the explicit queue state', async () => {
    const { service, prisma, coordinator } = makeService({
      connectors: [
        {
          id: 'connector-a',
          tenantId: 'tenant-a',
          historySyncState: 'QUEUED',
        },
      ],
    });
    coordinator.sync
      .mockResolvedValueOnce({ processed: 0, complete: true })
      .mockResolvedValueOnce({ processed: 12, complete: true });

    await service.runScheduledSync();

    expect(coordinator.sync).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ mode: 'live', folderKey: 'INBOX' }),
    );
    expect(coordinator.sync).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ mode: 'history', folderKey: 'INBOX' }),
    );
    expect(prisma.emailConnector.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          historySyncState: 'COMPLETED',
          historyProcessedCount: { increment: 12 },
        }),
      }),
    );
  });

  it('does not overlap scheduled runs in one API process', async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { service, prisma, coordinator } = makeService({
      connectors: [{ id: 'connector-a', tenantId: 'tenant-a' }],
    });
    coordinator.sync.mockReturnValueOnce(blocked);

    const first = service.runScheduledSync();
    await Promise.resolve();
    await service.runScheduledSync();
    release();
    await first;

    expect(prisma.emailConnector.findMany).toHaveBeenCalledTimes(1);
    expect(coordinator.sync).toHaveBeenCalledTimes(1);
  });
});

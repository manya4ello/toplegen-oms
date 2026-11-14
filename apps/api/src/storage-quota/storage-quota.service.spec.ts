import { StorageQuotaService } from './storage-quota.service';

describe('StorageQuotaService threshold notifications', () => {
  function harness(usedBytes: bigint, quotaBytes = 100n) {
    const openAlerts: Array<Record<string, unknown>> = [];
    const prisma = {
      tenant: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          name: 'Test tenant',
          storageUsedBytes: usedBytes,
          storageQuotaBytes: quotaBytes,
        }),
      },
    };
    const alerts = {
      createAlert: jest.fn(async (input: Record<string, unknown>) => {
        const duplicate = openAlerts.some(
          (alert) =>
            alert.entityType === input.entityType &&
            alert.entityId === input.entityId &&
            alert.category === input.category,
        );
        if (!duplicate) openAlerts.push(input);
      }),
    };
    const service = new StorageQuotaService(
      prisma as never,
      { getTenantId: () => 'tenant-1' } as never,
      alerts as never,
    );
    return { service, prisma, alerts, openAlerts };
  }

  it('does not notify below 90 percent', async () => {
    const probe = harness(89n);

    await probe.service.notifyIfNearQuota();

    expect(probe.alerts.createAlert).not.toHaveBeenCalled();
    expect(probe.openAlerts).toHaveLength(0);
  });

  it('emits an idempotent tenant storage alert at 90 percent', async () => {
    const probe = harness(90n);

    await probe.service.notifyIfNearQuota();
    await probe.service.notifyIfNearQuota();

    expect(probe.alerts.createAlert).toHaveBeenCalledTimes(2);
    expect(probe.openAlerts).toHaveLength(1);
    expect(probe.openAlerts[0]).toMatchObject({
      severity: 'attention',
      category: 'storage_quota',
      entityType: 'tenant',
      entityId: 'tenant-1',
      entityLabel: 'Test tenant',
    });
  });
});

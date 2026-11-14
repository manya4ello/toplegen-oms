import { ICountSyncSchedulerService, icountSyncSchedule } from './icount-sync-scheduler.service';
import { TenantContextService } from '../../common/tenant-context.service';

jest.mock('../../alerts/alerts.service', () => ({ AlertsService: class {} }));

describe('iCount scheduled document refresh', () => {
  const oldEnabled = process.env.ICOUNT_AUTO_SYNC_ENABLED;
  const oldInterval = process.env.ICOUNT_AUTO_SYNC_INTERVAL_MINUTES;
  const run = jest.fn();
  const alerts = { createAlert: jest.fn(), resolveByEntity: jest.fn() };
  const db = {
    connectionEnabled: true,
    integrationConfig: { findMany: jest.fn() },
    externalSyncLog: { findFirst: jest.fn() },
  };
  const context = { runUnscoped: <T>(fn: () => T) => fn(), run: <T>(_id: string, fn: () => T) => fn() };
  const scheduler = () => new ICountSyncSchedulerService(db as never, context as never, { runSync: run } as never, alerts as never);
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.ICOUNT_AUTO_SYNC_ENABLED = 'true';
    process.env.ICOUNT_AUTO_SYNC_INTERVAL_MINUTES = '60';
    db.integrationConfig.findMany.mockResolvedValue([{ tenantId: 'a' }, { tenantId: 'b' }]);
    db.externalSyncLog.findFirst.mockResolvedValue(null);
    run.mockResolvedValue([{ entityType: 'documents', receiptPersisted: true, report: { outcome: 'matched', clientLedger: { outcome: 'matched', phase: 'verified' } } }]);
  });
  afterAll(() => {
    if (oldEnabled === undefined) delete process.env.ICOUNT_AUTO_SYNC_ENABLED; else process.env.ICOUNT_AUTO_SYNC_ENABLED = oldEnabled;
    if (oldInterval === undefined) delete process.env.ICOUNT_AUTO_SYNC_INTERVAL_MINUTES; else process.env.ICOUNT_AUTO_SYNC_INTERVAL_MINUTES = oldInterval;
  });

  it('does nothing while disabled and clamps the configured interval', async () => {
    process.env.ICOUNT_AUTO_SYNC_ENABLED = 'false';
    await scheduler().tick();
    expect(db.integrationConfig.findMany).not.toHaveBeenCalled();
    process.env.ICOUNT_AUTO_SYNC_INTERVAL_MINUTES = '1';
    expect(icountSyncSchedule().intervalMinutes).toBe(15);
  });

  it('checks only active configurations and refreshes historical documents tenant by tenant', async () => {
    await scheduler().tick();
    expect(db.integrationConfig.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { provider: 'icount', isActive: true } }));
    expect(run.mock.calls).toEqual([['a', ['documents']], ['b', ['documents']]]);
    expect(alerts.createAlert).not.toHaveBeenCalled();
  });

  it('establishes the configured tenant context before reading logs and accessing credentials', async () => {
    const tenantContext = new TenantContextService();
    const observed: string[] = [];
    db.externalSyncLog.findFirst.mockImplementation(async () => { observed.push(tenantContext.getTenantId()); return null; });
    run.mockImplementation(async (tenantId: string) => {
      expect(tenantContext.getTenantId()).toBe(tenantId);
      await Promise.resolve();
      expect(tenantContext.getTenantId()).toBe(tenantId);
      return [{ entityType: 'documents', receiptPersisted: true, report: { outcome: 'matched', clientLedger: { outcome: 'matched', phase: 'verified' } } }];
    });
    await new ICountSyncSchedulerService(db as never, tenantContext, { runSync: run } as never, alerts as never).tick();
    expect(observed).toEqual(['a', 'b']);
  });

  it('does not overlap ticks or a recent attempt, and raises an alert for incomplete results', async () => {
    db.externalSyncLog.findFirst.mockResolvedValueOnce({ startedAt: new Date() }).mockResolvedValueOnce(null);
    run.mockResolvedValue([{ entityType: 'documents', report: { outcome: 'incomplete' } }]);
    await scheduler().tick();
    expect(run).toHaveBeenCalledTimes(1);
    expect(alerts.createAlert).toHaveBeenCalledWith(expect.objectContaining({ category: 'integration_sync', entityId: 'icount' }));
    let release: (value: unknown) => void;
    run.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const instance = scheduler(), first = instance.tick();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    await instance.tick();
    release!([{ entityType: 'documents', receiptPersisted: true, report: { outcome: 'matched', clientLedger: { outcome: 'matched', phase: 'verified' } } }]);
    await first;
  });

  function realCategoryResolver() {
    // Exercise the native category filter and persistence predicate, not a
    // replacement resolver that would merely repeat the scheduler's arguments.
    const { AlertsService } = jest.requireActual('../../alerts/alerts.service') as typeof import('../../alerts/alerts.service');
    const items = [
      { id: 'sync', entityType: 'integration', entityId: 'icount', category: 'integration_sync', status: 'open' },
      { id: 'unrelated', entityType: 'integration', entityId: 'icount', category: 'integration_credentials', status: 'open' },
      { id: 'other-provider', entityType: 'integration', entityId: 'other', category: 'integration_sync', status: 'open' },
    ];
    const persist = jest.fn().mockResolvedValue({ count: 1 });
    const native = Object.assign(Object.create(AlertsService.prototype) as import('../../alerts/alerts.service').AlertsService, {
      alerts: items,
      prismaService: { connectionEnabled: true, sysAlert: { updateMany: persist } },
      tenantContext: { getTenantId: () => 'a' },
    });
    const notices = { createAlert: jest.fn().mockResolvedValue(undefined), resolveByEntity: native.resolveByEntity.bind(native) };
    return { items, persist, notices };
  }

  it('a confirmed matched run closes only its own category through the native alert resolver', async () => {
    db.integrationConfig.findMany.mockResolvedValue([{ tenantId: 'a' }]);
    const { items, persist, notices } = realCategoryResolver();
    await new ICountSyncSchedulerService(db as never, context as never, { runSync: run } as never, notices as never).tick();
    expect(items.find((item) => item.id === 'sync')?.status).toBe('acknowledged');
    expect(items.find((item) => item.id === 'unrelated')?.status).toBe('open');
    expect(items.find((item) => item.id === 'other-provider')?.status).toBe('open');
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({ where: {
      tenantId: 'a', entityType: 'integration', entityId: 'icount', category: 'integration_sync', status: { not: 'acknowledged' },
    } }));
    expect(notices.createAlert).not.toHaveBeenCalled();
  });

  it.each([
    [{ entityType: 'documents', receiptPersisted: true, report: { outcome: 'matched' } }],
    [{ entityType: 'documents', receiptPersisted: true, report: { outcome: 'matched', clientLedger: { outcome: 'incomplete', phase: 'verified' } } }],
    [{ entityType: 'documents', receiptPersisted: true, report: { outcome: 'matched', clientLedger: { outcome: 'mismatch', phase: 'verified' } } }],
    [{ entityType: 'documents', report: { outcome: 'matched' }, errorNote: 'ICOUNT_SYNC_FAILED' }],
    [{ entityType: 'documents', report: { outcome: 'matched' }, receiptPersisted: false }],
    [{ entityType: 'documents', report: { outcome: 'mismatch' } }],
    [{ entityType: 'documents', report: { outcome: 'incomplete' } }],
    [{ entityType: 'documents' }],
  ])('does not clear alerts for a failed, unconfirmed or non-matching outcome: %j', async (result) => {
    db.integrationConfig.findMany.mockResolvedValue([{ tenantId: 'a' }]);
    run.mockResolvedValue([result]);
    const { items, persist, notices } = realCategoryResolver();
    await new ICountSyncSchedulerService(db as never, context as never, { runSync: run } as never, notices as never).tick();
    expect(items.every((item) => item.status === 'open')).toBe(true);
    expect(persist).not.toHaveBeenCalled();
    expect(notices.createAlert).toHaveBeenCalledWith(expect.objectContaining({ category: 'integration_sync', entityId: 'icount' }));
  });

  it('throttles failed attempts without a final log and recovers the durable attempt fence after restart', async () => {
    db.integrationConfig.findMany.mockResolvedValue([{ tenantId: 'a' }]);
    run.mockRejectedValue(new Error('synthetic unavailable database/provider'));
    const instance = scheduler();
    await instance.tick(); await instance.tick();
    expect(run).toHaveBeenCalledTimes(1);
    expect(alerts.resolveByEntity).not.toHaveBeenCalled();
    run.mockClear();
    db.externalSyncLog.findFirst.mockResolvedValue({ startedAt: new Date() });
    await scheduler().tick();
    expect(run).not.toHaveBeenCalled();
  });
});

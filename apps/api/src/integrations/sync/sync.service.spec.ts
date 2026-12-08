import { ICountApiError } from '../icount/icount.client';
import { SyncService } from './sync.service';
import { syncResultConfirmed } from './sync.types';
const TENANT = 'synthetic-tenant';
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function harness(icount: Record<string, jest.Mock>) {
  const logs: Array<Record<string, unknown>> = [];
  const prisma = {
    $transaction: jest.fn(),
    $executeRaw: jest.fn(),
    externalSyncLog: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { const row = { id: `log-${logs.length}`, ...data }; logs.push(row); return row; }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = logs.find((entry) => entry.id === where.id); if (!row) throw new Error('Unknown synthetic receipt'); Object.assign(row, data); return row;
      }),
      findMany: jest.fn(async () => logs),
    },
    crmCompany: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }), createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    crmCompanyRole: { upsert: jest.fn() },
  };
  prisma.$transaction.mockImplementation(fn => fn(prisma));
  const client = { authenticate: jest.fn().mockResolvedValue({ apiToken: 'synthetic-token' }), ...icount };
  const config = { getCredentials: jest.fn().mockResolvedValue({ apiToken: 'synthetic-token' }), touchLastSync: jest.fn() };
  const service = new SyncService(prisma as never, client as never, config as never, { reloadFromPrisma: jest.fn() } as never);
  return { service, prisma, client, config, logs };
}
describe('iCount full client reads and single-instance exclusion', () => {
  it('records refused reads as failed and never advances success', async () => {
    const h = harness({ getClients: jest.fn().mockRejectedValue(new ICountApiError('client/get_list')) });
    expect((await h.service.runSync(TENANT, ['clients']))[0]).toMatchObject({ errorNote: 'ICOUNT_DATA_READ_FAILED', receiptPersisted: true });
    expect(h.logs[0]).toMatchObject({ status: 'failed', errorNote: 'ICOUNT_DATA_READ_FAILED' });
    expect(h.config.touchLastSync).not.toHaveBeenCalled();
  });
  it.each([
    () => Promise.reject(new Error('PRIVATE provider payload')),
    () => Promise.resolve({ status: true }),
    () => Promise.resolve({ status: true, client: { client_id: '7' } }),
    () => Promise.resolve({ status: false, client: { client_id: '7', client_name: 'Wrong' } }),
    () => Promise.resolve({ status: true, client: { client_id: '99', client_name: 'Wrong identity' } }),
  ])('leaves CRM completely untouched on a failed/missing/wrong detail', async (detail) => {
    const h = harness({ getClients: jest.fn().mockResolvedValue({ status: true, clients: [{ client_id: '7', client_name: 'Short' }] }), getClientById: jest.fn(detail) });
    h.prisma.crmCompany.findFirst.mockResolvedValue({ id: 'co-1', city: 'Haifa', email: 'synthetic@example.invalid' });
    const [result] = await h.service.runSync(TENANT, ['clients']);
    expect(h.prisma.crmCompany.findFirst).not.toHaveBeenCalled(); expect(h.prisma.crmCompany.updateMany).not.toHaveBeenCalled(); expect(h.prisma.crmCompany.createMany).not.toHaveBeenCalled();
    expect(result).toMatchObject({ recordsTotal: 1, recordsCreated: 0, recordsUpdated: 0, recordsFailed: 1, receiptPersisted: true, errorNote: 'ICOUNT_CLIENT_DETAIL_INCOMPLETE' });
    expect(h.logs[0]).toMatchObject({ status: 'partial', recordsTotal: 1, errorNote: 'ICOUNT_CLIENT_DETAIL_INCOMPLETE' });
    expect(JSON.stringify(h.logs)).not.toMatch(/PRIVATE|Wrong identity/); expect(h.config.touchLastSync).not.toHaveBeenCalled();
    const restarted = new SyncService(h.prisma as never, {} as never, {} as never, {} as never);
    expect((await restarted.getLogs(TENANT))[0]).toMatchObject({ status: 'partial', recordsFailed: 1 });
  });
  it('caps detail concurrency at four and retains success/failure/local-skip counts', async () => {
    const gate = deferred<void>(), entered = deferred<void>(); let active = 0, peak = 0, started = 0;
    const list = Array.from({ length: 12 }, (_, n) => ({ client_id: String(n + 1), client_name: 'Short' }));
    const h = harness({ getClients: jest.fn().mockResolvedValue({ status: true, clients: list }), getClientById: jest.fn(async (_session, id: string) => {
      active++; peak = Math.max(peak, active); if (++started === 4) entered.resolve();
      try { await gate.promise; if (id === '2') throw new Error('private failure'); return { status: true, client: { client_id: id, client_name: 'Complete', city: 'Haifa' } }; }
      finally { active--; }
    }) });
    h.prisma.crmCompany.findFirst.mockImplementation(async ({ where }: { where: { externalId?: string } }) => where.externalId === '3' ? { id: 'local', locallyModified: true } : null);
    const pending = h.service.runSync(TENANT, ['clients']);
    try { await entered.promise; expect(started).toBe(4); expect(active).toBe(4); } finally { gate.resolve(); }
    const [result] = await pending;
    expect(peak).toBe(4); expect(result).toMatchObject({ recordsTotal: 12, recordsCreated: 10, recordsSkipped: 1, recordsFailed: 1 });
    expect(h.config.touchLastSync).not.toHaveBeenCalled();
  });
  it('cannot match two absent IDs through String(undefined) or fall through to an existing tax match', async () => {
    const h = harness({ getClients: jest.fn().mockResolvedValue({ status: true, clients: [{ client_name: 'Valid list name', vat_id: 'SYNTHETIC-TAX' }] }),
      getClientById: jest.fn().mockResolvedValue({ status: true, client: { client_name: 'Valid detail name', vat_id: 'SYNTHETIC-TAX' } }) });
    h.prisma.crmCompany.findFirst.mockResolvedValue({ id: 'existing-tax-match', city: 'Haifa', taxId: 'SYNTHETIC-TAX' });
    const [result] = await h.service.runSync(TENANT, ['clients']);
    expect(h.client.getClientById).not.toHaveBeenCalled();
    expect(h.prisma.crmCompany.findFirst).not.toHaveBeenCalled(); expect(h.prisma.crmCompany.updateMany).not.toHaveBeenCalled(); expect(h.prisma.crmCompany.createMany).not.toHaveBeenCalled();
    expect(result).toMatchObject({ recordsTotal: 1, recordsFailed: 1, recordsCreated: 0, recordsUpdated: 0, errorNote: 'ICOUNT_CLIENT_DETAIL_INCOMPLETE', receiptPersisted: true });
    expect(h.logs[0]).toMatchObject({ status: 'partial', errorNote: 'ICOUNT_CLIENT_DETAIL_INCOMPLETE' });
    expect(h.config.touchLastSync).not.toHaveBeenCalled();
  });
  it('writes full detail before durable receipt and last successful time', async () => {
    const h = harness({ getClients: jest.fn().mockResolvedValue({ status: true, clients: [{ client_id: '7', client_name: 'Short' }] }),
      getClientById: jest.fn().mockResolvedValue({ status: true, client: { client_id: '7', client_name: 'Full', city: 'Haifa', country: 'IL' } }) });
    h.prisma.crmCompany.findFirst.mockResolvedValue({ id: 'co-1', locallyModified: false });
    expect((await h.service.runSync(TENANT, ['clients']))[0].receiptPersisted).toBe(true);
    expect(h.prisma.crmCompany.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ city: 'Haifa', countryCode: 'IL' }) }));
    expect(h.config.touchLastSync).toHaveBeenCalledTimes(1);
    expect(h.prisma.externalSyncLog.update.mock.invocationCallOrder[0]).toBeLessThan(h.config.touchLastSync.mock.invocationCallOrder[0]!);
  });
  it('does not advance last success on unpersisted receipt', async () => {
    const h = harness({ getClients: jest.fn().mockResolvedValue({ status: true, clients: [] }) });
    h.prisma.externalSyncLog.update.mockRejectedValue(new Error('synthetic DB down'));
    expect((await h.service.runSync(TENANT, ['clients']))[0]).toMatchObject({ receiptPersisted: false });
    expect(h.config.touchLastSync).not.toHaveBeenCalled();
  });
  it('keeps a live run fenced beyond one hour and releases it in finally', async () => {
    const entered = deferred<void>(), release = deferred<{ status: true; clients: [] }>();
    const h = harness({ getClients: jest.fn(async () => { entered.resolve(); return release.promise; }) });
    const first = h.service.runSync(TENANT, ['clients']); await entered.promise;
    const originalNow = Date.now; const clock = jest.spyOn(Date, 'now').mockReturnValue(originalNow() + 61 * 60_000);
    try {
      await expect(h.service.runSync(TENANT, ['clients'])).rejects.toMatchObject({ response: { code: 'SYNC_ALREADY_RUNNING', message: 'ICOUNT_SYNC_ALREADY_RUNNING' } });
      expect(h.client.authenticate).toHaveBeenCalledTimes(1); expect(h.logs).toHaveLength(1);
    } finally { clock.mockRestore(); release.resolve({ status: true, clients: [] }); await first; }
    await expect(h.service.runSync(TENANT, ['clients'])).resolves.toHaveLength(1);
  });
  it('does not confirm partial records or unmatched/unpersisted document reports', () => {
    const good = { entityType: 'clients' as const, provider: 'icount', recordsTotal: 1, recordsCreated: 1, recordsUpdated: 0, recordsSkipped: 0, durationMs: 1, receiptPersisted: true };
    expect(syncResultConfirmed({ ...good, recordsFailed: 1 })).toBe(false);
    expect(syncResultConfirmed({ ...good, receiptPersisted: false })).toBe(false);
    expect(syncResultConfirmed({ ...good, entityType: 'documents' })).toBe(false);
  });
});

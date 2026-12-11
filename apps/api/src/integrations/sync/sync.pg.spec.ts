import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { normalizeICountDocument } from '../icount/icount-document';
import { SyncService } from './sync.service';

const enabled = process.env.ICOUNT_SYNC_PG_TESTS === 'true';
const databaseUrl = process.env.TEST_POSTGRES_URL;
if (enabled && (!databaseUrl || !['localhost', '127.0.0.1'].includes(new URL(databaseUrl).hostname))) {
  throw new Error('ICOUNT_SYNC_PG_TESTS requires a disposable localhost TEST_POSTGRES_URL');
}
const pg = enabled ? describe : describe.skip;

pg('iCount document refresh on PostgreSQL', () => {
  const otherTenant = `icount-other-${randomUUID()}`;
  const tenantIds = [otherTenant];
  const oldUrl = process.env.DATABASE_URL, oldAuto = process.env.DATABASE_AUTO_CONNECT;
  const getDocuments = jest.fn();
  const touchLastSync = jest.fn();
  let db: PrismaService, sync: SyncService;
  let tenantId: string, companyId: string;
  let nextDocNo = 100;
  const source = (docnum: number, changes: Record<string, unknown> = {}) => normalizeICountDocument({
    doctype: 'invoice', docnum, dateissued: '2025-01-01', client_id: '77', client_name: 'Synthetic customer',
    currency_code: 'ILS', totalwithvat: '100.00', totalpaid: '0.00', remainingsum: '100.00', is_cancelled: false, ...changes,
  });

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    db = new PrismaService({ getTenantId: () => tenantId } as never);
    await db.connectIfConfigured();
    sync = new SyncService(db, { authenticate: jest.fn().mockResolvedValue({ cid: 'fixture' }), getDocuments } as never,
      { getCredentials: jest.fn().mockResolvedValue({ cid: 'fixture' }), touchLastSync } as never,
      { reloadFromPrisma: jest.fn() } as never);
  });
  beforeEach(async () => {
    tenantId = `icount-sync-${randomUUID()}`;
    tenantIds.push(tenantId);
    const company = await db.crmCompany.create({ data: { tenantId, legalName: 'Synthetic iCount customer', displayName: 'Synthetic iCount customer', externalSource: 'icount', externalId: '77' } });
    companyId = company.id;
    getDocuments.mockReset();
    touchLastSync.mockClear();
  });
  afterAll(async () => {
    if (db) {
      await db.externalSyncLog.deleteMany({ where: { tenantId: { in: tenantIds } } });
      await db.fiscalDocument.deleteMany({ where: { tenantId: { in: tenantIds } } });
      await db.crmCompany.deleteMany({ where: { tenantId: { in: tenantIds } } });
      await db.$disconnect();
    }
    if (oldUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = oldUrl;
    if (oldAuto === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = oldAuto;
  });

  it('detects a paid invoice assigned to the wrong native customer even when both remaining amounts are zero', async () => {
    const other = await db.crmCompany.create({ data: { tenantId, legalName: 'Example second customer', displayName: 'Example second customer', externalSource: 'icount', externalId: '78' } });
    const first = source(++nextDocNo, { totalpaid: 100, remainingsum: 0 });
    const second = source(++nextDocNo, { client_id: '78', totalpaid: 100, remainingsum: 0 });
    getDocuments.mockResolvedValue({ status: true, docs: [first, second] });
    await sync.runSync(tenantId, ['documents']);
    await db.fiscalDocument.updateMany({ where: { tenantId, docNo: first.doc_no }, data: { entityId: randomUUID(), entityType: 'sales_order', companyId: other.id } });
    const [result] = await sync.runSync(tenantId, ['documents']);
    expect(result?.report).toMatchObject({ outcome: 'mismatch', documentMismatchCount: 1 });
  });

  it('revisits old imported documents, updates partial/payment/cancellation and preserves identity/native links', async () => {
    const docnum = ++nextDocNo;
    getDocuments.mockResolvedValue({ status: true, docs: [source(docnum)] });
    const first = await sync.runSync(tenantId, ['documents']);
    expect(first[0].recordsCreated).toBe(1);
    const saved = await db.fiscalDocument.findFirstOrThrow({ where: { tenantId, docNo: String(docnum) } });
    const nativeId = randomUUID();
    await db.fiscalDocument.update({ where: { id: saved.id }, data: { entityType: 'sales_order', entityId: nativeId, entityNo: 'SO-SYNTHETIC' } });
    getDocuments.mockResolvedValue({ status: true, docs: [source(docnum, { totalpaid: '40.00', remainingsum: '60.00' })] });
    const partial = await sync.runSync(tenantId, ['documents']);
    expect(partial[0]).toMatchObject({ recordsCreated: 0, recordsUpdated: 1 });
    getDocuments.mockResolvedValue({ status: true, docs: [source(docnum, { totalpaid: '100.00', remainingsum: '0.00' })] });
    await sync.runSync(tenantId, ['documents']);
    getDocuments.mockResolvedValue({ status: true, docs: [source(docnum, { is_cancelled: true, cancellation_doctype: 'refund', cancellation_docnum: 901 })] });
    await sync.runSync(tenantId, ['documents']);
    expect(await db.fiscalDocument.count({ where: { tenantId, docNo: String(docnum) } })).toBe(1);
    expect(await db.fiscalDocument.findUniqueOrThrow({ where: { id: saved.id } })).toMatchObject({ status: 'cancelled', entityId: nativeId, entityNo: 'SO-SYNTHETIC', companyId });
    expect(await db.finBalanceEntry.count({ where: { tenantId } })).toBe(0);
    expect(await db.finBalanceEvent.count({ where: { tenantId } })).toBe(0);
    expect(await db.externalSyncLog.findFirstOrThrow({ where: { tenantId, entityType: 'documents' }, orderBy: { startedAt: 'desc' } })).toMatchObject({ status: 'done', reportJson: expect.objectContaining({ nativeLedgerCompared: false }) });
    const restarted = new SyncService(db, {} as never, {} as never, {} as never);
    expect((await restarted.getLatestDocumentRun(tenantId))?.reportJson).toEqual(expect.objectContaining({ nativeLedgerCompared: false }));
  });

  it('keeps missing/extra documents and incomplete financial evidence visible without deleting history', async () => {
    const docnum = ++nextDocNo;
    getDocuments.mockResolvedValue({ status: true, docs: [source(docnum, { is_cancelled: undefined, remainingsum: undefined })] });
    const incomplete = await sync.runSync(tenantId, ['documents']);
    expect(incomplete[0].report?.unknownFinancialCount).toBeGreaterThan(0);
    expect(incomplete[0].report?.outcome).not.toBe('matched');
    const before = await db.fiscalDocument.count({ where: { tenantId } });
    getDocuments.mockResolvedValue({ status: true, docs: [] });
    const absent = await sync.runSync(tenantId, ['documents']);
    expect(absent[0].report?.unexpectedCount).toBe(before);
    expect(absent[0].report?.outcome).toBe('mismatch');
    expect(await db.fiscalDocument.count({ where: { tenantId } })).toBe(before);
  });

  it('imports a tenant-local identity without changing the other row or claiming incomplete reconciliation successful', async () => {
    const docnum = ++nextDocNo;
    const other = await db.fiscalDocument.create({ data: { tenantId: otherTenant, provider: 'icount', externalId: `invoice:${docnum}`,
      docNo: String(docnum), docType: 'tax_invoice', currencyCode: 'ILS', totalAmount: 100, issuedAt: new Date('2025-01-01'), rawJson: {} } });
    getDocuments.mockResolvedValue({ status: true, docs: [source(docnum)] });
    expect((await sync.runSync(tenantId, ['documents']))[0]).toMatchObject({ recordsCreated: 1, recordsUpdated: 0 });
    expect(await db.fiscalDocument.count({ where: { externalId: `invoice:${docnum}`, tenantId: { in: [tenantId, otherTenant] } } })).toBe(2);
    expect(touchLastSync).not.toHaveBeenCalled();
    expect((await db.fiscalDocument.findUniqueOrThrow({ where: { id: other.id } })).updatedAt).toEqual(other.updatedAt);
  });

  it('records provider failures and excludes concurrent manual/scheduled refresh for one tenant', async () => {
    let release: ((value: unknown) => void) | undefined;
    getDocuments.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const first = sync.runSync(tenantId, ['documents']);
    while (!release) await new Promise((resolve) => setImmediate(resolve));
    await expect(sync.runSync(tenantId, ['documents'])).rejects.toThrow('ICOUNT_SYNC_ALREADY_RUNNING');
    release!({ status: false, reason: 'auth_required' });
    expect((await first)[0].errorNote).toBe('ICOUNT_DOCUMENTS_FETCH_FAILED');
    expect(touchLastSync).not.toHaveBeenCalled();
  });

  const withDatabase = (database: PrismaService) => new SyncService(database,
    { authenticate: jest.fn().mockResolvedValue({ cid: 'fixture' }), getDocuments } as never,
    { getCredentials: jest.fn().mockResolvedValue({ cid: 'fixture' }), touchLastSync } as never,
    { reloadFromPrisma: jest.fn() } as never);

  it('durably reports the first committed document after a later write fails, then safely replays by identity', async () => {
    const firstNo = ++nextDocNo, failedNo = ++nextDocNo;
    getDocuments.mockResolvedValue({ status: true, docs: [source(firstNo), source(failedNo)] });
    const faulted = new Proxy(db, { get(target, property) {
      if (property === '$transaction') return (operation: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
        target.$transaction((tx) => operation(new Proxy(tx, { get(transaction, member) {
          if (member === 'fiscalDocument') return new Proxy(transaction.fiscalDocument, { get(model, method) {
            if (method === 'create') return async (args: Prisma.FiscalDocumentCreateArgs) => {
              if (args.data.docNo === String(failedNo)) throw new Error('synthetic second write failure');
              return model.create(args);
            };
            return Reflect.get(model, method, model);
          } });
          return Reflect.get(transaction, member, transaction);
        } })));
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    const result = (await withDatabase(faulted).runSync(tenantId, ['documents']))[0];
    expect(result).toMatchObject({ recordsTotal: 2, recordsCreated: 1, recordsUpdated: 0, receiptPersisted: true,
      report: { outcome: 'incomplete', sourceCount: 2, localCount: null, missingCount: null,
        writeProgress: { phase: 'interrupted', committedCreated: 1, pending: 1, countsExact: true,
          failedDocument: { docType: 'invoice', docNo: String(failedNo) }, recovery: 'retry_full_source_scan' } } });
    expect(result.durationMs).toBeGreaterThan(0);
    expect(touchLastSync).not.toHaveBeenCalled();
    const committed = await db.fiscalDocument.findFirstOrThrow({ where: { tenantId, docNo: String(firstNo) } });
    expect(await db.fiscalDocument.count({ where: { tenantId, docNo: { in: [String(firstNo), String(failedNo)] } } })).toBe(1);
    const durable = await withDatabase(db).getLatestDocumentRun(tenantId);
    expect(durable).toMatchObject({ status: 'failed', recordsTotal: 2, recordsCreated: 1, recordsUpdated: 0,
      reportJson: expect.objectContaining({ outcome: 'incomplete', sourceCount: 2, localCount: null }) });
    expect((durable!.reportJson as { durationMs: number }).durationMs).toBeGreaterThan(0);
    const replay = (await withDatabase(db).runSync(tenantId, ['documents']))[0];
    expect(replay).toMatchObject({ recordsTotal: 2, recordsCreated: 1, recordsUpdated: 1 });
    expect(replay.errorNote).toBeUndefined();
    expect((await db.fiscalDocument.findFirstOrThrow({ where: { tenantId, docNo: String(firstNo) } })).id).toBe(committed.id);
    expect(await db.fiscalDocument.count({ where: { tenantId, docNo: { in: [String(firstNo), String(failedNo)] } } })).toBe(2);
    expect(await db.finBalanceEntry.count({ where: { tenantId } })).toBe(0);
    expect(await db.finBalanceEvent.count({ where: { tenantId } })).toBe(0);
  });

  it.each([false, true])('preserves atomic progress when the final receipt fails (failure receipt unavailable=%s)', async (failFailureReceipt) => {
    const docNo = ++nextDocNo;
    getDocuments.mockResolvedValue({ status: true, docs: [source(docNo)] });
    const faulted = new Proxy(db, { get(target, property) {
      if (property === 'externalSyncLog') return new Proxy(target.externalSyncLog, { get(model, method) {
        if (method === 'update') return async (args: Prisma.ExternalSyncLogUpdateArgs) => {
          if (args.data.status === 'done' || (failFailureReceipt && args.data.status === 'failed')) throw new Error('synthetic final receipt unavailable');
          return model.update(args);
        };
        return Reflect.get(model, method, model);
      } });
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    const result = (await withDatabase(faulted).runSync(tenantId, ['documents']))[0];
    expect(result).toMatchObject({ recordsTotal: 1, recordsCreated: 1, receiptPersisted: !failFailureReceipt,
      report: { outcome: 'incomplete' } });
    expect(result.durationMs).toBeGreaterThan(0);
    expect(touchLastSync).not.toHaveBeenCalled();
    const durable = await withDatabase(db).getLatestDocumentRun(tenantId);
    expect(durable).toMatchObject({ status: failFailureReceipt ? 'running' : 'failed', recordsTotal: 1, recordsCreated: 1,
      reportJson: expect.objectContaining({ outcome: 'incomplete' }) });
    const replay = (await withDatabase(db).runSync(tenantId, ['documents']))[0];
    expect(replay).toMatchObject({ recordsCreated: 0, recordsUpdated: 1 });
    expect(await db.fiscalDocument.count({ where: { tenantId, docNo: String(docNo) } })).toBe(1);
  });

  it('does not overwrite a committed progress receipt after lost commit acknowledgement and unavailable recovery read', async () => {
    const firstNo = ++nextDocNo, secondNo = ++nextDocNo;
    getDocuments.mockResolvedValue({ status: true, docs: [source(firstNo), source(secondNo)] });
    const faulted = new Proxy(db, { get(target, property) {
      if (property === '$transaction') return async (operation: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
        await target.$transaction(operation);
        throw new Error('synthetic lost commit acknowledgement');
      };
      if (property === 'externalSyncLog') return new Proxy(target.externalSyncLog, { get(model, method) {
        if (method === 'findFirst') return async () => { throw new Error('synthetic recovery read unavailable'); };
        return Reflect.get(model, method, model);
      } });
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    const result = (await withDatabase(faulted).runSync(tenantId, ['documents']))[0];
    expect(result).toMatchObject({ errorNote: 'ICOUNT_SYNC_PERSISTENCE_UNKNOWN', receiptPersisted: false,
      report: { outcome: 'incomplete', writeProgress: { countsExact: false, pending: null } } });
    expect(touchLastSync).not.toHaveBeenCalled();
    const receipts = await db.externalSyncLog.findMany({ where: { tenantId, provider: 'icount', entityType: 'documents' }, select: { id: true } });
    expect(receipts).toHaveLength(1);
    // The public history lookup must choose by start time even when the older receipt was inserted last.
    await db.externalSyncLog.create({ data: { tenantId, provider: 'icount', entityType: 'documents', status: 'done', startedAt: new Date('2000-01-01T00:00:00Z') } });
    const durable = await withDatabase(db).getLatestDocumentRun(tenantId);
    expect(durable).toMatchObject({
      id: receipts[0]!.id, status: 'failed', errorNote: 'ICOUNT_SYNC_PERSISTENCE_UNKNOWN',
      recordsTotal: 2, recordsCreated: 1, recordsUpdated: 0,
      reportJson: { writeProgress: { phase: 'applying', committedCreated: 1, committedUpdated: 0, pending: 1, countsExact: true } },
    });
    const documents = () => db.fiscalDocument.findMany({
      where: { tenantId, docNo: { in: [String(firstNo), String(secondNo)] } },
      select: { id: true, docNo: true },
    });
    const committed = await documents();
    expect(committed).toEqual([{ id: expect.any(String), docNo: String(firstNo) }]);
    expect((await withDatabase(db).runSync(tenantId, ['documents']))[0]).toMatchObject({ recordsCreated: 1, recordsUpdated: 1 });
    const replayed = await documents();
    expect(replayed).toHaveLength(2);
    expect(replayed).toEqual(expect.arrayContaining([committed[0], { id: expect.any(String), docNo: String(secondNo) }]));
  });
});

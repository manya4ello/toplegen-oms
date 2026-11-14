import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { normalizeICountDocument } from '../icount/icount-document';
import { parseClientLedgerReport, projectICountClientStatement } from '../icount/icount-client-ledger';
import { SyncService } from './sync.service';

const enabled = process.env.ICOUNT_SYNC_PG_TESTS === 'true';
const databaseUrl = process.env.TEST_POSTGRES_URL;
if (enabled && (!databaseUrl || !['localhost', '127.0.0.1'].includes(new URL(databaseUrl).hostname))) throw new Error('Disposable localhost PostgreSQL required');
const pg = enabled ? describe : describe.skip;
jest.setTimeout(30_000);

pg('external iCount statement summary persistence', () => {
  const tenantId = `icount-ledger-${randomUUID()}`, otherTenant = `icount-foreign-${randomUUID()}`;
  const getDocuments = jest.fn(), getLedgerClientIds = jest.fn(), getClientLedger = jest.fn(), touchLastSync = jest.fn();
  const oldUrl = process.env.DATABASE_URL, oldAuto = process.env.DATABASE_AUTO_CONNECT;
  let db: PrismaService, companyId: string, secondCompanyId: string;
  const docNo = Math.floor(Date.now() / 1000);
  const doc = normalizeICountDocument({ doctype: 'invoice', docnum: docNo, dateissued: '2025-01-01', client_id: '77',
    currency_code: 'ILS', totalwithvat: '100', totalpaid: '0', remainingsum: '100', is_cancelled: false });
  const statement = (clientId = '77') => ({ opening_balance: '0', opening_balance_date: '1900-01-01',
    total_debit: clientId === '77' ? '100' : '0', total_credit: clientId === '77' ? '50' : '0',
    closing_balance: clientId === '77' ? '-50' : '0', closing_balance_date: clientId === '77' ? '2025-01-01' : '1900-01-01',
    ledger_entries: clientId === '77' ? [
      { entry_type: 'doc', entry_date: '2025-01-01', doctype: 'invoice', docnum: docNo, debit_sum: '100', credit_sum: '0', balance: '-100', details: 'DO NOT STORE THIS' },
      { entry_type: 'open_credit', entry_date: '2025-01-01', debit_sum: '0', credit_sum: '20', balance: '-80' },
      { entry_type: 'movement', entry_date: '2025-01-01', debit_sum: '0', credit_sum: '30', balance: '-50' },
    ] : [] });
  const service = (database = db) => new SyncService(database,
    { authenticate: jest.fn().mockResolvedValue({ cid: 'synthetic' }), getDocuments, getLedgerClientIds, getClientLedger } as never,
    { getCredentials: jest.fn().mockResolvedValue({ cid: 'synthetic' }), touchLastSync } as never, { reloadFromPrisma: jest.fn() } as never);

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl; process.env.DATABASE_AUTO_CONNECT = 'true';
    db = new PrismaService({ getTenantId: () => tenantId } as never); await db.connectIfConfigured();
    const company = await db.crmCompany.create({ data: { tenantId, legalName: 'Synthetic ledger customer', displayName: 'Synthetic ledger customer',
      externalSource: 'icount', externalId: '77', roles: { create: [{ roleType: 'customer' }, { roleType: 'supplier' }] } } });
    companyId = company.id;
    const second = await db.crmCompany.create({ data: { tenantId, legalName: 'Synthetic second customer', displayName: 'Synthetic second customer',
      externalSource: 'icount', externalId: '88', roles: { create: { roleType: 'customer' } } } });
    secondCompanyId = second.id;
    await db.crmCompany.create({ data: { tenantId: otherTenant, legalName: 'Foreign same client', displayName: 'Foreign same client', externalSource: 'icount', externalId: '77', roles: { create: { roleType: 'customer' } } } });
  });
  beforeEach(async () => {
    jest.clearAllMocks();
    await db.externalSyncLog.deleteMany({ where: { tenantId } }); await db.fiscalDocument.deleteMany({ where: { tenantId } });
    getDocuments.mockResolvedValue({ status: true, docs: [doc] });
    getLedgerClientIds.mockResolvedValue(['77']); getClientLedger.mockImplementation(async (_session, id) => statement(id));
  });
  afterAll(async () => {
    if (db) {
      await db.externalSyncLog.deleteMany({ where: { tenantId: { in: [tenantId, otherTenant] } } });
      await db.fiscalDocument.deleteMany({ where: { tenantId } });
      await db.crmCompanyRole.deleteMany({ where: { company: { tenantId: { in: [tenantId, otherTenant] } } } });
      await db.crmCompany.deleteMany({ where: { tenantId: { in: [tenantId, otherTenant] } } }); await db.$disconnect();
    }
    if (oldUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = oldUrl;
    if (oldAuto === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = oldAuto;
  });

  it('persists only a sealed compact summary, survives restart/readback and replays without native AR effects', async () => {
    const result = (await service().runSync(tenantId, ['documents']))[0];
    expect(result).toMatchObject({ recordsCreated: 1, receiptPersisted: true, report: { outcome: 'matched',
      clientLedger: { phase: 'verified', outcome: 'matched', sourceClientCount: 1, clients: [{ companyId, mapping: 'mapped',
        source: { closing: '-50' }, computed: { closing: '-50' }, entryCount: 3, kindCounts: { doc: 1, open_credit: 1, movement: 1 } }] } } });
    expect(touchLastSync).toHaveBeenCalledTimes(1);
    const latest = await service().getLatestDocumentRun(tenantId);
    const report = latest!.reportJson as Record<string, unknown>;
    expect(parseClientLedgerReport(report.clientLedger)).not.toBeNull();
    expect(JSON.stringify(report)).not.toMatch(/ledger_entries|DO NOT STORE THIS|currency_rate|"entries":/);
    expect(Buffer.byteLength(JSON.stringify(report.clientLedger))).toBeLessThan(256 * 1024);
    expect(projectICountClientStatement(report, companyId, '77', latest!)).toMatchObject({ available: true, receiptConfirmed: true,
      outcome: 'matched', currencyBasis: 'provider_base', currencyCode: null, source: { closing: '-50' } });
    expect(projectICountClientStatement(report, secondCompanyId, '77', latest!).available).toBe(false);
    expect((await service().runSync(tenantId, ['documents']))[0]).toMatchObject({ recordsCreated: 0, recordsUpdated: 1 });
    expect(await db.fiscalDocument.count({ where: { tenantId } })).toBe(1);
    expect(await db.finBalanceEntry.count({ where: { tenantId } })).toBe(0);
    expect(await db.finBalanceEvent.count({ where: { tenantId } })).toBe(0);
  });

  it('keeps committed document counts and complete first-client evidence when the second source request fails, then safely retries', async () => {
    getLedgerClientIds.mockResolvedValue(['77', '88']);
    getClientLedger.mockImplementation(async (_session, id) => { if (id === '88') throw new Error('provider private payload'); return statement(id); });
    const result = (await service().runSync(tenantId, ['documents']))[0];
    expect(result).toMatchObject({ recordsCreated: 1, receiptPersisted: true, report: { outcome: 'matched', clientLedger: {
      outcome: 'incomplete', attemptedCount: 2, clients: [{ outcome: 'matched', source: { closing: '-50' } }, { outcome: 'incomplete', source: null }] } } });
    expect(touchLastSync).not.toHaveBeenCalled();
    expect(JSON.stringify(await service().getLogs(tenantId))).not.toContain('provider private payload');
    getClientLedger.mockImplementation(async (_session, id) => statement(id));
    expect((await service().runSync(tenantId, ['documents']))[0]).toMatchObject({ recordsCreated: 0, recordsUpdated: 1,
      report: { clientLedger: { outcome: 'matched' } } });
    expect(await db.fiscalDocument.count({ where: { tenantId } })).toBe(1);
  });

  it('uses the captured source end date for both mirrors even when search and persistence span midnight', async () => {
    getDocuments.mockResolvedValue({ status: true, docs: [doc], scanThroughDate: '2026-11-03' });
    const result = (await service().runSync(tenantId, ['documents']))[0];
    expect(result.report).toMatchObject({ throughDate: '2026-11-03', clientLedger: {
      requestedPeriod: { startDate: '1900-01-01', endDate: '2026-11-03' } } });
    expect(getClientLedger).toHaveBeenCalledWith(expect.anything(), '77', '1900-01-01', '2026-11-03', expect.anything());
  });

  it('reports source drift and wrong-sign mismatches without advancing success or rewriting native debt', async () => {
    getLedgerClientIds.mockResolvedValueOnce(['77']).mockResolvedValueOnce(['77', '88']);
    expect((await service().runSync(tenantId, ['documents']))[0].report?.clientLedger)
      .toMatchObject({ outcome: 'incomplete', clientSetStable: false, reasons: ['ICOUNT_LEDGER_CLIENT_DRIFT'] });
    getLedgerClientIds.mockResolvedValue(['77']);
    getClientLedger.mockResolvedValue({ ...statement(), closing_balance: '50' });
    expect((await service().runSync(tenantId, ['documents']))[0].report?.clientLedger)
      .toMatchObject({ outcome: 'mismatch', clients: [{ differenceCount: 2 }] });
    expect(touchLastSync).not.toHaveBeenCalled();
    expect(await db.finBalanceEntry.count({ where: { tenantId } })).toBe(0);
  });

  it('rejects unmapped, supplier-only and ambiguous customer identities without CRM creation', async () => {
    const before = await db.crmCompany.count({ where: { tenantId } });
    getLedgerClientIds.mockResolvedValue(['99']); getClientLedger.mockResolvedValue(statement('99'));
    expect((await service().runSync(tenantId, ['documents']))[0].report?.clientLedger?.clients[0])
      .toMatchObject({ mapping: 'unmapped', companyId: null, outcome: 'incomplete' });
    const extra = await db.crmCompany.create({ data: { tenantId, legalName: 'Synthetic supplier', displayName: 'Synthetic supplier',
      externalSource: 'icount', externalId: '99', roles: { create: { roleType: 'supplier' } } } });
    try {
      expect((await service().runSync(tenantId, ['documents']))[0].report?.clientLedger?.clients[0]).toMatchObject({ mapping: 'not_customer' });
      await db.crmCompanyRole.create({ data: { companyId: extra.id, roleType: 'customer' } });
      await db.crmCompany.update({ where: { id: extra.id }, data: { externalId: '88' } });
      getLedgerClientIds.mockResolvedValue(['88']); getClientLedger.mockResolvedValue(statement('88'));
      expect((await service().runSync(tenantId, ['documents']))[0].report?.clientLedger?.clients[0])
        .toMatchObject({ mapping: 'ambiguous', companyId: null, outcome: 'incomplete' });
      expect(await db.crmCompany.count({ where: { tenantId } })).toBe(before + 1);
    } finally { await db.crmCompanyRole.deleteMany({ where: { companyId: extra.id } }); await db.crmCompany.delete({ where: { id: extra.id } }); }
    expect(touchLastSync).not.toHaveBeenCalled();
  });

  it('preserves document effects and truthful summary state on lost summary-write acknowledgement', async () => {
    let injected = false;
    const faulted = new Proxy(db, { get(target, property) {
      if (property === 'externalSyncLog') return new Proxy(target.externalSyncLog, { get(model, method) {
        if (method === 'update') return async (args: Prisma.ExternalSyncLogUpdateArgs) => {
          const value = await model.update(args);
          const report = args.data.reportJson as Record<string, unknown> | undefined;
          if (!injected && report?.clientLedger && (report.clientLedger as { phase: string }).phase === 'summary_persisted') {
            injected = true; throw new Error('synthetic lost summary acknowledgement');
          }
          return value;
        };
        return Reflect.get(model, method, model);
      } });
      const value = Reflect.get(target, property, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
    const result = (await service(faulted).runSync(tenantId, ['documents']))[0];
    expect(result).toMatchObject({ recordsCreated: 1, recordsTotal: 1, report: { outcome: 'incomplete',
      clientLedger: { phase: 'summary_persisted' } } });
    expect(touchLastSync).not.toHaveBeenCalled();
    const latest = await service().getLatestDocumentRun(tenantId);
    expect(latest).toMatchObject({ status: 'failed', recordsCreated: 1 });
    expect(projectICountClientStatement(latest!.reportJson, companyId, '77', latest!).outcome).toBe('incomplete');
    expect((await service().runSync(tenantId, ['documents']))[0]).toMatchObject({ recordsCreated: 0, recordsUpdated: 1 });
    expect(await db.fiscalDocument.count({ where: { tenantId } })).toBe(1);
  });
});

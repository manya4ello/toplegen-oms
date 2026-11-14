import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { ledgerHash, newClientLedgerReport, sealLedgerSummary, validateClientLedger } from '../icount/icount-client-ledger';
import { SyncService } from './sync.service';

const enabled = process.env.ICOUNT_SYNC_PG_TESTS === 'true';
const databaseUrl = process.env.TEST_POSTGRES_URL;
if (enabled && (!databaseUrl || !['localhost', '127.0.0.1'].includes(new URL(databaseUrl).hostname))) throw new Error('Disposable localhost PostgreSQL required');
const pg = enabled ? describe : describe.skip;
jest.setTimeout(30_000);

pg('admin statement labels are a current read projection only', () => {
  const tenantId = `ledger-labels-${randomUUID()}`, foreignTenant = `ledger-labels-foreign-${randomUUID()}`;
  const oldUrl = process.env.DATABASE_URL, oldAuto = process.env.DATABASE_AUTO_CONNECT;
  let db: PrismaService, companyId: string, logId: string;
  const service = () => new SyncService(db, {} as never, {} as never, {} as never);
  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl; process.env.DATABASE_AUTO_CONNECT = 'true';
    db = new PrismaService({ getTenantId: () => tenantId } as never); await db.connectIfConfigured();
    const company = await db.crmCompany.create({ data: { tenantId, legalName: 'Synthetic customer', displayName: 'Old synthetic label',
      externalSource: 'icount', externalId: '77', roles: { create: [{ roleType: 'customer' }, { roleType: 'supplier' }] } } });
    companyId = company.id;
    await db.crmCompany.create({ data: { tenantId: foreignTenant, legalName: 'Foreign synthetic customer', displayName: 'FOREIGN LABEL MUST NOT APPEAR',
      externalSource: 'icount', externalId: '77', roles: { create: { roleType: 'customer' } } } });
    await db.crmCompany.create({ data: { tenantId, legalName: 'Synthetic supplier', displayName: 'SUPPLIER LABEL MUST NOT APPEAR',
      externalSource: 'icount', externalId: '78', roles: { create: { roleType: 'supplier' } } } });
    const child = newClientLedgerReport('2026-10-01', '2026-10-31');
    child.clients = ['77', '78'].map((id) => {
      const { summary } = validateClientLedger({ opening_balance: '0', opening_balance_date: '2026-10-01', total_debit: '0', total_credit: '0',
        closing_balance: '0', closing_balance_date: '2026-10-01', ledger_entries: [] }, id, '2026-10-01', '2026-10-31', '2026-11-04T10:00:00Z');
      summary.companyId = id === '77' ? companyId : null; summary.mapping = id === '77' ? 'mapped' : 'unmapped';
      summary.outcome = id === '77' ? 'matched' : 'incomplete'; return sealLedgerSummary(summary);
    });
    Object.assign(child, { phase: 'verified', outcome: 'incomplete', sourceClientCount: 2, attemptedCount: 2, notAttemptedCount: 0, clientSetStable: true });
    const reportJson = { version: 1, scope: 'imported_document_mirror', nativeLedgerCompared: false, outcome: 'matched', clientLedger: child };
    const log = await db.externalSyncLog.create({ data: { tenantId, provider: 'icount', entityType: 'documents', status: 'done',
      reportJson: reportJson as unknown as Prisma.InputJsonValue } }); logId = log.id;
  });
  afterAll(async () => {
    if (db) {
      await db.externalSyncLog.deleteMany({ where: { tenantId } });
      await db.crmCompanyRole.deleteMany({ where: { company: { tenantId: { in: [tenantId, foreignTenant] } } } });
      await db.crmCompany.deleteMany({ where: { tenantId: { in: [tenantId, foreignTenant] } } }); await db.$disconnect();
    }
    if (oldUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = oldUrl;
    if (oldAuto === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = oldAuto;
  });
  const presentations = (row: { reportJson: Prisma.JsonValue | null } | null) =>
    (row!.reportJson as { clientLedger: { clients: Array<{ sourceClientId: string; presentation: { binding: string; companyDisplayName: string | null; companyId: string | null } }> } }).clientLedger.clients;

  it('shows current exact customer labels with one batch, without persisting labels or leaking supplier/foreign names', async () => {
    const before = await db.externalSyncLog.findUniqueOrThrow({ where: { id: logId } });
    await db.crmCompany.update({ where: { id: companyId }, data: { displayName: 'Current synthetic customer' } });
    const lookup = jest.spyOn(db.crmCompany, 'findMany');
    try {
      const current = await service().getLatestDocumentRun(tenantId);
      expect(lookup).toHaveBeenCalledTimes(1);
      expect(lookup).toHaveBeenCalledWith({ where: { tenantId, externalSource: 'icount', externalId: { in: ['77', '78'] }, roles: { some: { roleType: 'customer' } } },
        select: { id: true, externalId: true, displayName: true } });
      expect(presentations(current)).toEqual(expect.arrayContaining([
        expect.objectContaining({ sourceClientId: '77', presentation: { binding: 'confirmed', companyDisplayName: 'Current synthetic customer', companyId } }),
        expect.objectContaining({ sourceClientId: '78', presentation: { binding: 'unmapped', companyDisplayName: null, companyId: null } }),
      ]));
      expect(JSON.stringify(current)).not.toMatch(/FOREIGN LABEL|SUPPLIER LABEL|Old synthetic label/);
      lookup.mockClear();
      const history = await service().getLogs(tenantId);
      expect(lookup).toHaveBeenCalledTimes(1);
      expect(presentations(history[0])[0].presentation.companyDisplayName).toBe('Current synthetic customer');
      const after = await db.externalSyncLog.findUniqueOrThrow({ where: { id: logId } });
      expect(after.reportJson).toEqual(before.reportJson);
      expect(ledgerHash(after.reportJson)).toBe(ledgerHash(before.reportJson));
      expect(JSON.stringify(after.reportJson)).not.toContain('Current synthetic customer');
    } finally { lookup.mockRestore(); }
  });

  it('does not label/link an ambiguous or changed binding as a freshly confirmed customer', async () => {
    const duplicate = await db.crmCompany.create({ data: { tenantId, legalName: 'Duplicate synthetic customer', displayName: 'DUPLICATE LABEL MUST NOT APPEAR',
      externalSource: 'icount', externalId: '77', roles: { create: { roleType: 'customer' } } } });
    try {
      expect(presentations(await service().getLatestDocumentRun(tenantId))[0].presentation)
        .toEqual({ binding: 'ambiguous', companyId: null, companyDisplayName: null });
      await db.crmCompany.update({ where: { id: companyId }, data: { externalId: '999' } });
      expect(presentations(await service().getLatestDocumentRun(tenantId))[0].presentation)
        .toEqual({ binding: 'changed', companyId: null, companyDisplayName: null });
      const raw = await db.externalSyncLog.findUniqueOrThrow({ where: { id: logId } });
      expect(JSON.stringify(raw.reportJson)).not.toContain('presentation');
      expect(await db.finBalanceEntry.count({ where: { tenantId } })).toBe(0);
      expect(await db.finBalanceEvent.count({ where: { tenantId } })).toBe(0);
    } finally {
      await db.crmCompany.update({ where: { id: companyId }, data: { externalId: '77' } });
      await db.crmCompanyRole.deleteMany({ where: { companyId: duplicate.id } }); await db.crmCompany.delete({ where: { id: duplicate.id } });
    }
  });
});

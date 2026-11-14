import { Prisma } from '@prisma/client';
import { PortalService } from './portal.service';
import type { PortalPrincipal } from './portal-auth.service';

const p = { activeTenantId: 'tenant-a', companyId: 'company-a' } as PortalPrincipal;
const now = new Date('2026-10-25T10:00:00Z');
const recent = new Date('2026-10-24T10:00:00Z');
function setup() {
  const db = {
    connectionEnabled: true,
    salesRfq: { findMany: jest.fn().mockResolvedValue([]) },
    salesOrder: { findMany: jest.fn().mockResolvedValue([]) },
    salesIntakeThread: { findMany: jest.fn().mockResolvedValue([]) },
    finBalanceEvent: { findMany: jest.fn().mockResolvedValue([]) },
    trialCase: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const service = new PortalService(db as never, {} as never, {} as never, {} as never, {} as never, {} as never);
  jest.spyOn(service as never, 'portalQuotationRows' as never).mockResolvedValue([] as never);
  jest.spyOn(service, 'getMyBalance').mockResolvedValue({ state: 'unavailable', summary: { totalDebt: null, overdueDebt: null, currencyCode: null, entryCount: 0, currencyGroups: [], sourceUpdatedAt: null } } as never);
  return { db, service };
}
function receipt() {
  return {
    tenantId: p.activeTenantId, eventType: 'settled', sourceType: 'fiscal_document', sourceId: 'receipt', sourceFiscalDocumentId: 'receipt',
    signedAmount: new Prisma.Decimal('-25'), currencyCode: 'USD', occurredAt: recent,
    balanceEntry: { tenantId: p.activeTenantId, companyId: p.companyId, kind: 'receivable', currencyCode: 'USD', sourceSalesOrderId: 'order' },
    sourceFiscalDocument: { id: 'receipt', tenantId: p.activeTenantId, companyId: p.companyId, status: 'issued', docType: 'receipt', currencyCode: 'USD', totalAmount: new Prisma.Decimal('25'), entityType: 'sales_order', entityId: 'order' },
  };
}
describe('FEAT103 portal activity and RFQ context', () => {
  beforeEach(() => jest.useFakeTimers().setSystemTime(now));
  afterEach(() => jest.useRealTimers());

  it('shows only receipt-backed settlement and issued trial with minimal metadata', async () => {
    const { db, service } = setup();
    db.finBalanceEvent.findMany.mockResolvedValue([receipt()]);
    db.trialCase.findMany.mockResolvedValue([{ tenantId: p.activeTenantId, clientCompanyId: p.companyId, caseNo: 'TRIAL-1', issuedAt: new Date('2026-10-25T09:00:00Z') }]);
    const result = await service.getMyOverview(p);
    expect(result.recentActivity).toEqual([
      { icon: 'box', tone: 'info', messageKey: 'trial_issued', title: 'Trial issued', meta: 'TRIAL-1', at: '2026-10-25T09:00:00.000Z' },
      { icon: 'invoice', tone: 'success', messageKey: 'settlement_recorded', title: 'Settlement recorded', meta: 'USD 25.00', at: recent.toISOString() },
    ]);
    expect(db.finBalanceEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ tenantId: p.activeTenantId, balanceEntry: { tenantId: p.activeTenantId, companyId: p.companyId, kind: 'receivable' }, occurredAt: { gt: new Date('2026-10-18T10:00:00Z'), lte: now } }) }));
  });

  it.each(['credit', 'manual', 'future', 'old', 'foreign-event', 'foreign-entry', 'foreign-document', 'wrong-document-currency', 'wrong-entry-currency', 'cancelled', 'invoice', 'wrong-order', 'wrong-amount', 'wrong-source'])('excludes %s from settlement activity', async (variant) => {
    const { db, service } = setup(); const event = receipt();
    if (variant === 'credit') event.eventType = 'return_credit';
    if (variant === 'manual') event.sourceType = 'manual';
    if (variant === 'future') event.occurredAt = new Date('2026-10-26');
    if (variant === 'old') event.occurredAt = new Date('2026-10-17');
    if (variant === 'foreign-event') event.tenantId = 'other';
    if (variant === 'foreign-entry') event.balanceEntry.companyId = 'other';
    if (variant === 'foreign-document') event.sourceFiscalDocument.companyId = 'other';
    if (variant === 'wrong-document-currency') event.sourceFiscalDocument.currencyCode = 'EUR';
    if (variant === 'wrong-entry-currency') event.balanceEntry.currencyCode = 'EUR';
    if (variant === 'cancelled') event.sourceFiscalDocument.status = 'cancelled';
    if (variant === 'invoice') event.sourceFiscalDocument.docType = 'tax_invoice';
    if (variant === 'wrong-order') event.sourceFiscalDocument.entityId = 'other';
    if (variant === 'wrong-amount') event.sourceFiscalDocument.totalAmount = new Prisma.Decimal(30);
    if (variant === 'wrong-source') event.sourceId = 'other';
    db.finBalanceEvent.findMany.mockResolvedValue([event]);
    expect((await service.getMyOverview(p)).recentActivity).toEqual([]);
  });

  it('excludes foreign/future trials and preserves descending top five', async () => {
    const { db, service } = setup();
    db.trialCase.findMany.mockResolvedValue([
      ...Array.from({ length: 6 }, (_, i) => ({ tenantId: p.activeTenantId, clientCompanyId: p.companyId, caseNo: `T-${i}`, issuedAt: new Date(now.getTime() - (i + 1) * 60000) })),
      { tenantId: 'other', clientCompanyId: p.companyId, caseNo: 'foreign', issuedAt: recent },
      { tenantId: p.activeTenantId, clientCompanyId: 'other', caseNo: 'foreign-company', issuedAt: recent },
      { tenantId: p.activeTenantId, clientCompanyId: p.companyId, caseNo: 'future', issuedAt: new Date('2026-10-26') },
    ]);
    expect((await service.getMyOverview(p)).recentActivity.map(a => a.meta)).toEqual(['T-0', 'T-1', 'T-2', 'T-3', 'T-4']);
  });

  it('batches RFQ channels, rejects foreign/unknown sources and never exports internal subject', async () => {
    const { db, service } = setup();
    db.salesRfq.findMany.mockResolvedValue(['own', 'foreign', 'unknown', 'no-company', null].map((sourceThreadId, i) => ({ id: `r${i}`, rfqNo: `R-${i}`, status: 'new', receivedAt: recent, lines: [], linkedQuotationsJson: [], sourceThreadId })));
    db.salesIntakeThread.findMany.mockResolvedValue([
      { id: 'own', tenantId: p.activeTenantId, companyId: p.companyId, sourceType: 'email', subject: 'PRIVATE' },
      { id: 'foreign', tenantId: 'other', companyId: p.companyId, sourceType: 'telegram' },
      { id: 'unknown', tenantId: p.activeTenantId, companyId: p.companyId, sourceType: 'secret-channel' },
      { id: 'no-company', tenantId: p.activeTenantId, companyId: null, sourceType: 'email' },
    ]);
    const result = await service.getMyRfqs(p);
    expect(result.items.map(r => r.channel)).toEqual(['email', null, null, null, null]);
    expect(result.items.every(r => r.subject === null)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    expect(db.salesIntakeThread.findMany).toHaveBeenCalledTimes(1);
    expect(db.salesIntakeThread.findMany).toHaveBeenCalledWith({ where: { tenantId: p.activeTenantId, companyId: p.companyId, id: { in: ['own', 'foreign', 'unknown', 'no-company'] } }, select: { id: true, tenantId: true, companyId: true, sourceType: true } });
  });

  it('counts only open requests and keeps an unknown balance unavailable on the overview', async () => {
    const { db, service } = setup();
    db.salesRfq.findMany.mockResolvedValue(['new', 'sourcing', 'closed', 'cancelled'].map((status, i) => ({ id: `r${i}`, rfqNo: `R-${i}`, status, receivedAt: recent, lines: [], linkedQuotations: [] })));
    const result = await service.getMyOverview(p);
    expect(result.summary).toMatchObject({ openRfqs: 2, outstandingBalance: null, currencyCode: null });
    expect(result.balance.state).toBe('unavailable');
  });

  it('propagates failed new source reads rather than returning an empty success', async () => {
    const { db, service } = setup(); db.trialCase.findMany.mockRejectedValue(new Error('unavailable'));
    await expect(service.getMyOverview(p)).rejects.toThrow('unavailable');
  });
});

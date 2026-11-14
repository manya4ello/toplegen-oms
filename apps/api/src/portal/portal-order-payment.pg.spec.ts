import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { PortalService } from './portal.service';
import type { PortalPrincipal } from './portal-auth.service';

const describePg = process.env.FEAT104_PG_TESTS === 'true' ? describe : describe.skip;
describePg('FEAT104 persisted payment projection', () => {
  const context = new TenantContextService(), tenantId = randomUUID(), companyId = randomUUID();
  let db: PrismaService, service: PortalService;
  const principal: PortalPrincipal = { portalUserId: randomUUID(), activeTenantId: tenantId, allTenantIds: [tenantId], companyId, companyName: 'Synthetic', name: 'Synthetic', email: 'synthetic@example.invalid', lang: 'en', canPlaceOrders: true };
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Owned PostgreSQL with tenant guard required');
    db = new PrismaService(context); await db.connectIfConfigured();
    await db.tenant.create({ data: { id: tenantId, slug: `feat104-${tenantId}`, name: 'Synthetic FEAT104', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await db.crmCompany.create({ data: { id: companyId, tenantId, legalName: 'Synthetic', displayName: 'Synthetic' } });
    service = new PortalService(wrapPrismaServiceWithTenantGuard(db), {} as never, {} as never, {} as never, context, {} as never);
  });
  afterAll(async () => {
    if (!db) return;
    await db.finBalanceEntry.deleteMany({ where: { tenantId } });
    await db.salesOrder.deleteMany({ where: { tenantId } });
    await db.crmCompany.deleteMany({ where: { tenantId } });
    await db.emailSecurityState.deleteMany({ where: { tenantId } });
    await db.tenant.deleteMany({ where: { id: tenantId } });
    await db.$disconnect();
  });
  async function order(status = 'closed', origin = 'legacy') {
    return db.salesOrder.create({ data: { tenantId, companyId, orderNo: `FEAT104-${randomUUID()}`, status, origin, customerCompanyName: 'Synthetic', responsibleUserName: 'Synthetic', currencyCode: 'USD', totalAmount: '100.00', promisedDate: origin === 'external_history' ? '' : '2030-01-01', ...(origin === 'external_history' ? { historicalFactsJson: { executionAssessment: 'executed' }, sourceType: 'customer_purchase_order', sourceIssuedAt: new Date('2020-01-01'), sourceDocumentHash: 'a'.repeat(64), sourceReferenceNormalized: randomUUID() } : {}), linkedQuotationNo: '', linkedRfqNo: '', paymentTerms: 'Net 30', incoterm: 'EXW', balanceSummary: 'Legacy text incorrectly says fully paid', nextAction: '', linesJson: [], fulfillmentJson: origin === 'external_history' ? { reservedQty: 0, procuredQty: 0, deliveredQty: 0, openQty: 0 } : {}, linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [] } });
  }
  it.each([null, '75.00', '0.00'])('uses persisted open amount %s, not closed or legacy text', async open => {
    const row = await order();
    if (open !== null) await db.finBalanceEntry.create({ data: { tenantId, companyId, companyName: 'Synthetic', kind: 'receivable', referenceType: 'sales_order', referenceNo: row.orderNo, sourceSalesOrderId: row.id, currencyCode: 'USD', amount: open, dueDate: '2020-01-01', status: open === '0.00' ? 'settled' : 'open', note: 'Synthetic', originalAmount: '100.00', openAmount: open, settledAmount: open === '75.00' ? '25.00' : open === '0.00' ? '100.00' : '105.00' } });
    const result = await context.run(tenantId, () => service.getMyOrder(row.id, principal));
    expect(result?.pipeline.find(step => step.key === 'paid')?.state).toBe(open === '0.00' ? 'done' : 'pending');
    expect(result?.paymentSummary).toMatchObject({ state: open === null ? 'unavailable' : 'available', outstanding: open, source: open === null ? null : 'finance_ledger' });
    if (open === '75.00') { expect(result?.paymentSummary.paid).toBe('25.00'); expect(result?.paymentSummary.overdueDays).toBeGreaterThan(0); }
    await expect(context.run(tenantId, () => service.getMyOrder(row.id, { ...principal, companyId: randomUUID() }))).resolves.toBeNull();
  });
  it('rejects negative ledger amounts without creating paid evidence', async () => {
    const row = await order();
    await expect(db.finBalanceEntry.create({ data: { tenantId, companyId, companyName: 'Synthetic', kind: 'receivable', referenceType: 'sales_order', referenceNo: row.orderNo, sourceSalesOrderId: row.id, currencyCode: 'USD', amount: '-5.00', dueDate: '2020-01-01', status: 'open', note: 'Rejected synthetic input', originalAmount: '100.00', openAmount: '-5.00', settledAmount: '105.00' } })).rejects.toThrow(/fin_balance_amounts_nonnegative/);
    expect(await db.finBalanceEntry.count({ where: { tenantId, sourceSalesOrderId: row.id } })).toBe(0);
    const result = await context.run(tenantId, () => service.getMyOrder(row.id, principal));
    expect(result?.paymentSummary).toMatchObject({ state: 'unavailable', outstanding: null, source: null });
    expect(result?.pipeline.find(step => step.key === 'paid')?.state).toBe('pending');
  });
  it('keeps historical orders outside operational pipeline', async () => {
    const row = await order('historical_executed', 'external_history');
    const result = await context.run(tenantId, () => service.getMyOrder(row.id, principal));
    expect(result?.pipeline).toEqual([]); expect(result?.paymentSummary.state).toBe('unavailable');
  });
});


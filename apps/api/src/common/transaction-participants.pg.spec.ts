import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { QuotationsService } from '../quotations/quotations.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { VatService } from '../vat/vat.service';
import type { AuthUser } from '../auth/auth.types';
import type { QuotationRevision } from '../quotations/quotations.types';
import { quotationRevisionSnapshotHash } from '../quotations/quotation-revision-snapshot';
import type { ParticipantsInput } from './transaction-participants';

jest.setTimeout(60_000);
const pg = process.env.FEAT131_PG_TESTS === 'true' && process.env.DATABASE_URL ? describe : describe.skip;
pg('FEAT-131 participants durable lifecycle', () => {
  const tenantId = randomUUID(), actor = { id: randomUUID(), tenantId, login: 'roles@example.test', displayName: 'Roles test', roles: ['admin'], permissions: ['pricing.view_sensitive'] } as AuthUser;
  const context = { getTenantId: () => tenantId };
  const dealer = randomUUID(), customer = randomUUID(), other = randomUUID();
  const rfqId = randomUUID(), quotationId = randomUUID();
  const input: ParticipantsInput = { scheme: 'customer_quote_dealer_order', dealer, endCustomer: customer, quoteRecipient: customer, buyerPayer: dealer, shipTo: customer, pricingParty: dealer };
  const oldAuto = process.env.DATABASE_AUTO_CONNECT;
  let db: PrismaService, audit: AuditService, rfqs: RfqsService, quotes: QuotationsService, orders: SalesOrdersService;
  const revision: QuotationRevision = { revisionId: `${quotationId}-r1`, revisionNo: 1, status: 'draft', createdAt: new Date().toISOString(), sentAt: null, currencyCode: 'USD', exchangeRateAtQuote: '1', validUntil: '2099-12-31', incoterm: 'EXW', paymentTerms: 'Net 30', subtotal: 'USD 100.00', totalAmount: 'USD 100.00',
    vat: { basis: 'domestic', ruleId: null, label: 'VAT', ratePct: 0, resolvedAt: '2026-10-16' },
    lines: [{ id: randomUUID(), requestedText: 'Synthetic part', productName: null, quantity: 1, uom: 'pcs', costPrice: 'USD 20.00', unitPrice: 'USD 100.00', lineTotal: 'USD 100.00', marginBand: 'healthy' }] };
  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    db = new PrismaService(context as never); await db.connectIfConfigured();
    await db.tenant.create({ data: { id: tenantId, name: 'Disposable roles', slug: tenantId, trialEndsAt: new Date('2099-01-01') } });
    await db.authUser.create({ data: { id: actor.id, tenantId, login: `${actor.id}@example.test`, displayName: actor.displayName, rolesJson: [] } });
    for (const [id, displayName] of [[dealer, 'Synthetic dealer'], [customer, 'Synthetic customer'], [other, 'Other customer']] as const) await db.crmCompany.create({ data: { id, tenantId, displayName, legalName: displayName, isActive: true } });
    await db.salesRfq.create({ data: { id: rfqId, tenantId, rfqNo: 'ROLES-RFQ', requesterCompanyId: customer, requesterCompanyName: 'Synthetic customer', responsibleUserName: actor.displayName, status: 'new', receivedAt: new Date() } });
    await db.salesQuotation.create({ data: { id: quotationId, tenantId, quotationNo: 'ROLES-QUOTE', requesterCompanyId: customer, requesterCompanyName: 'Synthetic customer', responsibleUserName: actor.displayName, status: 'draft', currentRevisionNo: 1, currencyCode: 'USD', totalAmount: 'USD 100.00', validUntil: '2099-12-31', revisionsJson: [revision] as unknown as Prisma.InputJsonValue, timelineJson: [] } });
    audit = new AuditService(db, context as never, { get: () => undefined } as never);
    rfqs = new RfqsService({} as never, db, audit, {} as never, context as never, {} as never);
    quotes = new QuotationsService(rfqs, db, {} as never, audit,
      { getMinimumMarginPct: () => 10, getPricingForLine: jest.fn().mockResolvedValue({ costPrice: 20, sellingPrice: 100, markupPct: 400, marginPct: 80, belowMinMargin: false, appliedRule: null }) } as never,
      { createAlert: jest.fn(), resolveByEntity: jest.fn() } as never, context as never, { createHandoff: jest.fn() } as never,
      { getRateForDate: jest.fn().mockResolvedValue('1') } as never, new VatService(db, context as never));
    orders = new SalesOrdersService(db, quotes, audit, {} as never, {} as never, context as never, { notifyOrderStatusChange: jest.fn() } as never, { createHandoff: jest.fn() } as never);
  });
  afterAll(async () => {
    if (db) {
      await db.salesOrder.deleteMany({ where: { tenantId } }); await db.salesQuotation.deleteMany({ where: { tenantId } }); await db.salesRfq.deleteMany({ where: { tenantId } });
      await db.authAuditEvent.deleteMany({ where: { tenantId } }); await db.authUser.deleteMany({ where: { tenantId } }); await db.crmCompany.deleteMany({ where: { tenantId } }); await db.tenant.deleteMany({ where: { id: tenantId } }); await db.$disconnect();
    }
    if (oldAuto === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = oldAuto;
  });
  it('persists RFQ identities, prevents stale/name-only overwrites and rolls audit failure back', async () => {
    const changed = await rfqs.updateParticipants(rfqId, { expectedVersion: 0, participants: input }, actor);
    expect(changed.rfq.participants?.buyerPayer.companyId).toBe(dealer);
    expect((await db.salesRfq.findUniqueOrThrow({ where: { id: rfqId } })).dealerCompanyId).toBe(dealer);
    await rfqs.reloadFromDb();
    expect((await rfqs.getRfqWorkspace(rfqId)).rfq.participantsVersion).toBe(1);
    await expect(rfqs.updateParticipants(rfqId, { expectedVersion: 0, participants: input }, actor)).rejects.toThrow();
    await expect(rfqs.updateRfq(rfqId, { dealerCompanyName: 'Unrelated' }, actor)).rejects.toThrow();
    const fail = jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('audit unavailable'));
    await expect(rfqs.updateParticipants(rfqId, { expectedVersion: 1, participants: { ...input, shipTo: other } }, actor)).rejects.toThrow(); fail.mockRestore();
    expect((await db.salesRfq.findUniqueOrThrow({ where: { id: rfqId } })).participantsVersion).toBe(1);
  });
  it('pins accepted roles, lines and totals despite a later draft; replay cannot claim a different revision', async () => {
    const changed = await quotes.updateParticipants(quotationId, { revisionId: revision.revisionId, revisionNo: 1, baseSnapshotHash: quotationRevisionSnapshotHash(revision), participants: input }, actor);
    // Public workspace may scrub pricing fields. Delivery snapshots originate
    // from durable canonical revisions, never from an actor projection.
    const saved = await db.salesQuotation.findUniqueOrThrow({ where: { id: quotationId } });
    const offered = (saved.revisionsJson as unknown as QuotationRevision[]).find(item => item.revisionId === changed.currentRevision.revisionId);
    if (!offered) throw new Error('Synthetic persisted revision missing');
    // Provider delivery is outside U1: persist the exact synthetic sent revision.
    offered.status = 'sent';
    await db.salesQuotation.update({ where: { id: quotationId }, data: { status: 'sent', revisionsJson: [offered] as unknown as Prisma.InputJsonValue, documentStatusLegal: 'sent' } });
    quotes.publishCommittedQuotation();
    await quotes.updateDocumentLegalStatus(quotationId, { documentStatusLegal: 'accepted', revisionId: offered.revisionId, revisionNo: 1, revisionSnapshotHash: quotationRevisionSnapshotHash(offered), documentAcceptedBy: 'Synthetic customer' }, actor);
    await quotes.createRevision(quotationId, actor);
    const source = await quotes.getConversionSource(quotationId);
    expect(source.currentRevision.revisionId).toBe(revision.revisionId);
    const target = { revisionId: source.currentRevision.revisionId, revisionNo: 1, revisionSnapshotHash: source.currentRevisionSnapshotHash };
    const order = await orders.createFromQuotation(quotationId, actor, undefined, target);
    expect(order.order.companyId).toBe(dealer);
    expect(order.order.totalAmount).toBe('USD 100.00');
    expect(order.order.participants?.quoteRecipient.companyId).toBe(customer);
    expect((await orders.createFromQuotation(quotationId, actor, undefined, target)).order.id).toBe(order.order.id);
    await expect(orders.createFromQuotation(quotationId, actor, undefined, { ...target, revisionNo: 2 })).rejects.toThrow();
    expect(await db.salesOrder.count({ where: { tenantId } })).toBe(1);
  });
});

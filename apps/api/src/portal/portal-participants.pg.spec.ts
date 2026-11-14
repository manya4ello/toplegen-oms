import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import type { TransactionParticipants } from '../common/transaction-participants';
import type { QuotationRevision } from '../quotations/quotations.types';
import { quotationRevisionSnapshotHash } from '../quotations/quotation-revision-snapshot';
import { QuotationDeliveryService } from '../quotations/quotation-delivery.service';
import { PortalService } from './portal.service';
import type { PortalPrincipal } from './portal-auth.service';

const pg = process.env.FEAT131_PG_TESTS === 'true' ? describe : describe.skip;
pg('FEAT-131 portal and delivery revision consumers', () => {
  const context = new TenantContextService(), tenantId = randomUUID(), oldRecipient = randomUUID(), recipient = randomUUID(), dealer = randomUUID(), quoteId = randomUUID();
  let db: PrismaService, portal: PortalService, delivery: QuotationDeliveryService;
  const mutate = jest.fn().mockResolvedValue(undefined);
  const actor = { id: randomUUID(), tenantId, login: 'synthetic@example.test', displayName: 'Synthetic', roles: ['admin'], permissions: ['quotation.manage', 'email.send'] };
  const principal = (companyId: string): PortalPrincipal => ({ portalUserId: randomUUID(), activeTenantId: tenantId, allTenantIds: [tenantId], companyId, companyName: 'Same name', name: 'Synthetic', email: 'synthetic@example.test', lang: 'en', canPlaceOrders: true });
  const party = (companyId: string) => ({ companyId, name: companyId });
  const roles = (companyId: string): TransactionParticipants => ({ schemaVersion: 1, scheme: 'customer_quote_dealer_order', dealer: party(dealer), endCustomer: party(companyId), quoteRecipient: party(companyId), buyerPayer: party(dealer), pricingParty: party(dealer), shipTo: party(dealer) });
  const revision = (no: number, company: string): QuotationRevision => ({ revisionId: `${quoteId}-r${no}`, revisionNo: no, status: 'sent', createdAt: '2026-01-01', sentAt: '2026-01-02', currencyCode: 'USD', exchangeRateAtQuote: '1', validUntil: '2099-01-01', incoterm: 'EXW', paymentTerms: 'Net 30', subtotal: `${no}0`, totalAmount: `${no}0`, participants: roles(company), lines: [] });
  const r1 = revision(1, oldRecipient), r2 = revision(2, recipient);
  const run = <T>(work: () => T) => context.run(tenantId, work);
  const documentIds: string[] = [];
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Isolated tenant-guard PostgreSQL required');
    db = new PrismaService(context); await db.connectIfConfigured();
    await db.tenant.create({ data: { id: tenantId, slug: `roles-u2-${tenantId}`, name: 'Synthetic', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    for (const id of [oldRecipient, recipient, dealer]) await db.crmCompany.create({ data: { id, tenantId, legalName: 'Same name', displayName: 'Same name' } });
    await db.salesQuotation.create({ data: { id: quoteId, tenantId, quotationNo: `U2-${quoteId}`, requesterCompanyId: dealer, requesterCompanyName: 'Wrong header recipient', currentRevisionNo: 2, status: 'sent', responsibleUserName: 'Manager', currencyCode: 'USD', totalAmount: '20', validUntil: '2099-01-01', revisionsJson: [r1, r2] as unknown as Prisma.InputJsonValue, timelineJson: [] } });
    for (const rev of [r1, r2]) {
      const bytes = Buffer.from(`%PDF-1.4\nsynthetic revision ${rev.revisionNo}\n%%EOF`);
      const doc = await db.docGeneratedDocument.create({ data: { tenantId, entityType: 'quotation', entityId: quoteId, documentType: 'quotation', language: 'en', version: rev.revisionNo, title: `Revision ${rev.revisionNo}`, htmlContent: '', createdByLogin: 'synthetic', sendStatus: 'sent', pdfContent: bytes, sourceRevisionId: rev.revisionId, sourceRevisionNo: rev.revisionNo, renderSnapshotJson: { synthetic: true }, artifactSize: bytes.length, artifactSha256: createHash('sha256').update(bytes).digest('hex') } });
      documentIds.push(doc.id);
    }
    const guarded = wrapPrismaServiceWithTenantGuard(db);
    portal = new PortalService(guarded, {} as never, { mutatePortalQuotation: mutate } as never, {} as never, context, {} as never);
    delivery = new QuotationDeliveryService(guarded, context, { listIdentities: async () => [] } as never, {} as never, {} as never, {} as never, {} as never);
  });
  afterAll(async () => {
    if (!db) return;
    await db.docGeneratedDocument.deleteMany({ where: { tenantId } });
    await db.salesQuotation.deleteMany({ where: { tenantId } });
    await db.crmCompany.deleteMany({ where: { tenantId } });
    await db.emailSecurityState.deleteMany({ where: { tenantId } });
    await db.tenant.deleteMany({ where: { id: tenantId } }); await db.$disconnect();
  });
  it('isolates list/detail and stored PDF by released revision, not header/dealer/name', async () => run(async () => {
    const old = principal(oldRecipient), current = principal(recipient);
    expect((await portal.getMyQuotations(old)).items).toHaveLength(1);
    expect(await portal.getMyQuotation(quoteId, old)).toMatchObject({ revisionNo: 1, totalAmount: '10', canAct: false });
    expect(await portal.getMyQuotation(quoteId, current)).toMatchObject({ revisionNo: 2, totalAmount: '20', canAct: true });
    expect(await portal.getMyQuotation(quoteId, principal(dealer))).toBeNull();
    const own = await portal.getMyDocumentArtifact('generated_document', documentIds[0]!, old);
    expect(own.toString()).toContain('revision 1');
    await expect(portal.getMyDocumentArtifact('generated_document', documentIds[1]!, old)).rejects.toMatchObject({ status: 404 });
    expect((await portal.getMyDocuments(old)).items.map(d => d.id)).toEqual([documentIds[0]]);
    const saved = await db.docGeneratedDocument.findUnique({ where: { id: documentIds[0]! }, select: { pdfContent: true } });
    expect(saved?.pdfContent).not.toBeNull();
    expect(Buffer.from(saved!.pdfContent!)).toEqual(own);
  }));
  it('requires exact current revision proof before dispatching a portal mutation', async () => run(async () => {
    mutate.mockClear();
    await expect(portal.declineQuotation(quoteId, 'No', principal(oldRecipient))).rejects.toThrow();
    await expect(portal.declineQuotation(quoteId, 'No', principal(recipient))).rejects.toThrow();
    await expect(portal.declineQuotation(quoteId, 'No', principal(recipient), { revisionId: r1.revisionId, revisionNo: 1, revisionSnapshotHash: quotationRevisionSnapshotHash(r1) })).rejects.toThrow();
    expect(mutate).not.toHaveBeenCalled();
    const proof = { revisionId: r2.revisionId, revisionNo: 2, revisionSnapshotHash: quotationRevisionSnapshotHash(r2) };
    await portal.declineQuotation(quoteId, 'No', principal(recipient), proof);
    expect(mutate).toHaveBeenCalledWith(quoteId, 'decline', 'No', 'synthetic@example.test', { ...proof, companyId: recipient });
  }));
  it('derives delivery recipient from the current revision instead of historical header', async () => run(async () => {
    const result = await delivery.getContext(quoteId, actor, 'en');
    expect(result.quotation.customerCompanyId).toBe(recipient);
    expect(result.quotation.customerCompanyName).toBe(recipient);
  }));
});

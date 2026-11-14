import { createHash, randomUUID } from 'node:crypto';
import { PARTICIPANT_ROLES } from '../common/transaction-participants';
import { participantDocumentDetails } from '../document-generation/participant-document-details';
import { isCustomerOrderInvoiceArtifact, verifiedPdfBytes, type CustomerInvoiceArtifact, type CustomerInvoiceContext } from './customer-order-invoice-artifact';

function fixture(withParties = false) {
  const id = randomUUID(), companyId = randomUUID(), date = new Date('2026-11-04T12:00:00.000Z');
  const seller = { name: 'Own company', address: 'Haifa', phone: '', email: '', taxId: 'TEST' };
  const parties = { schemaVersion: 1, scheme: 'direct_customer',
    ...Object.fromEntries(PARTICIPANT_ROLES.map((role) => [role, { companyId, name: 'Customer' }])) };
  const context: CustomerInvoiceContext = {
    order: { id, orderNo: 'SO-1', customerCompanyName: 'Customer', currencyCode: 'USD', totalAmount: 'USD 100.00',
      paymentTerms: 'Net 30', incoterm: 'EXW', participantsJson: withParties ? parties : null,
      linesJson: [{ productName: 'Product', quantity: 2, uom: 'pcs', unitPrice: 'USD 50.00', lineTotal: 'USD 100.00' }] },
    customer: { id: companyId, displayName: 'Customer' }, seller,
  };
  const bytes = Buffer.from('%PDF synthetic immutable bytes');
  const row: CustomerInvoiceArtifact = { entityType: 'sales_order', entityId: id, documentType: 'invoice', language: 'en', version: 1,
    title: 'INV SO-1 (EN) v1', createdAt: date, createdByLogin: 'synthetic', documentLanguageSource: 'user_selected',
    sourceRevisionId: null, sourceRevisionNo: null, artifactSha256: createHash('sha256').update(bytes).digest('hex'), artifactSize: bytes.length,
    renderSnapshotJson: { language: 'en', documentType: 'invoice', referenceNo: 'SO-1', version: 1, generatedAt: date.toISOString(),
      ourCompany: seller, counterpartyName: 'Customer', currencyCode: 'USD', incoterm: 'EXW', paymentTerms: 'Net 30',
      totalAmount: 'USD USD 100.00', details: withParties ? participantDocumentDetails(parties as never, 'en') : [],
      lines: [{ description: 'Product', quantity: '2', uom: 'pcs', unitPrice: 'USD USD 50.00', lineTotal: 'USD USD 100.00' }] },
    legalSnapshotJson: { generatedAt: date.toISOString(), documentLanguage: 'en', languageSource: 'user_selected',
      ourCompany: { name: seller.name, address: seller.address, email: seller.email, taxId: seller.taxId },
      counterparty: { legalName: 'Customer' }, documentType: 'invoice', entityId: id, generatedByUserId: randomUUID(), generatedByLogin: 'synthetic' },
  };
  return { row, context, bytes };
}

describe('native customer order invoice classification', () => {
  it.each([false, true])('admits exact native customer display fields, parties=%s', (parties) => {
    const { row, context } = fixture(parties);
    expect(isCustomerOrderInvoiceArtifact(row, context)).toBe(true);
  });

  it.each([
    { notes: 'Supplier cost 987654' }, { layoutRows: [] }, { supplierName: 'Hidden' },
    { details: [{ label: 'Other party', value: 'Hidden' }] }, { totalAmount: 'USD 1.00' },
    { counterpartyName: 'Different customer' }, { currencyCode: 'EUR' }, { referenceNo: 'OTHER-SO' },
    { ourCompany: { name: 'Different seller' } }, { lines: [] },
  ])('rejects unclassified or mismatched render input %j', (patch) => {
    const { row, context } = fixture();
    row.renderSnapshotJson = { ...row.renderSnapshotJson as object, ...patch };
    expect(isCustomerOrderInvoiceArtifact(row, context)).toBe(false);
  });

  it('requires canonical customer party identity even when another party has the same display name', () => {
    const { row, context } = fixture(true);
    (context.order.participantsJson as Record<string, unknown>).dealer = { companyId: randomUUID(), name: 'Customer' };
    expect(isCustomerOrderInvoiceArtifact(row, context)).toBe(false);
  });

  it('rechecks current lines, seller, customer identity, parent, title and legal provenance', () => {
    for (const mutate of [
      (f: ReturnType<typeof fixture>) => { (f.context.order.linesJson as Array<Record<string, unknown>>)[0].unitPrice = 'USD 51.00'; },
      (f: ReturnType<typeof fixture>) => { f.context.customer.displayName = 'Renamed customer'; },
      (f: ReturnType<typeof fixture>) => { f.context.seller.taxId = 'CHANGED'; },
      (f: ReturnType<typeof fixture>) => { f.row.entityId = randomUUID(); },
      (f: ReturnType<typeof fixture>) => { f.row.title += ' private note'; },
      (f: ReturnType<typeof fixture>) => { f.row.legalSnapshotJson = {}; },
      (f: ReturnType<typeof fixture>) => { f.row.artifactSha256 = null; },
    ]) {
      const value = fixture(); mutate(value);
      expect(isCustomerOrderInvoiceArtifact(value.row, value.context)).toBe(false);
    }
  });

  it('returns exact verified bytes and refuses defensive size/hash/missing-byte failures', () => {
    const { row, bytes } = fixture();
    const artifact = { pdfContent: bytes, artifactSha256: row.artifactSha256, artifactSize: row.artifactSize };
    expect(verifiedPdfBytes(artifact)).toEqual(bytes);
    expect(verifiedPdfBytes({ ...artifact, artifactSize: bytes.length + 1 })).toBeNull();
    expect(verifiedPdfBytes({ ...artifact, artifactSha256: '0'.repeat(64) })).toBeNull();
    expect(verifiedPdfBytes({ ...artifact, pdfContent: null })).toBeNull();
  });
});

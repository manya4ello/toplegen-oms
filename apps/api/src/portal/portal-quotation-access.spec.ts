import { portalQuotationCanAct, portalQuotationRevision } from './portal-quotation-access';
import type { QuotationRevision } from '../quotations/quotations.types';
import type { TransactionParticipants } from '../common/transaction-participants';
import { participantDocumentDetails } from '../document-generation/participant-document-details';

const party = (companyId: string) => ({ companyId, name: companyId });
function roles(recipient: string): TransactionParticipants {
  return { schemaVersion: 1, scheme: 'customer_quote_dealer_order', dealer: party('dealer'), endCustomer: party(recipient), quoteRecipient: party(recipient), buyerPayer: party('dealer'), shipTo: party('warehouse'), pricingParty: party('pricing') };
}
function revision(no: number, recipient: string, status: QuotationRevision['status'] = 'sent'): QuotationRevision {
  return { revisionId: `r${no}`, revisionNo: no, status, createdAt: '2026-01-01', sentAt: status === 'draft' ? null : '2026-01-02', participants: roles(recipient), currencyCode: 'USD', exchangeRateAtQuote: null, validUntil: '2030-01-01', incoterm: 'EXW', paymentTerms: '', subtotal: '10', totalAmount: '10', lines: [] };
}
describe('FEAT-131 released revision isolation', () => {
  const source = { requesterCompanyId: 'new', currentRevisionNo: 2, status: 'sent', revisionsJson: [revision(1, 'old'), revision(2, 'new')] };
  it('keeps an old recipient read-only and all other roles outside access', () => {
    expect(portalQuotationRevision(source, 'old')?.revisionId).toBe('r1');
    expect(portalQuotationCanAct(source, 'old')).toBe(false);
    expect(portalQuotationCanAct(source, 'new')).toBe(true);
    for (const company of ['dealer', 'warehouse', 'pricing', null]) expect(portalQuotationRevision(source, company)).toBeNull();
    expect(portalQuotationRevision(source, 'old', 2)).toBeNull();
  });
  it('does not release a new draft or attribute roleless historical revisions', () => {
    expect(portalQuotationRevision({ ...source, status: 'partially_revised', revisionsJson: [revision(1, 'old'), revision(2, 'new', 'draft')] }, 'new')).toBeNull();
    expect(portalQuotationRevision({ ...source, revisionsJson: [{ ...revision(1, 'old'), participants: null }, revision(2, 'new')] }, 'old')).toBeNull();
  });
  it('requires an exact legacy company ID and an actual released revision', () => {
    const legacy = { ...source, currentRevisionNo: 1, revisionsJson: [{ ...revision(1, 'new'), participants: null }] };
    expect(portalQuotationCanAct(legacy, 'new')).toBe(true);
    expect(portalQuotationRevision({ ...legacy, requesterCompanyId: null }, 'new')).toBeNull();
    expect(portalQuotationRevision({ ...legacy, revisionsJson: [] }, 'new')).toBeNull();
  });
  it.each(['ru', 'en', 'he'] as const)('renders separate immutable role names in %s', lang => {
    const details = participantDocumentDetails(roles('customer'), lang);
    expect(details.map(row => row.value)).toEqual(['customer', 'dealer', 'warehouse', 'dealer', 'customer', 'pricing']);
    expect(new Set(details.map(row => row.label)).size).toBe(6);
    expect(participantDocumentDetails(null, lang)).toEqual([]);
  });
});

import { randomUUID } from 'node:crypto';
import { parseParticipantsInput, resolveParticipants } from './transaction-participants';

const dealer = randomUUID(), customer = randomUUID(), shipTo = randomUUID(), pricingParty = randomUUID();
const input = { scheme: 'dealer_sale' as const, dealer, endCustomer: customer, quoteRecipient: dealer, buyerPayer: dealer, shipTo, pricingParty };
describe('transaction participants contract', () => {
  it.each(['dealer_sale', 'direct_customer', 'customer_quote_dealer_order'] as const)('accepts explicit %s roles', scheme => {
    const selected = { ...input, scheme, quoteRecipient: scheme === 'dealer_sale' ? dealer : customer, buyerPayer: scheme === 'direct_customer' ? customer : dealer };
    expect(parseParticipantsInput(selected)).toEqual(selected);
  });
  it('rejects an inconsistent buyer, unknown fields, missing identities and names in place of IDs', () => {
    for (const value of [{ ...input, buyerPayer: customer }, { ...input, commission: 5 }, { ...input, shipTo: undefined }, { ...input, dealer: 'Customer name' }]) expect(() => parseParticipantsInput(value)).toThrow();
  });
  it('resolves names from current tenant companies and rejects an unavailable role', async () => {
    const findMany = jest.fn().mockResolvedValue([dealer, customer, shipTo, pricingParty].map(id => ({ id, displayName: `Canonical ${id}` })));
    const tx = { crmCompany: { findMany } };
    const result = await resolveParticipants(tx as never, 'tenant-a', input);
    expect(result.dealer).toEqual({ companyId: dealer, name: `Canonical ${dealer}` });
    expect(findMany.mock.calls[0]?.[0].where).toMatchObject({ tenantId: 'tenant-a', isActive: true });
    findMany.mockResolvedValue([{ id: dealer, displayName: 'Dealer' }]);
    await expect(resolveParticipants(tx as never, 'tenant-a', input)).rejects.toThrow('not available');
  });
});

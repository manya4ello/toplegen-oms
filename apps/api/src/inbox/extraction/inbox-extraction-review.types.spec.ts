import {
  reviewFactsSchema,
  entityProposalPayloadSchema,
  reviewStateSchema,
  reviewProductChoiceSchema,
} from './inbox-extraction-review.types';

const facts = {
  sku: null,
  mpn: null,
  brand: null,
  description: null,
  quantity: '99999999999999.1234',
  unit: null,
  unitPrice: '999999999999.123456',
  currencyCode: null,
};

describe('bounded extraction review values', () => {
  it.each([
    'item-1',
    'ff700001-0000-0000-0000-00000000000',
    'ff700001-0000-0000-0000-0000000000010',
    'ff700001_0000-0000-0000-000000000001',
    'gg700001-0000-0000-0000-000000000001',
    'ff700001-0000-0000-0000-000000000001\n',
  ])('rejects a malformed canonical product UUID %j', (productId) => {
    expect(
      reviewProductChoiceSchema.safeParse({
        kind: 'catalog',
        productId,
        selection: 'suggestion',
      }).success,
    ).toBe(false);
  });
  it('preserves exact Decimal strings and explicit unknowns', () => {
    expect(reviewFactsSchema.parse(facts)).toEqual(facts);
    expect(
      reviewFactsSchema.parse({ ...facts, quantity: null, unitPrice: null }),
    ).toMatchObject({ quantity: null, unitPrice: null });
  });
  it.each(['1e3', '-1', '100000000000000', '0.00001', ' 2', '2.0.0'])(
    'rejects invalid quantity %s',
    (quantity) => {
      expect(reviewFactsSchema.safeParse({ ...facts, quantity }).success).toBe(
        false,
      );
    },
  );
  it('rejects excess price precision, numeric JSON, arbitrary fields and invalid currencies', () => {
    for (const extra of [
      { unitPrice: '0.0000001' },
      { quantity: 2 },
      { confidence: 1 },
      { currencyCode: 'usd' },
    ])
      expect(reviewFactsSchema.safeParse({ ...facts, ...extra }).success).toBe(
        false,
      );
  });
  it('keeps product and company proposal payloads separate and bounded', () => {
    expect(
      entityProposalPayloadSchema.parse({
        kind: 'product',
        value: {
          name: 'ABC',
          sku: null,
          mpn: null,
          brand: null,
          description: null,
          unit: null,
        },
      }).kind,
    ).toBe('product');
    expect(
      entityProposalPayloadSchema.parse({
        kind: 'company',
        value: {
          displayName: 'Synthetic',
          senderEmail: null,
          senderDomain: null,
        },
      }).kind,
    ).toBe('company');
    expect(
      entityProposalPayloadSchema.safeParse({
        kind: 'product',
        value: { displayName: 'wrong' },
      }).success,
    ).toBe(false);
    expect(
      entityProposalPayloadSchema.safeParse({
        kind: 'company',
        value: {
          displayName: 'x'.repeat(501),
          senderEmail: null,
          senderDomain: null,
        },
      }).success,
    ).toBe(false);
  });
  it('rejects unknown whole-state fields and duplicate original item identity', () => {
    const item = {
      itemId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      revision: 0,
      disposition: 'unreviewed',
      facts,
      productChoice: { kind: 'unresolved' },
      reason: null,
    };
    const state = {
      schemaVersion: 1,
      items: [item],
      counterparty: {
        revision: 0,
        choice: { kind: 'unresolved' },
        reason: null,
      },
    };
    expect(reviewStateSchema.parse(state)).toEqual(state);
    expect(
      reviewStateSchema.safeParse({ ...state, items: [item, item] }).success,
    ).toBe(false);
    expect(
      reviewStateSchema.safeParse({ ...state, confidence: 1 }).success,
    ).toBe(false);
  });
  it('accepts PostgreSQL UUID identities without RFC version or variant bits', () => {
    const state = {
      schemaVersion: 1,
      items: [
        {
          itemId: 'f0700001-0000-0000-0000-000000000001',
          revision: 0,
          disposition: 'unreviewed',
          facts,
          productChoice: {
            kind: 'catalog',
            productId: 'ff700001-0000-0000-0000-000000000001',
            selection: 'suggestion',
          },
          reason: null,
        },
      ],
      counterparty: {
        revision: 0,
        choice: {
          kind: 'company',
          companyId: 'aa700001-0000-0000-0000-000000000001',
          contactId: 'ab700001-0000-0000-0000-000000000001',
          selection: 'suggestion',
        },
        reason: null,
      },
    };
    expect(reviewStateSchema.parse(state)).toEqual(state);
    const proposed = {
      ...state,
      items: [
        {
          ...state.items[0],
          productChoice: {
            kind: 'proposal',
            proposalId: 'b0700001-0000-0000-0000-000000000001',
          },
        },
      ],
      counterparty: {
        ...state.counterparty,
        choice: {
          kind: 'proposal',
          proposalId: 'b1700001-0000-0000-0000-000000000001',
        },
      },
    };
    expect(reviewStateSchema.parse(proposed)).toEqual(proposed);
  });
});

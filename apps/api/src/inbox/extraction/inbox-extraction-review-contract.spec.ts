import {
  parseReviewCommand,
  parseReviewQuery,
} from './inbox-extraction-review-contract';

const id = '11111111-1111-4111-8111-111111111111';
const base = {
  operationId: id,
  expectedGeneration: 1,
  expectedSourceHash: 'a'.repeat(64),
  expectedRevision: 0,
};
const item = {
  ...base,
  command: 'item',
  itemId: id,
  expectedItemRevision: 0,
  action: 'accept',
  facts: {
    quantity: '99999999999999.1234',
    unitPrice: '999999999999.123456',
    description: null,
  },
  productChoice: { kind: 'unresolved' },
};

describe('strict extraction review commands', () => {
  it('accepts bounded nullable corrections without numeric coercion', () => {
    expect(parseReviewCommand(item)).toEqual(item);
  });
  it.each([2, '-1', '1e2', '01', '100000000000000', '1.12345'])(
    'rejects invalid quantity %j',
    (quantity) => {
      expect(() =>
        parseReviewCommand({ ...item, facts: { quantity } }),
      ).toThrow();
    },
  );
  it.each(['reject', 'reopen'])('requires a reason for %s', (action) => {
    expect(() =>
      parseReviewCommand({
        ...base,
        command: 'item',
        itemId: id,
        expectedItemRevision: 0,
        action,
      }),
    ).toThrow();
  });
  it.each([
    { actorId: id },
    { confidence: 1 },
    { state: {} },
    { expectedRevision: '0' },
  ])('rejects arbitrary payload %j', (extra) => {
    expect(() => parseReviewCommand({ ...item, ...extra })).toThrow();
  });
  it('requires complete proposal fields and a revision for edits', () => {
    expect(() =>
      parseReviewCommand({
        ...base,
        command: 'proposal',
        action: 'edit',
        proposalId: id,
        payload: { kind: 'company', value: { displayName: 'Acme' } },
      }),
    ).toThrow();
  });
  it('strictly bounds stable read cursors and operation UUIDs', () => {
    expect(parseReviewQuery({})).toEqual({ limit: 20 });
    expect(
      parseReviewQuery({
        generation: '0',
        beforeRevision: '10',
        beforeGeneration: '1',
        limit: '100',
        operationId: id,
      }),
    ).toEqual({
      generation: 0,
      beforeRevision: 10,
      beforeGeneration: 1,
      limit: 100,
      operationId: id,
    });
    for (const query of [
      { limit: '101' },
      { generation: '-1' },
      { generation: '01' },
      { generation: '1.2' },
      { limit: ['2'] },
      { unknown: '1' },
      { operationId: 'bad' },
    ])
      expect(() => parseReviewQuery(query)).toThrow();
  });
});

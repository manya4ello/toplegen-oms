import {
  countPasteMatches,
  matchPasteQueries,
  resolvePasteMatch,
} from './paste-preview';

const best = {
  id: 'product-1',
  internalCode: 'P-1',
  defaultName: 'Product 1',
  score: 90,
};

describe('paste preview explicit match choices', () => {
  it('keeps an explicit unmatched override instead of falling back to the best match', () => {
    const matches = [{ query: 'P-1', best, runnersUp: [] }];

    expect(resolvePasteMatch(matches, { 0: null }, 0)).toBeNull();
    expect(countPasteMatches(matches, { 0: null })).toBe(0);
    expect(countPasteMatches(matches, {})).toBe(1);
  });

  it('batches more than 500 queries without losing order', async () => {
    const queries = Array.from({ length: 501 }, (_, index) => `P-${index}`);
    const fetchBatch = jest.fn(async (batch: string[]) => ({
      items: batch.map((query) => ({ query, best: null, runnersUp: [] })),
    }));

    const matches = await matchPasteQueries(queries, fetchBatch);

    expect(fetchBatch).toHaveBeenCalledTimes(2);
    expect(fetchBatch.mock.calls[0]?.[0]).toHaveLength(500);
    expect(fetchBatch.mock.calls[1]?.[0]).toHaveLength(1);
    expect(matches.map((match) => match.query)).toEqual(queries);
  });
});

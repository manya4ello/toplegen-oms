import type { EmailExtractionPolicySnapshot } from '../../settings/email-extraction-settings.service';
import type { EvidencedExtractedItem } from './inbox-extraction-evidence';
import { ProductMatcherService } from './product-matcher.service';

const policy: EmailExtractionPolicySnapshot = {
  schemaVersion: 1,
  revision: 3,
  confidenceThreshold: 0.8,
  falseSkuPatterns: [],
  policyHash: 'a'.repeat(64),
  patternsHash: 'b'.repeat(64),
};
const item = (
  values: Partial<EvidencedExtractedItem> = {},
): EvidencedExtractedItem => ({
  rawText: 'original fact',
  sku: null,
  mpn: null,
  brand: null,
  description: null,
  quantity: 2,
  unit: 'pcs',
  unitPrice: 37,
  currencyCode: 'ILS',
  confidence: 0.4,
  sourceEvidenceJson: { quote: 'original fact' },
  ...values,
});
const row = (id: string, values = {}) => ({
  id,
  internalCode: null,
  defaultName: 'precision cutter',
  manufacturerPartNumber: null,
  brandName: null,
  manufacturerName: null,
  description: null,
  identifiers: [],
  ...values,
});
function harness(exact: unknown[] = [], fuzzy: unknown[][] = []) {
  const findMany = jest.fn().mockResolvedValue(exact);
  const raw = jest
    .fn()
    .mockImplementation(async (query) =>
      Array.isArray(query) ? [] : (fuzzy.shift() ?? []),
    );
  const tx = { catalogProduct: { findMany }, $queryRaw: raw };
  const prisma = {
    connectionEnabled: true,
    $transaction: jest.fn().mockImplementation(async (fn) => fn(tx)),
  };
  const service = new ProductMatcherService(
    prisma as never,
    { getTenantId: () => 'tenant-a' } as never,
  );
  return { service, raw, findMany, prisma };
}

describe('product matching', () => {
  it.each([
    [{ internalCode: 'abc' }, 'internal_code', 100],
    [{ manufacturerPartNumber: 'abc' }, 'manufacturer_part_number', 100],
    [{ identifiers: [{ identifierValue: 'abc' }] }, 'product_identifier', 90],
  ])('scores an exact match on %j by field', async (fields, by, score) => {
    const h = harness([row('a', fields)]);
    const [result] = await h.service.matchItems(
      'tenant-a',
      [item({ sku: ' ABC ', description: 'different drill' })],
      policy,
    );
    expect(result).toMatchObject({
      matchStatus: 'matched',
      matchedProductId: 'a',
      confidence: 0.4,
      matchCandidates: [{ id: 'a', score, matchedBy: [by] }],
      matching: { method: 'exact', outcome: 'evaluated' },
    });
    expect(h.raw).toHaveBeenCalledTimes(1); // timeout setup only; no fuzzy DB search
  });
  it('ranks exact matches by field tier, then id, and leaves several of them ambiguous', async () => {
    const h = harness([
      row('z', { identifiers: [{ identifierValue: 'abc' }] }),
      row('b', { internalCode: 'ABC' }),
      row('a', { manufacturerPartNumber: 'abc' }),
    ]);
    const [result] = await h.service.matchItems(
      'tenant-a',
      [item({ mpn: 'ABC' })],
      policy,
    );
    expect(result).toMatchObject({
      matchStatus: 'ambiguous',
      matchedProductId: null,
      matchCandidates: [
        { id: 'a', score: 100 },
        { id: 'b', score: 100 },
        { id: 'z', score: 90 },
      ],
    });
  });
  it('chooses no winner when the exact scan hit its limit', async () => {
    const h = harness([
      row('a', { internalCode: 'ABC' }),
      ...Array.from({ length: 99 }, (_, n) => row(String(n))),
    ]);
    const [result] = await h.service.matchItems(
      'tenant-a',
      [item({ sku: 'ABC', description: 'precision cutter' })],
      policy,
    );
    expect(result).toMatchObject({
      matchStatus: 'ambiguous',
      matchedProductId: null,
      matching: {
        outcome: 'unknown',
        reason: 'exact_scan_limit',
        truncated: true,
      },
    });
    expect(h.raw).toHaveBeenCalledTimes(1);
  });
  it.each(['precision cutter', 'Фреза концевая', 'כרסם מדויק'])(
    'finds candidates for the description %s',
    async (description) => {
      const h = harness([], [[row('a', { defaultName: description })]]);
      expect(
        (
          await h.service.matchItems(
            'tenant-a',
            [item({ description })],
            policy,
          )
        )[0],
      ).toMatchObject({
        matchStatus: 'matched',
        matchedProductId: 'a',
        matching: {
          matchConfidence: 1,
          coverage: 'bounded_token_search',
          reason: 'token_limited_recall',
        },
      });
    },
  );
  it('scores a typo as similar and keeps the extractor confidence and evidence as they were', async () => {
    const h = harness([], [[row('a', { defaultName: 'precision cutter' })]]);
    const [result] = await h.service.matchItems(
      'tenant-a',
      [item({ description: 'precison cutter' })],
      policy,
    );
    expect(result!.matchCandidates[0]!.retrievalSimilarity).toBeGreaterThan(
      0.8,
    );
    expect(result!.confidence).toBe(0.4);
    expect(result!.sourceEvidenceJson).toEqual({ quote: 'original fact' });
  });
  it('prefers the brand that matches when descriptions are equal', async () => {
    const h = harness(
      [],
      [[row('b', { brandName: 'Wrong' }), row('a', { brandName: 'Acme' })]],
    );
    expect(
      (
        await h.service.matchItems(
          'tenant-a',
          [item({ description: 'precision cutter', brand: 'ACME' })],
          policy,
        )
      )[0],
    ).toMatchObject({
      matchStatus: 'matched',
      matchedProductId: 'a',
      matchCandidates: [
        { id: 'a', matchConfidence: 1 },
        { id: 'b', matchConfidence: 0.75 },
      ],
    });
  });
  it('leaves equal candidates ambiguous, ordered by id', async () => {
    const h = harness([], [[row('z'), row('a')]]);
    expect(
      (
        await h.service.matchItems(
          'tenant-a',
          [item({ description: 'precision cutter' })],
          policy,
        )
      )[0],
    ).toMatchObject({
      matchStatus: 'ambiguous',
      matchedProductId: null,
      matchCandidates: [{ id: 'a' }, { id: 'z' }],
    });
  });
  it('accepts a confidence equal to the threshold and refuses one above it', async () => {
    for (const [threshold, status] of [
      [2 / 3, 'matched'],
      [0.667, 'ambiguous'],
    ] as const) {
      const h = harness([], [[row('a', { defaultName: 'drills' })]]);
      const [result] = await h.service.matchItems(
        'tenant-a',
        [item({ description: 'drill' })],
        { ...policy, confidenceThreshold: threshold },
      );
      expect(result!.matchCandidates[0]!.matchConfidence).toBeCloseTo(
        2 / 3,
        12,
      );
      expect(result!.matchStatus).toBe(status);
    }
  });
  it.each([
    ['abcxefghijxyznopqrstuvw', 'matched'], // brand Dice .68 -> confidence .92, margin .08
    ['abcxefghijxymnopqrstuvw', 'ambiguous'], // brand Dice .72 -> confidence .93, margin .07
  ])(
    'requires a .08 lead over the runner-up (runner-up brand %s)',
    async (runnerBrand, status) => {
      const brand = 'abcdefghijklmnopqrstuvw';
      const h = harness(
        [],
        [
          [
            row('a', { brandName: brand }),
            row('b', { brandName: runnerBrand }),
          ],
        ],
      );
      const [result] = await h.service.matchItems(
        'tenant-a',
        [item({ description: 'precision cutter', brand })],
        policy,
      );
      expect(result!.matchStatus).toBe(status);
    },
  );
  it.each([null, '', 'a', 'please products', 'x'.repeat(49), 'מוצר', 'מוצרים'])(
    'leaves the description %s unknown without any catalog query',
    async (description) => {
      const h = harness();
      expect(
        (
          await h.service.matchItems(
            'tenant-a',
            [item({ description })],
            policy,
          )
        )[0],
      ).toMatchObject({
        matchedProductId: null,
        matching: { outcome: 'unknown', reason: 'no_usable_anchors' },
      });
      expect(h.prisma.$transaction).not.toHaveBeenCalled();
    },
  );
  it('reports not found when a complete bounded search finds nothing', async () => {
    const h = harness();
    expect(
      (
        await h.service.matchItems(
          'tenant-a',
          [item({ description: 'precision cutter' })],
          policy,
        )
      )[0],
    ).toMatchObject({
      matchStatus: 'not_found',
      matching: { outcome: 'evaluated', coverage: 'bounded_token_search' },
    });
  });
  it('searches the catalog once for equivalent mentions and keeps each mention own text', async () => {
    const h = harness([], [[row('a')]]);
    const results = await h.service.matchItems(
      'tenant-a',
      [
        item({ description: 'precision cutter' }),
        item({ description: 'PRECISION  cutter', rawText: 'second literal' }),
      ],
      policy,
    );
    expect(results.map((result) => result.matchedProductId)).toEqual([
      'a',
      'a',
    ]);
    expect(results[1]!.rawText).toBe('second literal');
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
  });
  it('never picks a winner from a search that hit its row limit', async () => {
    const h = harness(
      [],
      [
        Array.from({ length: 100 }, (_, n) =>
          row(String(n).padStart(3, '0'), {
            defaultName: n ? 'precision other' : 'precision cutter',
          }),
        ),
      ],
    );
    const [result] = await h.service.matchItems(
      'tenant-a',
      [item({ description: 'precision cutter' })],
      policy,
    );
    expect(result).toMatchObject({
      matchStatus: 'ambiguous',
      matchedProductId: null,
      matchCandidatesTruncated: true,
      matching: { reason: 'fuzzy_scan_limit', outcome: 'unknown' },
    });
    expect(result!.matchCandidates).toHaveLength(5);
  });
  it('stops searching after 1000 rows or 40 mentions and marks the rest unknown', async () => {
    const h = harness(
      [],
      Array.from({ length: 10 }, () =>
        Array.from({ length: 100 }, (_, n) => row(String(n))),
      ),
    );
    const results = await h.service.matchItems(
      'tenant-a',
      Array.from({ length: 41 }, (_, n) =>
        item({ description: `precision cutter ${n}` }),
      ),
      policy,
    );
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(10);
    expect(results[10]).toMatchObject({
      matchedProductId: null,
      matching: { outcome: 'unknown', reason: 'message_row_limit' },
    });
    expect(results[40]).toMatchObject({
      matching: { reason: 'mention_limit' },
    });
  });
  it('suppresses a mention containing a false-SKU literal without altering the extracted fact', async () => {
    const h = harness();
    const original = item({
      sku: 'prefix [A.*] suffix',
      description: 'precision cutter',
    });
    const [result] = await h.service.matchItems(
      'tenant-a',
      [original, item({ sku: 'AAAA', description: null })],
      { ...policy, falseSkuPatterns: ['[a.*]'] },
    );
    expect(result).toMatchObject({
      ...original,
      matchedProductId: null,
      matching: {
        outcome: 'suppressed',
        reason: 'false_sku_literal',
        policyRevision: 3,
        confidenceThreshold: 0.8,
      },
    });
    expect(original).not.toHaveProperty('matching');
    expect(JSON.stringify(result!.matching)).not.toContain('[a.*]');
  });
  it('marks a mention unknown when the database times out', async () => {
    const h = harness();
    h.prisma.$transaction.mockRejectedValue({
      code: 'P2010',
      meta: { code: '57014' },
    });
    expect(
      (
        await h.service.matchItems(
          'tenant-a',
          [item({ description: 'precision cutter' })],
          policy,
        )
      )[0],
    ).toMatchObject({
      matchedProductId: null,
      matching: { outcome: 'unknown', reason: 'query_timeout' },
    });
  });
  it('stops searching once the shared three-second budget is spent', async () => {
    const h = harness([], [[row('a')]]);
    const clock = jest.spyOn(Date, 'now').mockReturnValue(0);
    h.raw.mockImplementation(async (query) => {
      if (Array.isArray(query)) return [];
      clock.mockReturnValue(3001);
      return [row('a')];
    });
    try {
      const results = await h.service.matchItems(
        'tenant-a',
        [
          item({ description: 'precision cutter' }),
          item({ description: 'different cutter' }),
        ],
        policy,
      );
      expect(results[0]).toMatchObject({
        matchedProductId: null,
        matching: { outcome: 'unknown', reason: 'retrieval_budget' },
      });
      expect(results[1]).toMatchObject({
        matchedProductId: null,
        matching: { reason: 'retrieval_budget' },
      });
      expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });
  // Which columns are read, the 1000-character description bound and the
  // tenant filter run against real PostgreSQL in product-matcher.pg.spec.ts
  // ("bounded private projection", wildcard escaping). Here only the number of
  // search words is checked, which that spec does not reach.
  it('searches the catalog with at most four description words', async () => {
    const h = harness([], [[row('a')]]);
    await h.service.matchItems(
      'tenant-a',
      [item({ description: 'alpha beta gamma delta epsilon zeta' })],
      policy,
    );
    const sql = h.raw.mock.calls.find(([query]) => !Array.isArray(query))![0];
    const searched = (sql.values as unknown[]).filter(
      (value) => typeof value === 'string' && value.startsWith('%'),
    );
    expect(new Set(searched)).toEqual(
      new Set(['%alpha%', '%beta%', '%gamma%', '%delta%']),
    );
  });

  // The PostgreSQL spec's wildcard case cannot tell escaped from unescaped
  // (its decoy brand has no letter "a"), so the search pattern is checked here.
  it('searches a brand with LIKE wildcards escaped', async () => {
    const h = harness([], [[row('a')]]);
    await h.service.matchItems(
      'tenant-a',
      [item({ description: 'precision cutter', brand: 'A_%' })],
      policy,
    );
    const sql = h.raw.mock.calls.find(([query]) => !Array.isArray(query))![0];
    expect(sql.values).toContain('%a\\_\\%%');
  });

  it('matches by brand alone with a low confidence, never as a confirmed match', async () => {
    const h = harness([], [[row('a', { brandName: 'Acme' })]]);
    const [result] = await h.service.matchItems(
      'tenant-a',
      [item({ description: null, brand: 'acme' })],
      policy,
    );
    expect(result).toMatchObject({
      matchStatus: 'ambiguous',
      matchedProductId: null,
      matchCandidates: [{ id: 'a', matchConfidence: 0.5 }],
    });
  });

  it('does not search by a one-letter brand', async () => {
    const h = harness();
    const [result] = await h.service.matchItems(
      'tenant-a',
      [item({ description: null, brand: 'a' })],
      policy,
    );
    expect(result).toMatchObject({
      matching: { outcome: 'unknown', reason: 'no_usable_anchors' },
    });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('drops candidates that share nothing with the description', async () => {
    const h = harness([], [[row('a', { defaultName: 'zzzz qqqq' })]]);
    const [result] = await h.service.matchItems(
      'tenant-a',
      [item({ description: 'precision cutter' })],
      policy,
    );
    expect(result).toMatchObject({
      matchStatus: 'not_found',
      matchCandidates: [],
    });
  });

  it('flags a list longer than five candidates as truncated and shows five', async () => {
    const h = harness([], [Array.from({ length: 6 }, (_, n) => row(`p${n}`))]);
    const [result] = await h.service.matchItems(
      'tenant-a',
      [item({ description: 'precision cutter' })],
      policy,
    );
    expect(result!.matchCandidates).toHaveLength(5);
    expect(result).toMatchObject({
      matchStatus: 'ambiguous',
      matchCandidatesTruncated: true,
    });
  });

  it('flags more than five exact matches as truncated and shows five', async () => {
    const h = harness(
      Array.from({ length: 6 }, (_, n) =>
        row(`p${n}`, { internalCode: 'ABC' }),
      ),
    );
    const [result] = await h.service.matchItems(
      'tenant-a',
      [item({ sku: 'abc' })],
      policy,
    );
    expect(result!.matchCandidates).toHaveLength(5);
    expect(result).toMatchObject({
      matchStatus: 'ambiguous',
      matchCandidatesTruncated: true,
    });
  });

  it('searches again when the brand differs even if the description is the same', async () => {
    const h = harness([], [[row('a')], [row('a')]]);
    await h.service.matchItems(
      'tenant-a',
      [
        item({ description: 'precision cutter', brand: 'Acme' }),
        item({ description: 'precision cutter', brand: 'Other' }),
      ],
      policy,
    );
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a pool timeout', { code: 'P2028' }, 'query_timeout'],
    [
      'a statement timeout message',
      { message: 'canceling statement due to statement timeout' },
      'query_timeout',
    ],
    [
      'any other database error',
      new Error('connection reset'),
      'database_unavailable',
    ],
  ])('marks a mention unknown after %s', async (_name, error, reason) => {
    const h = harness();
    h.prisma.$transaction.mockRejectedValue(error);
    const [result] = await h.service.matchItems(
      'tenant-a',
      [item({ description: 'precision cutter' })],
      policy,
    );
    expect(result).toMatchObject({
      matchedProductId: null,
      matching: { outcome: 'unknown', reason },
    });
  });

  it('marks every mention unknown when the database is not connected', async () => {
    const h = harness();
    h.prisma.connectionEnabled = false;
    const [result] = await h.service.matchItems(
      'tenant-a',
      [item({ sku: 'abc' })],
      policy,
    );
    expect(result).toMatchObject({
      matchedProductId: null,
      matching: { outcome: 'unknown', reason: 'database_unavailable' },
    });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('marks mentions unknown when the exact lookup used up the budget', async () => {
    const h = harness([row('a', { internalCode: 'ABC' })]);
    const clock = jest.spyOn(Date, 'now').mockReturnValue(0);
    h.findMany.mockImplementation(async () => {
      clock.mockReturnValue(3001);
      return [row('a', { internalCode: 'ABC' })];
    });
    try {
      const [result] = await h.service.matchItems(
        'tenant-a',
        [item({ sku: 'abc' })],
        policy,
      );
      expect(result).toMatchObject({
        matchedProductId: null,
        matching: { outcome: 'unknown', reason: 'retrieval_budget' },
      });
    } finally {
      clock.mockRestore();
    }
  });

  it('refuses to match for a tenant other than the active one', async () => {
    const h = harness();
    await expect(
      h.service.matchItems('foreign', [item()], policy),
    ).rejects.toThrow('active tenant');
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('product retrieval budget', () => {
  it('counts connection waits against the shared budget and shortens the SQL timeout to what is left', async () => {
    let now = 0,
      timeout = 0,
      reads = 0;
    const configured: number[] = [];
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    const tx = {
      $queryRaw: async (sql: unknown, value: string) => {
        if (Array.isArray(sql)) {
          timeout = Number(value);
          configured.push(timeout);
          return [];
        }
        reads += 1;
        now += Math.min(950, timeout);
        if (timeout < 950) throw { code: 'P2010', meta: { code: '57014' } };
        return [row(String(reads))];
      },
    };
    const prisma = {
      connectionEnabled: true,
      $transaction: async (fn: (client: typeof tx) => unknown) => {
        now += 900;
        return fn(tx);
      },
    };
    const service = new ProductMatcherService(
      prisma as never,
      { getTenantId: () => 'tenant-a' } as never,
    );
    try {
      const results = await service.matchItems(
        'tenant-a',
        [
          item({ description: 'precision cutter' }),
          item({ description: 'different cutter' }),
        ],
        policy,
      );
      expect({ elapsedMs: now, statementTimeouts: configured, reads }).toEqual({
        elapsedMs: 3000,
        statementTimeouts: [1000, 250],
        reads: 2,
      });
      expect(results[1]).toMatchObject({
        matchedProductId: null,
        matching: { outcome: 'unknown', reason: 'query_timeout' },
      });
    } finally {
      clock.mockRestore();
    }
  });
  it('runs no catalog query when the budget ran out while waiting for a connection', async () => {
    let now = 0;
    const h = harness();
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    h.prisma.$transaction.mockImplementation(async (fn) => {
      now = 3001;
      return fn({ $queryRaw: h.raw, catalogProduct: { findMany: h.findMany } });
    });
    try {
      expect(
        (
          await h.service.matchItems(
            'tenant-a',
            [item({ description: 'precision cutter' })],
            policy,
          )
        )[0],
      ).toMatchObject({
        matchedProductId: null,
        matching: { outcome: 'unknown', reason: 'retrieval_budget' },
      });
      expect(h.raw).not.toHaveBeenCalled();
      expect(h.findMany).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });
});

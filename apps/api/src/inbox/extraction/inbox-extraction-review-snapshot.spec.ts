import { Prisma } from '@prisma/client';
import {
  buildExtractionReviewBaseline,
  buildLegacyExtractionReviewBaseline,
  readExtractionReviewOriginal,
} from './inbox-extraction-review-snapshot';

function storedJob() {
  const sourceHash = 'a'.repeat(64);
  return {
    id: '11111111-1111-4111-8111-111111111111',
    tenantId: 'tenant-a',
    threadId: '22222222-2222-4222-8222-222222222222',
    messageId: '33333333-3333-4333-8333-333333333333',
    status: 'completed',
    generation: 1,
    sourceContentHash: sourceHash,
    sourceSchemaVersion: 2,
    completedAt: new Date('2026-10-11T00:00:00Z'),
    promptVersion: 'synthetic-v1',
    providerCode: 'fake',
    model: 'fake-model',
    providerResponseId: null,
    inputCharCount: 10,
    inputTruncated: false,
    inputTokenCount: null,
    outputTokenCount: null,
    sourceSnapshotJson: {
      sourceSchemaVersion: 2,
      policyVersion: 'synthetic-v1',
      sourceHash,
      generation: 1,
      bodyHash: 'b'.repeat(64),
      descriptor: {
        hash: null,
        count: null,
        status: null,
        sealed: false,
        declaredTotalSize: null,
      },
      manifests: [],
      sourceCoverage: {
        status: 'unknown',
        declaredAttachmentCount: null,
        representedAttachmentCount: 0,
        unrepresentedAttachmentCount: null,
        sources: [],
      },
      outcome: 'incomplete',
      inputCharCount: 10,
      inputTruncated: false,
      matching: {
        schemaVersion: 1,
        matcherVersion: 'inbox-candidates-v1',
        policy: null,
        policyStatus: 'unavailable',
        sender: {
          schemaVersion: 1,
          senderHash: 'c'.repeat(64),
          status: 'not_evaluated',
          reason: 'companies_permission_required',
        },
        rerank: { status: 'not_requested', reason: null },
      },
    },
    items: [
      {
        id: '44444444-4444-4444-8444-444444444444',
        tenantId: 'tenant-a',
        jobId: '11111111-1111-4111-8111-111111111111',
        ordinal: 0,
        rawText: 'ABC',
        sku: 'ABC',
        mpn: null,
        brand: null,
        description: null,
        quantity: new Prisma.Decimal('99999999999999.1234'),
        unit: null,
        unitPrice: new Prisma.Decimal('999999999999.123456'),
        currencyCode: null,
        confidence: new Prisma.Decimal('0.1234'),
        matchStatus: 'not_found',
        matchedProductId: null,
        sourceEvidenceJson: {
          sourceId: 'body',
          windowId: 'body:w0',
          quote: 'ABC',
          start: 0,
          end: 3,
          segments: [],
        },
        matchCandidatesJson: {
          schemaVersion: 1,
          matcherVersion: 'inbox-candidates-v1',
          matching: {
            schemaVersion: 1,
            outcome: 'unknown',
            reason: 'policy_unavailable',
          },
          rerank: null,
          candidates: [],
          truncated: false,
        },
      },
    ],
  };
}
const build = (value: ReturnType<typeof storedJob>) =>
  buildExtractionReviewBaseline(value as never);

describe('server original extraction snapshot', () => {
  it('preserves PostgreSQL UUID identities without RFC version or variant bits', () => {
    const stored = storedJob();
    const jobId = 'cc700001-0000-0000-0000-000000000001';
    const threadId = 'dd700001-0000-0000-0000-000000000001';
    const messageId = 'ee700001-0000-0000-0000-000000000001';
    const itemId = 'f0700001-0000-0000-0000-000000000001';
    const productId = 'ff700001-0000-0000-0000-000000000001';
    const companyId = 'aa700001-0000-0000-0000-000000000001';
    const contactId = 'ab700001-0000-0000-0000-000000000001';
    const manifestId = 'b1700001-0000-0000-0000-000000000001';
    const attachmentId = 'b0700001-0000-0000-0000-000000000001';
    const candidate = {
      id: productId,
      internalCode: 'ABC',
      defaultName: 'Synthetic product',
      manufacturerPartNumber: null,
      brandName: null,
      manufacturerName: null,
      description: null,
      score: 100,
      matchedBy: ['sku'],
      matchKind: 'exact',
      matchConfidence: 1,
      retrievalSimilarity: 1,
      brandSimilarity: null,
    };
    const value = {
      ...stored,
      id: jobId,
      threadId,
      messageId,
      sourceSnapshotJson: {
        ...stored.sourceSnapshotJson,
        manifests: [
          {
            id: manifestId,
            ordinal: 0,
            tenantId: stored.tenantId,
            threadId,
            messageId,
            status: 'pending',
            attachmentId,
            fileName: 'synthetic.pdf',
            mimeType: 'application/pdf',
            declaredSize: 10,
            actualSize: null,
            contentHash: null,
            provider: 'synthetic',
            connectorId: null,
            providerMessageId: 'synthetic-message',
            providerPartPath: '1',
            providerAttachmentId: null,
            attachment: null,
          },
        ],
        matching: {
          ...stored.sourceSnapshotJson.matching,
          sender: {
            schemaVersion: 1,
            senderHash: 'c'.repeat(64),
            status: 'matched',
            reason: null,
            method: 'exact',
            truncated: false,
            retrievedRows: 1,
            candidates: [
              {
                companyId,
                companyDisplayName: 'Synthetic company',
                contactId,
                contactName: 'Synthetic contact',
                email: 'synthetic@example.invalid',
                matchedBy: ['contact_email'],
              },
            ],
          },
        },
      },
      items: [
        {
          ...stored.items[0]!,
          id: itemId,
          jobId,
          matchStatus: 'matched',
          matchedProductId: productId,
          matchCandidatesJson: {
            ...stored.items[0]!.matchCandidatesJson,
            candidates: [candidate],
          },
        },
      ],
    };
    const baseline = buildExtractionReviewBaseline(value as never);
    expect(baseline.originalSnapshotJson).toMatchObject({
      jobId,
      threadId,
      messageId,
      items: [
        {
          id: itemId,
          matchedProductId: productId,
          matchingReceipt: { candidates: [candidate] },
        },
      ],
      sourceReceipt: {
        manifests: [{ id: manifestId, threadId, messageId, attachmentId }],
        matching: { sender: { candidates: [{ companyId, contactId }] } },
      },
    });
    expect(baseline.currentStateJson).toMatchObject({
      items: [{ itemId, revision: 0, productChoice: { kind: 'unresolved' } }],
      counterparty: { revision: 0, choice: { kind: 'unresolved' } },
    });
  });
  it('preserves DB Decimal precision, identities, uncertainty and unreviewed revision zero', () => {
    const job = storedJob();
    const baseline = build(job);
    expect(baseline.originalSnapshotJson).toMatchObject({
      items: [
        {
          id: job.items[0]!.id,
          ordinal: 0,
          quantity: '99999999999999.1234',
          unitPrice: '999999999999.123456',
          confidence: '0.1234',
        },
      ],
      sourceReceipt: {
        sourceCoverage: { status: 'unknown', declaredAttachmentCount: null },
      },
      provider: { inputTokens: null, outputTokens: null },
    });
    expect(baseline.currentStateJson).toMatchObject({
      schemaVersion: 1,
      items: [
        { itemId: job.items[0]!.id, disposition: 'unreviewed', revision: 0 },
      ],
      counterparty: { revision: 0, choice: { kind: 'unresolved' } },
    });
    expect(baseline.originalSnapshotHash).toMatch(/^[0-9a-f]{64}$/);
    expect(job.items[0]!.quantity.toString()).toBe('99999999999999.1234');
  });
  it('hashes normalized key order deterministically and binds every original fact', () => {
    const a = storedJob();
    const b = storedJob();
    // Reverse keys recursively without dropping nested evidence.
    const reverse = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(reverse)
        : value && typeof value === 'object'
          ? Object.fromEntries(
              Object.entries(value)
                .reverse()
                .map(([key, entry]) => [key, reverse(entry)]),
            )
          : value;
    b.sourceSnapshotJson = reverse(
      a.sourceSnapshotJson,
    ) as typeof b.sourceSnapshotJson;
    expect(build(a).originalSnapshotHash).toBe(build(b).originalSnapshotHash);
    b.items[0]!.quantity = new Prisma.Decimal('1');
    expect(build(a).originalSnapshotHash).not.toBe(
      build(b).originalSnapshotHash,
    );
  });
  it.each([
    'foreign_item',
    'non_uuid_item',
    'wrong_ordinal',
    'receipt_generation',
    'overlong_evidence',
    'unbounded_receipt',
    'noncompleted',
  ] as const)('rejects malformed original %s without truncation', (mode) => {
    const value = storedJob();
    if (mode === 'foreign_item') value.items[0]!.tenantId = 'foreign';
    if (mode === 'non_uuid_item') value.items[0]!.id = 'item-1';
    if (mode === 'wrong_ordinal') value.items[0]!.ordinal = 3;
    if (mode === 'receipt_generation') value.sourceSnapshotJson.generation = 2;
    if (mode === 'overlong_evidence')
      value.items[0]!.sourceEvidenceJson.quote = 'x'.repeat(2001);
    if (mode === 'unbounded_receipt')
      (value.sourceSnapshotJson as Record<string, unknown>).unexpected =
        'x'.repeat(100_001);
    if (mode === 'noncompleted') value.status = 'processing';
    expect(() => build(value)).toThrow();
  });
  it('stores empty originals without inventing evidence', () => {
    const value = storedJob();
    value.items = [];
    expect(build(value)).toMatchObject({
      originalSnapshotJson: { items: [] },
      currentStateJson: { items: [] },
    });
  });
  it('keeps new completions strict while legacy preserves null historical evidence', () => {
    const value = storedJob();
    const legacy = {
      ...value,
      sourceSchemaVersion: null,
      sourceSnapshotJson: null,
      items: value.items.map((item) => ({
        ...item,
        sourceEvidenceJson: null,
        matchCandidatesJson: { candidates: [], truncated: false },
      })),
    };
    expect(() => buildExtractionReviewBaseline(legacy as never)).toThrow(
      'Invalid completed review baseline',
    );
    const captured = { ...value.sourceSnapshotJson };
    Reflect.deleteProperty(captured, 'matching');
    const baseline = buildLegacyExtractionReviewBaseline(
      legacy as never,
      captured,
      'c'.repeat(64),
    );
    const original = readExtractionReviewOriginal(
      baseline.originalSnapshotJson,
    );
    expect(original).toMatchObject({
      provenance: 'legacy',
      sourceSchemaVersion: null,
      sourceReceipt: null,
      observedSenderHash: 'c'.repeat(64),
      items: [{ sourceEvidence: null, matchingReceipt: null }],
    });
  });
  it('retains recognized saved evidence when an older known-source result has no baseline', () => {
    const value = storedJob();
    const captured = { ...value.sourceSnapshotJson };
    Reflect.deleteProperty(captured, 'matching');
    const original = readExtractionReviewOriginal(
      buildLegacyExtractionReviewBaseline(
        value as never,
        captured,
        'd'.repeat(64),
      ).originalSnapshotJson,
    );
    expect(original).toMatchObject({
      provenance: 'legacy',
      sourceSchemaVersion: 2,
      sourceReceipt: value.sourceSnapshotJson,
      observedSenderHash: 'd'.repeat(64),
      items: [
        {
          sourceEvidence: value.items[0]!.sourceEvidenceJson,
          matchingReceipt: value.items[0]!.matchCandidatesJson,
        },
      ],
    });
  });
  it('rejects legacy capture with foreign manifest ancestry or ambiguous item identity', () => {
    const value = storedJob();
    const legacy = { ...value, sourceSchemaVersion: null };
    const captured = { ...value.sourceSnapshotJson };
    Reflect.deleteProperty(captured, 'matching');
    legacy.items[0]!.ordinal = 2;
    expect(() =>
      buildLegacyExtractionReviewBaseline(
        legacy as never,
        captured,
        'c'.repeat(64),
      ),
    ).toThrow('Invalid legacy item ancestry');
    expect(() =>
      buildLegacyExtractionReviewBaseline(
        { ...legacy, items: [] } as never,
        { ...captured, generation: 9 },
        'c'.repeat(64),
      ),
    ).toThrow('Invalid legacy captured identity');
  });
});

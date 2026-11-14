import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  EXTRACTION_REVIEW_MAX_BYTES,
  EXTRACTION_REVIEW_MAX_ITEMS,
  EXTRACTION_REVIEW_SCHEMA_VERSION,
  postgresUuidSchema,
  reviewFactsSchema,
  reviewStateSchema,
} from './inbox-extraction-review.types';

const text = (max = 1000) => z.string().max(max);
const nullableText = (max = 1000) => text(max).nullable();
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const id = postgresUuidSchema;
const referenceId = id;
const unitInterval = z.number().finite().min(0).max(1);
const segment = z
  .object({
    start: count,
    end: count,
    kind: z.enum(['literal', 'formula', 'scaffold']),
    page: count.optional(),
    sheet: text(1000).optional(),
    row: count.optional(),
    cell: text(40).optional(),
    valueType: text(80).optional(),
  })
  .strict()
  .refine((value) => value.end >= value.start, 'Invalid original coordinates');
const evidence = z
  .object({
    sourceId: text(100),
    windowId: text(120),
    quote: text(2000).min(1),
    start: count,
    end: count,
    segments: z.array(segment).max(2000),
    basis: z.literal('ocr_transcription').optional(),
  })
  .strict()
  .refine(
    (value) => value.end - value.start === value.quote.length,
    'Invalid original quote offsets',
  );
const usage = z
  .object({
    status: z.enum(['known', 'partial', 'unknown']),
    inputTokens: count.nullable(),
    outputTokens: count.nullable(),
  })
  .strict();
const rerankGroup = z
  .object({
    groupId: text(160),
    itemIndex: count.max(39),
    status: z.enum(['ranked', 'unranked']),
    reason: nullableText(160),
    candidateIds: z.array(referenceId).max(5),
  })
  .strict();
const rerank = z.union([
  z
    .object({
      status: z.enum(['not_requested', 'skipped']),
      reason: nullableText(160),
    })
    .strict(),
  z
    .object({
      status: z.enum(['succeeded', 'skipped', 'failed']),
      provider: nullableText(160),
      model: nullableText(255),
      responseId: nullableText(1000),
      dispatched: z.boolean(),
      usage,
      estimatedCostUsd: z.number().finite().nonnegative().nullable(),
      groups: z.array(rerankGroup).max(40),
      failureCode: text(160).optional(),
      failureDetail: text(1000).optional(),
    })
    .strict(),
]);
const appliedPolicy = z
  .object({
    revision: count,
    policyHash: hash,
    patternsHash: hash,
    confidenceThreshold: unitInterval,
  })
  .strict();
const sender = z.union([
  z
    .object({
      schemaVersion: z.literal(1),
      senderHash: hash,
      status: z.literal('not_evaluated'),
      reason: z.literal('companies_permission_required'),
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(1),
      senderHash: hash,
      status: z.enum(['matched', 'ambiguous', 'not_found', 'unknown']),
      reason: nullableText(160),
      method: z.enum(['exact', 'domain']).nullable(),
      truncated: z.boolean(),
      retrievedRows: count,
      candidates: z
        .array(
          z
            .object({
              companyId: referenceId,
              companyDisplayName: text(10_000),
              contactId: referenceId.nullable(),
              contactName: nullableText(10_000),
              email: nullableText(254),
              matchedBy: z
                .array(
                  z.enum([
                    'contact_email',
                    'company_email',
                    'contact_domain',
                    'company_domain',
                  ]),
                )
                .max(4),
            })
            .strict(),
        )
        .max(5),
    })
    .strict(),
]);
const matching = z
  .object({
    schemaVersion: z.literal(1),
    matcherVersion: text(160),
    policy: appliedPolicy.nullable(),
    policyStatus: z.enum(['applied', 'unavailable']),
    sender,
    rerank,
  })
  .strict();
const itemMatching = z.union([
  z
    .object({
      schemaVersion: z.literal(1),
      outcome: z.literal('unknown'),
      reason: z.enum(['policy_unavailable', 'matching_deadline']),
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(1),
      outcome: z.enum(['evaluated', 'unknown', 'suppressed']),
      method: z.enum(['exact', 'fuzzy']).nullable(),
      coverage: z.enum([
        'complete_exact',
        'bounded_token_search',
        'incomplete',
        'none',
      ]),
      reason: nullableText(160),
      retrievedRows: count,
      truncated: z.boolean(),
      matchConfidence: unitInterval.nullable(),
      policyRevision: count,
      policyHash: hash,
      confidenceThreshold: unitInterval,
      patternsHash: hash,
    })
    .strict(),
]);
const candidate = z
  .object({
    id: referenceId,
    internalCode: nullableText(10_000),
    defaultName: text(10_000),
    manufacturerPartNumber: nullableText(10_000),
    brandName: nullableText(10_000),
    manufacturerName: nullableText(10_000),
    description: nullableText(1000),
    score: z.number().finite().min(0).max(100),
    matchedBy: z.array(text(100)).max(10),
    matchKind: z.enum(['exact', 'fuzzy']),
    matchConfidence: unitInterval,
    retrievalSimilarity: unitInterval,
    brandSimilarity: unitInterval.nullable(),
  })
  .strict();
const itemReceipt = z
  .object({
    schemaVersion: z.literal(1),
    matcherVersion: text(160),
    matching: itemMatching,
    rerank: rerankGroup.nullable(),
    candidates: z.array(candidate).max(5),
    truncated: z.boolean(),
  })
  .strict();
const sourceEntry = z
  .object({
    sourceId: text(100),
    kind: z.enum(['body', 'attachment']),
    fileName: text(160).optional(),
    outcome: z.enum([
      'included',
      'empty',
      'pending',
      'failed',
      'quarantined',
      'missing',
      'unsupported',
      'needs_ocr',
      'resource_limit',
    ]),
    reason: text(160).optional(),
    method: nullableText(160),
    version: nullableText(160),
    byteHash: hash.nullable(),
    textHash: hash.nullable(),
    nativeCharCount: count,
    includedCharCount: count,
    truncatedCharCount: count,
    nativeCoverage: z.enum(['complete', 'partial', 'unknown']).optional(),
    coverageReasons: z.array(text(160)).max(64).optional(),
    basis: z.literal('ocr_transcription').optional(),
    visualCoverage: z.literal('unknown').optional(),
    ocr: z
      .object({
        provider: nullableText(160),
        model: nullableText(255),
        responseId: nullableText(1000),
        usage,
        status: z.enum(['succeeded', 'needs_manual', 'failed']),
        failureCode: text(160).optional(),
        transcriptHash: hash.nullable(),
      })
      .strict()
      .optional(),
    windows: z
      .array(
        z
          .object({
            windowId: text(120),
            start: count,
            end: count,
            segments: z.array(segment).max(12_000),
          })
          .strict(),
      )
      .max(12_000),
  })
  .strict();
const manifest = z
  .object({
    id,
    ordinal: count.max(9),
    tenantId: text(160),
    threadId: id,
    messageId: id,
    status: text(80),
    attachmentId: id.nullable(),
    fileName: text(1000),
    mimeType: text(255),
    declaredSize: count,
    actualSize: count.nullable(),
    contentHash: hash.nullable(),
    provider: text(160),
    connectorId: nullableText(1000),
    providerMessageId: text(10_000),
    providerPartPath: text(1000),
    providerAttachmentId: nullableText(10_000),
    attachment: z
      .object({
        uploadState: text(80),
        fileSize: count,
        contentHash: hash.nullable(),
        entityType: nullableText(160),
        entityId: nullableText(160),
        fileName: text(1000),
        mimeType: text(255),
      })
      .strict()
      .nullable(),
  })
  .strict();
const sourceReceipt = z
  .object({
    sourceSchemaVersion: count,
    policyVersion: text(160),
    sourceHash: hash,
    generation: count,
    bodyHash: hash,
    descriptor: z
      .object({
        hash: nullableText(160),
        count: count.nullable(),
        status: nullableText(80),
        sealed: z.boolean(),
        declaredTotalSize: z
          .string()
          .regex(/^\d{1,20}$/)
          .nullable(),
      })
      .strict(),
    manifests: z.array(manifest).max(10),
    sourceCoverage: z
      .object({
        status: z.enum(['complete', 'partial', 'unknown']),
        declaredAttachmentCount: count.nullable(),
        representedAttachmentCount: count.max(10),
        unrepresentedAttachmentCount: count.nullable(),
        sources: z.array(sourceEntry).max(11),
      })
      .strict(),
    outcome: z.enum(['ready', 'no_text', 'incomplete']),
    inputCharCount: count.max(12_000),
    inputTruncated: z.boolean(),
    matching,
    extraction: z
      .object({
        method: z.literal('regex'),
        version: text(160),
        scanTruncated: z.boolean(),
        providerFailure: z
          .object({
            code: text(160),
            status: count.nullable(),
            provider: text(160),
            model: text(255),
            usage,
          })
          .strict(),
      })
      .strict()
      .optional(),
  })
  .strict();
export const originalItem = reviewFactsSchema
  .extend({
    id,
    ordinal: count.max(39),
    rawText: text(500).min(1),
    confidence: z.string().regex(/^(?:0(?:\.\d{1,4})?|1(?:\.0{1,4})?)$/),
    matchStatus: z.enum(['matched', 'ambiguous', 'not_found']),
    matchedProductId: referenceId.nullable(),
    sourceEvidence: evidence,
    matchingReceipt: itemReceipt,
  })
  .strict();
const originalSchema = z
  .object({
    schemaVersion: z.literal(EXTRACTION_REVIEW_SCHEMA_VERSION),
    tenantId: text(160),
    jobId: id,
    threadId: id,
    messageId: id,
    generation: count,
    sourceSchemaVersion: count,
    sourceHash: hash,
    completedAt: z.string().datetime(),
    promptVersion: text(40),
    inputCharCount: count.max(12_000),
    inputTruncated: z.boolean(),
    provider: z
      .object({
        code: nullableText(160),
        model: nullableText(255),
        responseId: nullableText(1000),
        inputTokens: count.nullable(),
        outputTokens: count.nullable(),
      })
      .strict(),
    sourceReceipt,
    items: z.array(originalItem).max(EXTRACTION_REVIEW_MAX_ITEMS),
  })
  .strict();
const capturedSourceSchema = sourceReceipt.omit({
  matching: true,
  extraction: true,
});
const legacyOriginalSchema = originalSchema
  .extend({
    provenance: z.literal('legacy'),
    sourceSchemaVersion: count.nullable(),
    completedAt: z.string().datetime().nullable(),
    sourceReceipt: sourceReceipt.nullable(),
    capturedSource: capturedSourceSchema,
    observedSenderHash: hash,
    items: z
      .array(
        originalItem.extend({
          sourceEvidence: evidence.nullable(),
          matchingReceipt: itemReceipt.nullable(),
        }),
      )
      .max(EXTRACTION_REVIEW_MAX_ITEMS),
  })
  .strict();
export type ExtractionReviewOriginal =
  | z.infer<typeof originalSchema>
  | z.infer<typeof legacyOriginalSchema>;
export function readExtractionReviewOriginal(
  value: unknown,
): ExtractionReviewOriginal {
  return z.union([originalSchema, legacyOriginalSchema]).parse(value);
}
type CompletedJob = Prisma.EmailExtractionJobGetPayload<{
  include: { items: true };
}>;

/** Canonical JSON: object keys sorted recursively; array order is meaningful. */
export function canonicalReviewJson(value: unknown): string {
  const canonical = canonicalReviewJson;
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

/** Accept only transaction-reread server rows. Never a client payload/provider object. */
export function buildExtractionReviewBaseline(job: CompletedJob): {
  originalSchemaVersion: number;
  originalSnapshotHash: string;
  originalSnapshotJson: Prisma.InputJsonObject;
  currentStateJson: Prisma.InputJsonObject;
} {
  if (
    job.status !== 'completed' ||
    !job.completedAt ||
    job.sourceSchemaVersion === null
  )
    throw new Error('Invalid completed review baseline');
  const items = [...job.items].sort((a, b) => a.ordinal - b.ordinal);
  if (
    new Set(items.map((item) => item.id)).size !== items.length ||
    items.some(
      (item, ordinal) =>
        item.tenantId !== job.tenantId ||
        item.jobId !== job.id ||
        item.ordinal !== ordinal,
    )
  )
    throw new Error('Invalid original item ancestry');
  const value = originalSchema.parse({
    schemaVersion: EXTRACTION_REVIEW_SCHEMA_VERSION,
    tenantId: job.tenantId,
    jobId: job.id,
    threadId: job.threadId,
    messageId: job.messageId,
    generation: job.generation,
    sourceSchemaVersion: job.sourceSchemaVersion,
    sourceHash: job.sourceContentHash,
    completedAt: job.completedAt.toISOString(),
    promptVersion: job.promptVersion,
    inputCharCount: job.inputCharCount,
    inputTruncated: job.inputTruncated,
    provider: {
      code: job.providerCode,
      model: job.model,
      responseId: job.providerResponseId,
      inputTokens: job.inputTokenCount,
      outputTokens: job.outputTokenCount,
    },
    sourceReceipt: job.sourceSnapshotJson,
    items: items.map((item) => ({
      id: item.id,
      ordinal: item.ordinal,
      rawText: item.rawText,
      sku: item.sku,
      mpn: item.mpn,
      brand: item.brand,
      description: item.description,
      quantity: item.quantity?.toString() ?? null,
      unit: item.unit,
      unitPrice: item.unitPrice?.toString() ?? null,
      currencyCode: item.currencyCode,
      confidence: item.confidence.toString(),
      matchStatus: item.matchStatus,
      matchedProductId: item.matchedProductId,
      sourceEvidence: item.sourceEvidenceJson,
      matchingReceipt: item.matchCandidatesJson,
    })),
  });
  if (
    value.sourceReceipt.generation !== job.generation ||
    value.sourceReceipt.sourceHash !== job.sourceContentHash ||
    value.sourceReceipt.sourceSchemaVersion !== job.sourceSchemaVersion ||
    value.sourceReceipt.inputCharCount !== job.inputCharCount ||
    value.sourceReceipt.inputTruncated !== job.inputTruncated
  )
    throw new Error('Invalid original source identity');
  if (
    value.sourceReceipt.manifests.some(
      (entry) =>
        entry.tenantId !== job.tenantId ||
        entry.threadId !== job.threadId ||
        entry.messageId !== job.messageId,
    )
  )
    throw new Error('Invalid original manifest ancestry');
  const serialized = canonicalReviewJson(value);
  if (Buffer.byteLength(serialized, 'utf8') > EXTRACTION_REVIEW_MAX_BYTES)
    throw new Error('Original review snapshot exceeds bounds');
  const state = reviewStateSchema.parse({
    schemaVersion: EXTRACTION_REVIEW_SCHEMA_VERSION,
    items: value.items.map((item) => ({
      itemId: item.id,
      revision: 0,
      disposition: 'unreviewed',
      facts: reviewFactsSchema.parse({
        sku: item.sku,
        mpn: item.mpn,
        brand: item.brand,
        description: item.description,
        quantity: item.quantity,
        unit: item.unit,
        unitPrice: item.unitPrice,
        currencyCode: item.currencyCode,
      }),
      productChoice: { kind: 'unresolved' },
      reason: null,
    })),
    counterparty: { revision: 0, choice: { kind: 'unresolved' }, reason: null },
  });
  return {
    originalSchemaVersion: EXTRACTION_REVIEW_SCHEMA_VERSION,
    originalSnapshotHash: createHash('sha256').update(serialized).digest('hex'),
    originalSnapshotJson: JSON.parse(serialized) as Prisma.InputJsonObject,
    currentStateJson: state as unknown as Prisma.InputJsonObject,
  };
}

/** First explicit review only. Capture metadata identifies today's source; missing
 * historical evidence stays null and never becomes a synthetic known receipt. */
export function buildLegacyExtractionReviewBaseline(
  job: CompletedJob,
  capturedSource: unknown,
  observedSenderHash: string,
) {
  if (job.status !== 'completed')
    throw new Error('Invalid legacy review baseline');
  const items = [...job.items].sort((a, b) => a.ordinal - b.ordinal);
  if (
    items.some(
      (item, ordinal) =>
        item.ordinal !== ordinal ||
        item.tenantId !== job.tenantId ||
        item.jobId !== job.id,
    ) ||
    new Set(items.map((item) => item.id)).size !== items.length
  )
    throw new Error('Invalid legacy item ancestry');
  const capture = capturedSourceSchema.parse(capturedSource);
  const saved = sourceReceipt.safeParse(job.sourceSnapshotJson);
  const retainedReceipt =
    saved.success &&
    saved.data.generation === job.generation &&
    saved.data.sourceSchemaVersion === job.sourceSchemaVersion &&
    saved.data.sourceHash === job.sourceContentHash &&
    saved.data.sourceHash === capture.sourceHash &&
    saved.data.inputCharCount === job.inputCharCount &&
    saved.data.inputTruncated === job.inputTruncated &&
    saved.data.manifests.every(
      (entry) =>
        entry.tenantId === job.tenantId &&
        entry.threadId === job.threadId &&
        entry.messageId === job.messageId,
    )
      ? saved.data
      : null;
  const value = legacyOriginalSchema.parse({
    schemaVersion: 1,
    provenance: 'legacy',
    tenantId: job.tenantId,
    jobId: job.id,
    threadId: job.threadId,
    messageId: job.messageId,
    generation: job.generation,
    sourceSchemaVersion: job.sourceSchemaVersion,
    sourceHash: capture.sourceHash,
    completedAt: job.completedAt?.toISOString() ?? null,
    promptVersion: job.promptVersion,
    inputCharCount: job.inputCharCount,
    inputTruncated: job.inputTruncated,
    provider: {
      code: job.providerCode,
      model: job.model,
      responseId: job.providerResponseId,
      inputTokens: job.inputTokenCount,
      outputTokens: job.outputTokenCount,
    },
    sourceReceipt: retainedReceipt,
    capturedSource: capture,
    observedSenderHash,
    items: items.map((item) => ({
      id: item.id,
      ordinal: item.ordinal,
      rawText: item.rawText,
      sku: item.sku,
      mpn: item.mpn,
      brand: item.brand,
      description: item.description,
      quantity: item.quantity?.toString() ?? null,
      unit: item.unit,
      unitPrice: item.unitPrice?.toString() ?? null,
      currencyCode: item.currencyCode,
      confidence: item.confidence.toString(),
      matchStatus: item.matchStatus,
      matchedProductId: item.matchedProductId,
      sourceEvidence: evidence.safeParse(item.sourceEvidenceJson).data ?? null,
      matchingReceipt:
        itemReceipt.safeParse(item.matchCandidatesJson).data ?? null,
    })),
  });
  if (
    value.capturedSource.generation !== value.generation ||
    value.capturedSource.manifests.some(
      (m) =>
        m.tenantId !== value.tenantId ||
        m.threadId !== value.threadId ||
        m.messageId !== value.messageId,
    )
  )
    throw new Error('Invalid legacy captured identity');
  const serialized = canonicalReviewJson(value);
  if (Buffer.byteLength(serialized) > EXTRACTION_REVIEW_MAX_BYTES)
    throw new Error('Legacy snapshot exceeds bounds');
  const currentState = reviewStateSchema.parse({
    schemaVersion: 1,
    items: value.items.map((item) => ({
      itemId: item.id,
      revision: 0,
      disposition: 'unreviewed',
      facts: reviewFactsSchema.parse(
        Object.fromEntries(
          Object.keys(reviewFactsSchema.shape).map((key) => [
            key,
            item[key as keyof typeof item],
          ]),
        ),
      ),
      productChoice: { kind: 'unresolved' },
      reason: null,
    })),
    counterparty: { revision: 0, choice: { kind: 'unresolved' }, reason: null },
  });
  return {
    originalSchemaVersion: 1,
    originalSnapshotHash: createHash('sha256').update(serialized).digest('hex'),
    originalSnapshotJson: JSON.parse(serialized) as Prisma.InputJsonObject,
    currentStateJson: currentState as unknown as Prisma.InputJsonObject,
  };
}

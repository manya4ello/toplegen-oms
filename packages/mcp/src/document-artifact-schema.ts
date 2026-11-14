import { z } from 'zod';
export const artifactUuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
export const artifactKindSchema = z.enum(['fiscal_document', 'linked_document']);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/).refine(value => Number.isFinite(Date.parse(value)));
export const artifactPrepareSchema = z.strictObject({ attachmentId: artifactUuid });
export const artifactVersionShape = { expectedRevision: count, sourceUpdatedAt: date, sourceFingerprint: hash };
export const artifactMutationShape = { ...artifactVersionShape, operationId: artifactUuid, confirmed: z.literal(true) };
export const artifactPublishSchema = z.strictObject({ ...artifactMutationShape, attachmentId: artifactUuid, attachmentHash: hash, attachmentSize: count.min(1) });
export const artifactUnpublishSchema = z.strictObject(artifactMutationShape);
const source = z.strictObject({ kind: artifactKindSchema, id: artifactUuid, tenantId: z.string(), updatedAt: date, fingerprint: hash,
  parentType: z.enum(['sales_order', 'company']), parentId: artifactUuid, companyId: artifactUuid, companyName: z.string(),
  documentNo: z.string(), documentType: z.string(), title: z.string(), provider: z.string().nullable(), externalId: z.string().nullable(),
  currencyCode: z.string().nullable(), totalAmount: z.string().nullable(), vatAmount: z.string().nullable(), issuedAt: date.nullable() });
export const artifactStateSchema = z.strictObject({ source, revision: count, state: z.enum(['check_on_download', 'unavailable', 'unpublished']),
  attachmentId: artifactUuid.nullable(), operationId: artifactUuid.nullable(),
  operationState: z.enum(['applied_current', 'unpublished_or_unavailable', 'unknown_or_superseded']).nullable(), publishedAt: date.nullable(),
  provenance: z.literal('operator_verified_existing_pdf') });
export const artifactPreparedSchema = artifactStateSchema.extend({ confirmation: z.strictObject({ ...artifactVersionShape,
  attachmentId: artifactUuid, attachmentHash: hash, attachmentSize: count.min(1) }),
  file: z.strictObject({ id: artifactUuid, fileName: z.string(), size: count.min(1) }), requiresConfirmation: z.literal(true) });
export const artifactResponseSchemas = {
  DocumentArtifactPrepare: artifactPrepareSchema, DocumentArtifactPublish: artifactPublishSchema, DocumentArtifactUnpublish: artifactUnpublishSchema,
  DocumentArtifactState: artifactStateSchema, DocumentArtifactPrepared: artifactPreparedSchema,
  DocumentArtifactSources: z.strictObject({ items: z.array(artifactStateSchema), nextCursor: artifactUuid.nullable() }),
  DocumentArtifactCandidates: z.strictObject({ source, items: z.array(z.strictObject({ id: artifactUuid, fileName: z.string(), fileSize: count, mimeType: z.string() })), nextCursor: artifactUuid.nullable() }),
  DocumentArtifactError: z.strictObject({ statusCode: count.optional(), code: z.string().optional(), message: z.union([z.string(), z.array(z.string())]).optional(), error: z.string().optional() }),
};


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
const schemas = {
  DocumentArtifactPrepare: artifactPrepareSchema, DocumentArtifactPublish: artifactPublishSchema, DocumentArtifactUnpublish: artifactUnpublishSchema,
  DocumentArtifactState: artifactStateSchema, DocumentArtifactPrepared: artifactPreparedSchema,
  DocumentArtifactSources: z.strictObject({ items: z.array(artifactStateSchema), nextCursor: artifactUuid.nullable() }),
  DocumentArtifactCandidates: z.strictObject({ source, items: z.array(z.strictObject({ id: artifactUuid, fileName: z.string(), fileSize: count, mimeType: z.string() })), nextCursor: artifactUuid.nullable() }),
  DocumentArtifactError: z.strictObject({ statusCode: count.optional(), code: z.string().optional(), message: z.union([z.string(), z.array(z.string())]).optional(), error: z.string().optional() }),
};
export function documentArtifactSchemas() {
  return Object.fromEntries(Object.entries(schemas).map(([name, schema]) => {
    const { $schema: _dialect, ...value } = z.toJSONSchema(schema, { io: 'input' });
    return [name, value];
  }));
}
const content = (name: string) => ({ 'application/json': { schema: { $ref: `#/components/schemas/${name}` } } });
export function documentArtifactPaths() {
  const base = '/api/v1/documents/artifacts/{kind}';
  const description = 'Employee session/PAT/OAuth only. Current kind-specific publication, parent attachment read and CRM access apply to all operations. Fiscal requires balances.write and companies.read for company-only sources or sales_order.read for order-backed sources. Linked requires sales_order.read and sales_order.manage. Existing PDF is operator-verified, not provider-attested. No provider fetches. Prepare never publishes. Persist exact command and operation UUID before confirm/unpublish; confirmed:true is required. GET recovers uncertain acknowledgement; never automatically retry. Stale operation cannot resurrect withdrawn/replaced publication. State check_on_download is conditional byte availability.';
  const parameters = [{ name: 'kind', in: 'path', required: true, schema: { type: 'string', enum: ['fiscal_document', 'linked_document'] } }];
  const id = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
  const errors = Object.fromEntries([400, 401, 403, 404, 409, 503].map(code => [String(code), { description: code === 409 ? 'Superseded source/version/operation; read current state' : 'Strict input, current authority or availability error', content: content('DocumentArtifactError') }]));
  const read = (operationId: string, output: string, query: string, withId: boolean) => ({ operationId, description,
    parameters: [...parameters, ...(withId ? [id] : []), { name: query, in: 'query', required: false, description: 'Only this optional query key is accepted; repeated or unknown keys rejected.', schema: { type: 'string', format: 'uuid' } }],
    responses: { '200': { description: 'Current permission-filtered state', content: content(output) }, ...errors } });
  const write = (operationId: string, input: string, output: string) => ({ operationId, description, parameters: [...parameters, id],
    requestBody: { required: true, content: content(input) }, responses: { '201': { description: 'Prepared review or committed current mapping', content: content(output) }, ...errors } });
  return {
    [base]: { get: read('listDocumentArtifactSources', 'DocumentArtifactSources', 'after', false) },
    [`${base}/{id}`]: { get: read('getDocumentArtifact', 'DocumentArtifactState', 'operationId', true) },
    [`${base}/{id}/candidates`]: { get: read('listDocumentArtifactCandidates', 'DocumentArtifactCandidates', 'after', true) },
    [`${base}/{id}/prepare`]: { post: write('prepareDocumentArtifact', 'DocumentArtifactPrepare', 'DocumentArtifactPrepared') },
    [`${base}/{id}/confirm`]: { post: write('confirmDocumentArtifact', 'DocumentArtifactPublish', 'DocumentArtifactState') },
    [`${base}/{id}/unpublish`]: { post: write('unpublishDocumentArtifact', 'DocumentArtifactUnpublish', 'DocumentArtifactState') },
  };
}

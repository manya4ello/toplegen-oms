/** FEAT-131: additive public projections over the native participant lifecycle. */
export function participantApiPaths() {
  const id = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
  const key = { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', minLength: 1, maxLength: 160 } };
  const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' };
  const proof = { type: 'object', required: ['revisionId', 'revisionNo', 'revisionSnapshotHash'], properties: { revisionId: { type: 'string' }, revisionNo: { type: 'integer', minimum: 1 }, revisionSnapshotHash: hash } };
  const roles = ['dealer', 'endCustomer', 'quoteRecipient', 'buyerPayer', 'shipTo', 'pricingParty'];
  const participants = { type: 'object', additionalProperties: false, required: ['scheme', ...roles], properties: { scheme: { enum: ['dealer_sale', 'direct_customer', 'customer_quote_dealer_order'] }, ...Object.fromEntries(roles.map(role => [role, { type: 'string', format: 'uuid' }])) } };
  const responses = { '200': { description: 'Canonical authorized result or exact replay' }, '201': { description: 'Created order or portal decision' }, '400': { description: 'Invalid command' }, '401': { description: 'Authentication required' }, '403': { description: 'Current authority denied' }, '404': { description: 'Resource unavailable in current scope' }, '409': { description: 'Stale revision/version, released revision or key/body conflict' } };
  const mutation = (operationId: string, permissions: string[], schema: unknown) => ({ operationId, 'x-required-permissions': permissions, description: 'Explicit operator command. Preserve exact body and Idempotency-Key. On uncertain acknowledgement read current state before explicitly replaying the same request. Never automatically retry with a new key. Relationships grant no portal access.', parameters: [id, key], requestBody: { required: true, content: { 'application/json': { schema } } }, responses });
  return {
    '/api/v1/rfqs/{id}/participants': { patch: mutation('confirmRfqParticipants', ['rfq.write', 'companies.read'], { type: 'object', required: ['expectedVersion', 'participants'], properties: { expectedVersion: { type: 'integer', minimum: 0 }, participants } }) },
    '/api/v1/quotations/{id}/participants': { patch: mutation('confirmQuotationParticipants', ['quotation.manage', 'companies.read'], { type: 'object', required: ['revisionId', 'revisionNo', 'baseSnapshotHash', 'participants'], properties: { revisionId: { type: 'string' }, revisionNo: { type: 'integer', minimum: 1 }, baseSnapshotHash: hash, participants } }) },
    '/api/v1/quotations/{id}/conversion-preview': { get: { operationId: 'getQuotationConversionPreview', 'x-required-permissions': ['quotation.read', 'sales_order.manage'], description: 'Exact accepted revision proof, roles and customer subtotal; no costs. Legacy unknown roles stay null.', parameters: [id], responses } },
    '/api/v1/sales-orders/from-quotation/{id}': { post: mutation('confirmQuotationConversion', ['sales_order.manage', 'quotation.read'], proof) },
  };
}

/** FEAT-131: additive public projections over the native participant lifecycle. */
export function participantApiPaths() {
  const id = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
  const key = { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', minLength: 1, maxLength: 160 } };
  const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' };
  const proof = { type: 'object', required: ['revisionId', 'revisionNo', 'revisionSnapshotHash'], properties: { revisionId: { type: 'string' }, revisionNo: { type: 'integer', minimum: 1 }, revisionSnapshotHash: hash } };
  const roleDescriptions = {
    dealer: 'Dealer or intermediary', endCustomer: 'End customer using the goods',
    quoteRecipient: 'Recipient of the customer quotation', buyerPayer: 'Contractual buyer and payer',
    shipTo: 'Company receiving delivery', pricingParty: 'Company whose price terms apply',
  };
  const participants = { type: 'object', additionalProperties: false, required: ['scheme', ...Object.keys(roleDescriptions)], properties: {
    scheme: { enum: ['dealer_sale', 'direct_customer', 'customer_quote_dealer_order'] },
    ...Object.fromEntries(Object.entries(roleDescriptions).map(([role, description]) => [role, { type: 'string', format: 'uuid', description }])),
  } };
  const version = { type: 'integer', minimum: 0, maximum: 2147483646 };
  const count = { type: 'integer', minimum: 0 };
  const documentCounts = { oneOf: [
    { type: 'object', additionalProperties: false, required: ['status', 'draft', 'issued', 'unissued'], properties: {
      status: { const: 'available' }, draft: count, issued: count, unissued: count,
    } },
    { type: 'object', additionalProperties: false, required: ['status'], properties: { status: { const: 'permission_required' } } },
  ] };
  const impact = { type: 'object', additionalProperties: false,
    required: ['participantsVersion', 'routingSnapshotUnchanged', 'portalRequesterEffect', 'quotations', 'salesOrders'],
    properties: { participantsVersion: count, routingSnapshotUnchanged: { type: 'boolean' },
      portalRequesterEffect: { enum: ['hide_live_rfq', 'live_rfq_hidden'] }, quotations: documentCounts, salesOrders: documentCounts } };
  const correction = { type: 'object', additionalProperties: false,
    required: ['role', 'companyId', 'taxId', 'reason', 'expectedVersion'],
    properties: { role: { enum: ['requester', 'endCustomer'] }, companyId: { type: 'string', format: 'uuid' },
      taxId: { type: 'string', minLength: 1, maxLength: 150, description: 'Exact tax ID on the selected active company card, preserving leading zeroes.' },
      reason: { type: 'string', minLength: 1, maxLength: 2000 }, expectedVersion: version } };
  const responses = { '200': { description: 'Canonical authorized result or exact replay' }, '201': { description: 'Created order or portal decision' }, '400': { description: 'Invalid command' }, '401': { description: 'Authentication required' }, '403': { description: 'Current authority denied' }, '404': { description: 'Resource unavailable in current scope' }, '409': { description: 'Stale revision/version, released revision or key/body conflict' } };
  const mutation = (operationId: string, permissions: string[], schema: unknown) => ({ operationId, 'x-required-permissions': permissions, description: 'Explicit operator command. Preserve exact body and Idempotency-Key. On uncertain acknowledgement read current state before explicitly replaying the same request. Never automatically retry with a new key. Relationships grant no portal access.', parameters: [id, key], requestBody: { required: true, content: { 'application/json': { schema } } }, responses });
  return {
    '/api/v1/rfqs/{id}/participant-correction/impact': { get: {
      operationId: 'getRfqParticipantCorrectionImpact', 'x-required-permissions': ['rfq.read', 'companies.read'],
      description: 'Staff only. Counts visible downstream documents by release state. A restricted section omits counts. The preview describes the effect of changing the requester on portal access.',
      parameters: [{ ...id, schema: { type: 'string', format: 'uuid' } }],
      responses: { '200': { description: 'Authorized impact and current version', content: { 'application/json': { schema: impact } } },
        '400': responses['400'], '401': responses['401'], '403': responses['403'], '404': responses['404'] },
    } },
    '/api/v1/rfqs/{id}/participant-correction': { patch: {
      ...mutation('confirmRfqParticipantCorrection', ['rfq.read', 'rfq.write', 'companies.read'], correction),
      description: 'Staff only. Correct one RFQ header role after reviewing the impact. Changing the requester permanently hides the live RFQ from portal users. The correction is recorded in history. Existing documents and commercial role snapshots retain their independent evidence. Replay the identical key and command after an uncertain acknowledgement.',
      parameters: [{ ...id, schema: { type: 'string', format: 'uuid' } }, key],
      responses: { '200': { description: 'Current authorized RFQ workspace', content: { 'application/json': { schema: { $ref: '#/components/schemas/RfqWorkspace' } } } },
        '400': responses['400'], '401': responses['401'], '403': responses['403'], '404': responses['404'], '409': responses['409'] },
    } },
    '/api/v1/rfqs/{id}/participants': { patch: mutation('confirmRfqParticipants', ['rfq.write', 'companies.read'], { type: 'object', required: ['expectedVersion', 'participants'], properties: { expectedVersion: { type: 'integer', minimum: 0 }, participants } }) },
    '/api/v1/quotations/{id}/participants': { patch: mutation('confirmQuotationParticipants', ['quotation.manage', 'companies.read'], { type: 'object', required: ['revisionId', 'revisionNo', 'baseSnapshotHash', 'participants'], properties: { revisionId: { type: 'string' }, revisionNo: { type: 'integer', minimum: 1 }, baseSnapshotHash: hash, participants } }) },
    '/api/v1/quotations/{id}/conversion-preview': { get: { operationId: 'getQuotationConversionPreview', 'x-required-permissions': ['quotation.read', 'sales_order.manage'], description: 'Exact accepted revision proof, roles and customer subtotal; no costs. Legacy unknown roles stay null.', parameters: [id], responses } },
    '/api/v1/sales-orders/from-quotation/{id}': { post: mutation('confirmQuotationConversion', ['sales_order.manage', 'quotation.read'], proof) },
  };
}

const id = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
const paging = [
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
  { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
];
const object = { type: 'object', additionalProperties: true };
const json = (schema: unknown) => ({ description: 'Current customer-facing projection', content: { 'application/json': { schema } } });
function read(operationId: string, summary: string, description: string, permissions: string[], parameters: unknown[], response: unknown = object) {
  return { get: { operationId, summary, description, 'x-service-principal-allowed': true,
    'x-required-permissions': permissions, parameters,
    responses: { '200': json(response), '401': { description: 'Invalid or expired bearer' },
      '403': { description: 'Required permission missing' }, '404': { description: 'Unavailable under current tenant or customer authority' },
      '503': { description: 'Durable storage unavailable' } } } };
}

export function servicePrincipalReadPaths() {
  return {
    '/api/v1/tasks/assignees': read('listTaskAssignees', 'List people who may receive a task',
      'Active same-tenant people only. Each item contains id, displayName and roles, without login, email or credentials. Use id and one role as assigneeId/responsibleRoleCode when creating a task.',
      ['tasks.read'], [], { type: 'object', required: ['items'], properties: { items: { type: 'array', items: {
        type: 'object', additionalProperties: false, required: ['id', 'displayName', 'roles'], properties: {
          id: { type: 'string' }, displayName: { type: 'string' }, roles: { type: 'array', items: { type: 'string' } },
        } } } } }),
    '/api/v1/companies/{id}/customer-documents': read('listCustomerFiscalDocuments', 'Read customer iCount document states',
      'Customer company and CRM visibility required. Only customer iCount fiscal documents; excludes purchase-order documents, raw provider JSON and arbitrary provider PDF URLs. Includes cancellation/payment/remaining amounts with unknown retained when source facts are missing. These amounts are provider document facts, not the native AR ledger.',
      ['companies.read', 'sales_order.read'], [id, ...paging]),
    '/api/v1/companies/{id}/customer-balances': read('getCustomerBalances', 'Read native customer receivables and payments',
      'Only receivable and advance_received entries, without source purchase orders. Paginated entries and currency-separated totals remain from the native Toplegen ledger. Additive externalStatement is an independently scoped iCount client statement summary: exact current unique tenant/customer/client binding, latest documents-sync attempt including failure, provider_base currency with ISO unknown, retrieval period and explicit incomplete/unavailable states. It does not change native AR, combine currencies or compare provider totals with native AR. No provider entries, free text, raw JSON or other-customer statistics. Missing or ambiguous binding is null; missing legacy summary is unavailable. Human users additionally require balances.read. Supplier payables and private reconciliation text are withheld.',
      ['companies.read', 'sales_order.read'], [id, ...paging]),
    '/api/v1/shipments/{id}/documents': read('listCustomerShipmentDocuments', 'List customer shipment PDF artifacts',
      'Native shipment items include invoice, packing_list, consignment_note, cmr, air_waybill and bill_of_lading for an outgoing shipment linked to a current customer sales order. Additive relatedOrderDocuments contains only classified native customer invoices of that exact current source order: scope=sales_order and shipmentCoverage=unknown, including partial shipments; these are not shipment-specific totals or proof of a complete customs package. Nonempty notes, unrelated parties, unknown layouts, stale customer/line/price metadata and arbitrary uploads are unavailable. Human users additionally require dashboard.read. downloadPath identifies the matching PDF route.',
      ['shipment.read', 'sales_order.read', 'companies.read'], [id]),
    '/api/v1/shipments/{id}/documents/{documentId}/pdf': {
      get: { operationId: 'downloadCustomerShipmentDocument', summary: 'Read a verified native customer shipment PDF',
        description: 'Rechecks current outbound shipment/customer ownership, document kind, durable render snapshot and exact artifact SHA256/size on every download. A related-order invoice additionally requires the strict current customer/order/party/seller/line classification used by listing; exact stored bytes are returned without generation, allocation or accounting writes. Invoice scope remains the whole related order, with shipment coverage unknown. Human users additionally require dashboard.read. Does not expose arbitrary attachments or HTML templates.',
        'x-service-principal-allowed': true, 'x-required-permissions': ['shipment.read', 'sales_order.read', 'companies.read'],
        parameters: [id, { name: 'documentId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { '200': { description: 'Exact native PDF bytes', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } },
          '401': { description: 'Invalid bearer' }, '403': { description: 'Required permission missing' }, '404': { description: 'Unavailable artifact' } },
      },
    },
  };
}

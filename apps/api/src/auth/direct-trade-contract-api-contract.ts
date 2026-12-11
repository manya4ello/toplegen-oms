const uuid = { type: 'string', format: 'uuid' };
const text = { type: 'string' };
const timestamp = { type: 'string', format: 'date-time' };
const array = (items: object) => ({ type: 'array', items });
const ref = (name: string) => ({ $ref: '#/components/schemas/' + name });
const object = (properties: Record<string, object>, required = Object.keys(properties)) => ({
  type: 'object', additionalProperties: false, properties, required,
});
const json = (schema: object) => ({ 'application/json': { schema } });
const page = (items: object) => object({ items: array(items), nextOffset: { type: ['integer', 'null'], minimum: 0 } });
const errors = { '400': { $ref: '#/components/responses/BadRequest' }, '401': { $ref: '#/components/responses/Unauthorized' },
  '403': { $ref: '#/components/responses/Forbidden' }, '404': { $ref: '#/components/responses/NotFound' } };
const query = (name: string, schema: object) => ({ name, in: 'query', required: false, schema });
const id = { name: 'id', in: 'path', required: true, schema: uuid };
const paging = [query('limit', { type: 'integer', minimum: 1, maximum: 200, default: 50 }), query('offset', { type: 'integer', minimum: 0 })];
const contractProperties = { id: uuid, number: text, contractNo: text, companyId: uuid,
  kind: { enum: ['sales', 'purchase'] }, status: { enum: ['active', 'draft', 'closed', 'voided'] } };
const nullableText = { type: ['string', 'null'] };
export const tradeContractCreateFields = { contractId: uuid, shipmentIds: array(uuid) };

export function tradeContractSchemas() {
  return {
    TradeContract: object({ ...contractProperties, acceptsNewLinks: { type: 'boolean' } }, Object.keys(contractProperties)),
    TradeContractShipment: object({ id: uuid, shipmentNo: text, status: text }),
    TradeContractTrade: object({ id: uuid, recordNo: text, status: text, carrierName: nullableText, trackingRef: nullableText }),
    TradeContractLink: object({ ...tradeContractCreateFields, expectedUpdatedAt: timestamp }, ['contractId', 'expectedUpdatedAt']),
    TradeContractLinkReceipt: object({ id: uuid, contractId: uuid, updatedAt: timestamp }),
  };
}

function list(operationId: string, summary: string, parameters: object[], permissions: string[], item: string) {
  return { get: { operationId, summary, parameters: [...parameters, ...paging], 'x-required-permissions': permissions,
    responses: { '200': { description: 'Page of matching records. Continue with nextOffset until null.', content: json(page(ref(item))) }, ...errors } } };
}

export function tradeContractPaths() {
  return {
    '/api/v1/trade-contracts/eligible': list('listEligibleTradeContracts', 'List active, in-date contracts matching the CRM party and commercial side',
      [query('supplierCompanyId', uuid), query('customerCompanyId', uuid)], ['companies.read', 'purchase_order.write'], 'TradeContract'),
    '/api/v1/trade-contracts/{id}/eligible-shipments': list('listEligibleTradeContractShipments', 'Select shipments belonging to this contract party',
      [id], ['companies.read', 'purchase_order.write', 'shipment.read'], 'TradeContractShipment'),
    '/api/v1/trade-contracts/{id}/trades': list('listContractTradeRecords', 'List all directly linked trades including historical evidence',
      [id], ['companies.read', 'purchase_order.read'], 'TradeContractTrade'),
    '/api/v1/trade-contracts/{id}/shipments': list('listContractShipments', 'List distinct physical shipments across the linked trades',
      [id], ['companies.read', 'shipment.read'], 'TradeContractShipment'),
    '/api/v1/trade-contracts/trades/{id}/link': {
      patch: { operationId: 'linkDirectTradeContract', summary: 'Link an existing contract and append selected shipments to a live trade',
        description: 'Supplying shipment IDs also requires shipment.read. Repeated links are deduplicated.',
        parameters: [id], 'x-required-permissions': ['companies.read', 'purchase_order.write'],
        requestBody: { required: true, content: json(ref('TradeContractLink')) },
        responses: { '200': { description: 'Saved link and trade revision', content: json(ref('TradeContractLinkReceipt')) },
          ...errors, '409': { $ref: '#/components/responses/Conflict' } } },
    },
  };
}

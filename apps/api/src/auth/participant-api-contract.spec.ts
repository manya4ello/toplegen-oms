import { ApiContractController } from './api-contract.controller';
describe('FEAT-131 public participant contract', () => {
  it('publishes the correction effect, required role evidence and nullable RFQ/quote drafts', () => {
    const { paths, components } = new ApiContractController().getOpenApiDocument();
    const update = paths['/api/v1/rfqs/{id}/participant-correction'].patch;
    const read = paths['/api/v1/rfqs/{id}/participant-correction/impact'].get;
    expect(update['x-required-permissions']).toEqual(['rfq.read', 'rfq.write', 'companies.read']);
    expect(read['x-required-permissions']).toEqual(['rfq.read', 'companies.read']);
    expect(update.parameters).toContainEqual(expect.objectContaining({ name: 'Idempotency-Key', required: true }));
    expect(update.requestBody.content['application/json'].schema).toMatchObject({
      additionalProperties: false, required: ['role', 'companyId', 'taxId', 'reason', 'expectedVersion'],
      properties: { role: { enum: ['requester', 'endCustomer'] }, companyId: { format: 'uuid' } },
    });
    expect(read.responses[200].content['application/json'].schema.required).toEqual(expect.arrayContaining(['quotations', 'salesOrders', 'participantsVersion', 'portalRequesterEffect']));
    const schemas = components.schemas;
    for (const line of [schemas.RfqActionLineInput, schemas.PortalCreateRfqRequest.properties.lines.items, schemas.PublicCreateQuotationRequest.properties.lines.items]) {
      expect(line.properties.quantity.type).toEqual(['number', 'null']);
      expect(line.required).not.toContain('quantity');
    }
    expect(schemas.PublicCreateQuotationRequest.properties.lines.items.required).toContain('unitPrice');
  });
  it('publishes role/version/proof and stable-key requirements on the native contours', () => {
    const doc = new ApiContractController().getOpenApiDocument();
    const rfq = doc.paths['/api/v1/rfqs/{id}/participants'].patch;
    expect(rfq['x-required-permissions']).toEqual(['rfq.write', 'companies.read']);
    expect(rfq.parameters).toContainEqual(expect.objectContaining({ name: 'Idempotency-Key', required: true }));
    for (const action of ['accept', 'decline', 'discuss'] as const) {
      const operation = doc.paths[`/portal/api/v1/quotations/{id}/${action}`].post;
      expect(operation.requestBody.required).toBe(true);
      expect(operation.requestBody.content['application/json'].schema.required).toContain('revision');
    }
  });
});

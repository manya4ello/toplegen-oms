import { ApiContractController } from './api-contract.controller';
describe('FEAT-131 public participant contract', () => {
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

import { PublicInventoryActionsController } from './public-inventory-actions.controller';
import { ApiContractController } from '../auth/api-contract.controller';
import type { AuthUser } from '../auth/auth.types';

describe('BUG-238 public inventory contract', () => {
  const actor: AuthUser = { id: 'actor', tenantId: 'synthetic', login: 'synthetic', displayName: 'Synthetic', roles: [], permissions: ['inventory.read'] };
  const actions = { lookup: jest.fn(), prepare: jest.fn(), confirm: jest.fn() };
  const controller = new PublicInventoryActionsController(actions as never, {} as never, { getTenantId: () => actor.tenantId } as never);
  it('distinguishes installed capabilities from granted permission and unsupported mode', () => {
    const result = controller.capabilities(actor);
    expect(result.capabilities.find((item) => item.kind === 'inventory.read')).toMatchObject({ supported: true, permitted: true });
    expect(result.capabilities.find((item) => item.kind === 'inventory.current_balance')).toMatchObject({ supported: true, permitted: false, missingPermissions: ['products.read', 'inventory.write'] });
    expect(result.unsupported).toContain('historical_receipts_and_issues');
  });
  it('does not expose capabilities to portal or mismatched tenant principal', () => {
    expect(() => controller.capabilities({ ...actor, portalRole: 'customer' })).toThrow();
    expect(() => controller.capabilities({ ...actor, tenantId: 'other' })).toThrow();
  });
  it('rejects an unsupported lookup selector without silently performing another query', () => {
    expect(() => controller.lookup(actor, 'product.create', 'ignored', 'wrong')).toThrow();
    expect(actions.lookup).not.toHaveBeenCalled();
  });
  it('publishes additive OpenAPI routes, kinds, required body and conditional permissions', () => {
    const paths = new ApiContractController().getOpenApiDocument().paths;
    expect(paths['/api/v1/inventory/actions/prepare'].post.requestBody.content['application/json'].schema.oneOf).toHaveLength(2);
    expect(paths['/api/v1/inventory/actions/{actionId}/confirm'].post.requestBody.content['application/json'].schema.required).toContain('confirmed');
    expect(paths['/api/v1/inventory/actions/lookup'].get['x-conditional-permissions']).toEqual(['product.create: products.read', 'inventory.current_balance: inventory.read']);
    expect(paths['/api/v1/products'].get.operationId).toBe('listProducts');
  });
});

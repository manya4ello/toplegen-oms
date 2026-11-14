import { TenantContextService } from './tenant-context.service';

describe('TenantContextService', () => {
  it('uses the startup-resolved single-company tenant outside request context', () => {
    const service = new TenantContextService({
      selectedTenantId: '11111111-1111-4111-8111-111111111111',
    } as never);

    expect(service.getTenantId()).toBe(
      '11111111-1111-4111-8111-111111111111',
    );
    expect(service.getScopedTenantId()).toBeNull();
  });

  it('prefers an explicit request context over the deployment tenant', () => {
    const service = new TenantContextService({
      selectedTenantId: '11111111-1111-4111-8111-111111111111',
    } as never);

    expect(service.run('tenant-from-request', () => service.getTenantId())).toBe(
      'tenant-from-request',
    );
  });

  it('keeps the legacy default when no tenant has been resolved', () => {
    expect(new TenantContextService().getTenantId()).toBe('default');
  });
});

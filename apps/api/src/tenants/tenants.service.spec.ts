import { TenantsService } from './tenants.service';

describe('TenantsService in-memory fallback', () => {
  const previousPlaywright = process.env.PLAYWRIGHT_E2E;

  beforeAll(() => {
    process.env.PLAYWRIGHT_E2E = 'true';
  });

  afterAll(() => {
    if (previousPlaywright === undefined) delete process.env.PLAYWRIGHT_E2E;
    else process.env.PLAYWRIGHT_E2E = previousPlaywright;
  });

  it('keeps setup progress mutable while the browser harness runs without PostgreSQL', async () => {
    const prisma = { connectionEnabled: false };
    const service = new TenantsService(prisma as never);

    expect((await service.getTenant('default')).onboardingCompleted).toBe(true);

    await service.updateTenant('default', { onboardingCompleted: false });
    expect((await service.getTenant('default')).onboardingCompleted).toBe(false);

    await service.updateTenant('default', { onboardingCompleted: true });
    expect((await service.getTenant('default')).onboardingCompleted).toBe(true);
  });
});

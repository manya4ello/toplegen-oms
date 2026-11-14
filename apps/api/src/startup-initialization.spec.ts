import { listenAfterStartupInitialization } from './startup-initialization';

describe('listenAfterStartupInitialization', () => {
  it('connects Prisma and selects the tenant before listen triggers module hooks', async () => {
    const events: string[] = [];
    let tenantSelected = false;
    const prisma = {
      connectIfConfigured: jest.fn(async () => {
        events.push('connect');
        return true;
      }),
    };
    const singleCompanyBootstrap = {
      initializeTenant: jest.fn(async () => {
        events.push('initialize-tenant');
        tenantSelected = true;
        return 'tenant-1';
      }),
    };
    const featureHook = jest.fn(async () => {
      events.push('feature-hook');
      expect(tenantSelected).toBe(true);
    });
    const app = {
      listen: jest.fn(async () => {
        events.push('listen-enter');
        await featureHook();
        events.push('listen-ready');
      }),
    };

    await listenAfterStartupInitialization(
      app,
      prisma,
      singleCompanyBootstrap,
      4000,
    );

    expect(events).toEqual([
      'connect',
      'initialize-tenant',
      'listen-enter',
      'feature-hook',
      'listen-ready',
    ]);
  });

  it('does not listen when single-company initialization fails', async () => {
    const failure = new Error('requires an active database connection');
    const prisma = { connectIfConfigured: jest.fn().mockResolvedValue(false) };
    const singleCompanyBootstrap = {
      initializeTenant: jest.fn().mockRejectedValue(failure),
    };
    const app = { listen: jest.fn() };

    await expect(
      listenAfterStartupInitialization(
        app,
        prisma,
        singleCompanyBootstrap,
        4000,
      ),
    ).rejects.toBe(failure);
    expect(app.listen).not.toHaveBeenCalled();
  });
});

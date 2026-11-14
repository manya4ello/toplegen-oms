import { SeedIntegrityService } from './seed-integrity.service';

describe('SeedIntegrityService', () => {
  const previousBaselineSeed = process.env.DATABASE_BASELINE_SEED;

  afterAll(() => {
    if (previousBaselineSeed === undefined) {
      delete process.env.DATABASE_BASELINE_SEED;
    } else {
      process.env.DATABASE_BASELINE_SEED = previousBaselineSeed;
    }
  });

  it('waits for asynchronous balance link validation before completing boot', async () => {
    process.env.DATABASE_BASELINE_SEED = 'true';
    let release!: () => void;
    const balanceValidation = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = new SeedIntegrityService(
      { validateSeedLinks: jest.fn().mockResolvedValue(undefined) } as never,
      { validateSeedLinks: jest.fn() } as never,
      { validateSeedLinks: jest.fn(() => balanceValidation) } as never,
    );

    let settled = false;
    const boot = service.onModuleInit().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    release();
    await boot;
    expect(settled).toBe(true);
  });

  it('propagates balance validation errors through the boot promise', async () => {
    process.env.DATABASE_BASELINE_SEED = 'true';
    const error = new Error('company lookup failed');
    const service = new SeedIntegrityService(
      { validateSeedLinks: jest.fn().mockResolvedValue(undefined) } as never,
      { validateSeedLinks: jest.fn() } as never,
      { validateSeedLinks: jest.fn().mockRejectedValue(error) } as never,
    );

    await expect(service.onModuleInit()).rejects.toBe(error);
  });

  it('waits for inventory validation before starting balance validation', async () => {
    process.env.DATABASE_BASELINE_SEED = 'true';
    let release!: () => void;
    const inventoryValidation = new Promise<void>((resolve) => {
      release = resolve;
    });
    const balances = {
      validateSeedLinks: jest.fn().mockResolvedValue(undefined),
    };
    const service = new SeedIntegrityService(
      { validateSeedLinks: jest.fn().mockResolvedValue(undefined) } as never,
      { validateSeedLinks: jest.fn(() => inventoryValidation) } as never,
      balances as never,
    );

    const boot = service.onModuleInit();
    await Promise.resolve();
    expect(balances.validateSeedLinks).not.toHaveBeenCalled();

    release();
    await boot;
    expect(balances.validateSeedLinks).toHaveBeenCalledTimes(1);
  });

  it('propagates inventory errors and does not continue to balances', async () => {
    process.env.DATABASE_BASELINE_SEED = 'true';
    const error = new Error('inventory seed link missing');
    const balances = {
      validateSeedLinks: jest.fn().mockResolvedValue(undefined),
    };
    const service = new SeedIntegrityService(
      { validateSeedLinks: jest.fn().mockResolvedValue(undefined) } as never,
      { validateSeedLinks: jest.fn().mockRejectedValue(error) } as never,
      balances as never,
    );

    await expect(service.onModuleInit()).rejects.toBe(error);
    expect(balances.validateSeedLinks).not.toHaveBeenCalled();
  });
});

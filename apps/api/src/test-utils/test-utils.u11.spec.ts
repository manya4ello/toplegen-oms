import { ForbiddenException } from '@nestjs/common';
import { TestUtilsController } from './test-utils.controller';

describe('POST /test/u11-reference-portal/setup security', () => {
  const originalEnv = { ...process.env };
  const service = {
    setupU11ReferencePortal: jest
      .fn()
      .mockResolvedValue({ tenantId: 'tenant-u11' }),
  };
  const controller = new TestUtilsController(service as never);

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.TEST_CLEANUP_SECRET = 'u11-test-secret';
    process.env.NODE_ENV = 'test';
    process.env.PLAYWRIGHT_E2E = 'true';
    process.env.U11_DB_FIXTURES = 'true';
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it.each([
    ['wrong-secret', 'test', 'true', 'true'],
    ['u11-test-secret', 'production', 'true', 'true'],
    ['u11-test-secret', 'test', 'false', 'true'],
    ['u11-test-secret', 'test', 'true', 'false'],
  ])(
    'rejects outside the explicit fixture harness',
    async (secret, nodeEnv, playwright, fixtures) => {
      process.env.NODE_ENV = nodeEnv;
      process.env.PLAYWRIGHT_E2E = playwright;
      process.env.U11_DB_FIXTURES = fixtures;

      await expect(
        controller.setupU11ReferencePortal(secret),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(service.setupU11ReferencePortal).not.toHaveBeenCalled();
    },
  );

  it('delegates only when every fixture safety lock passes', async () => {
    await expect(
      controller.setupU11ReferencePortal('u11-test-secret'),
    ).resolves.toEqual({ tenantId: 'tenant-u11' });
    expect(service.setupU11ReferencePortal).toHaveBeenCalledTimes(1);
  });
});

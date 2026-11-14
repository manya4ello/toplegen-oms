import { ForbiddenException } from '@nestjs/common';
import { TestUtilsController } from './test-utils.controller';

describe('POST /test/u18-management-picture/setup security', () => {
  const originalEnv = { ...process.env };
  const service = {
    setupU18ManagementPicture: jest
      .fn()
      .mockResolvedValue({ tenantId: 'tenant-u18' }),
  };
  const controller = new TestUtilsController(service as never);

  afterEach(() => {
    process.env = { ...originalEnv };
    service.setupU18ManagementPicture.mockClear();
  });

  it.each([
    ['production', 'true', 'true', 'u18-test-secret'],
    ['test', 'false', 'true', 'u18-test-secret'],
    ['test', 'true', 'false', 'u18-test-secret'],
    ['test', 'true', 'true', 'wrong-secret'],
  ])(
    'rejects outside the explicit fixture harness (%s, %s, %s)',
    async (nodeEnv, playwright, fixtures, secret) => {
      process.env.TEST_CLEANUP_SECRET = 'u18-test-secret';
      process.env.NODE_ENV = nodeEnv;
      process.env.PLAYWRIGHT_E2E = playwright;
      process.env.U18_DB_FIXTURES = fixtures;

      await expect(
        controller.setupU18ManagementPicture(secret),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(service.setupU18ManagementPicture).not.toHaveBeenCalled();
    },
  );

  it('delegates only when every fixture safety lock passes', async () => {
    process.env.TEST_CLEANUP_SECRET = 'u18-test-secret';
    process.env.NODE_ENV = 'test';
    process.env.PLAYWRIGHT_E2E = 'true';
    process.env.U18_DB_FIXTURES = 'true';

    await expect(
      controller.setupU18ManagementPicture('u18-test-secret'),
    ).resolves.toEqual({ tenantId: 'tenant-u18' });
    expect(service.setupU18ManagementPicture).toHaveBeenCalledTimes(1);
  });
});

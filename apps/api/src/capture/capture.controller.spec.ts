import { BadRequestException } from '@nestjs/common';
import { CaptureController } from './capture.controller';

const actor = {
  id: 'user-1',
  tenantId: 'tenant-1',
  login: 'worker@example.com',
  displayName: 'Worker',
  roles: ['sales_manager'],
  permissions: ['inbox.read', 'inbox.write'],
} as never;

describe('CaptureController manual reservation boundary', () => {
  it('rejects provider-owned source types on the public reserve endpoint', async () => {
    const controller = new CaptureController({ receive: jest.fn() } as never);

    expect(() =>
      controller.reserve(
        {
          sourceType: 'email',
          deduplicationKey: 'message-1',
          requestFingerprint: 'body-1',
        },
        actor,
      ),
    ).toThrow(BadRequestException);
  });

  it('namespaces manual reservations to the authenticated principal', async () => {
    const receive = jest.fn().mockResolvedValue({ capture: { id: 'capture-1' } });
    const controller = new CaptureController({ receive } as never);

    await controller.reserve(
      {
        sourceType: 'offline',
        sourceChannel: 'spoofed',
        deduplicationKey: 'submission-1',
        requestFingerprint: 'body-1',
      },
      actor,
    );

    expect(receive).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: 'offline',
        sourceChannel: 'manual:user-1',
        dedupNamespace: 'manual:user-1',
      }),
      expect.objectContaining({ actorId: 'user-1' }),
    );
  });
});

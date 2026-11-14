import { BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { PortalIdempotencyService } from './portal-idempotency.service';

const baseContext = {
  tenantId: 'tenant-1',
  portalUserId: 'portal-user-1',
  key: 'idem-key-1',
  method: 'POST',
  path: '/portal/api/v1/rfqs',
  requestBody: {
    lines: [{ requestedText: 'DHP486', quantity: 2, uomCode: 'pcs' }],
  },
};

describe('PortalIdempotencyService', () => {
  let service: PortalIdempotencyService;

  beforeEach(() => {
    service = new PortalIdempotencyService({
      connectionEnabled: false,
    } as PrismaService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('replays the stored response for the same portal user, key, and request', async () => {
    const create = jest.fn(async () => ({ id: 'rfq-1', rfqNo: 'PRF-1' }));

    const first = await service.run(baseContext, create);
    const replay = await service.run(baseContext, async () => {
      throw new Error('should not run');
    });

    expect(first).toEqual({
      response: { id: 'rfq-1', rfqNo: 'PRF-1' },
      replayed: false,
    });
    expect(replay).toEqual({
      response: { id: 'rfq-1', rfqNo: 'PRF-1' },
      replayed: true,
    });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('conflicts when the same key is reused for a different body', async () => {
    await service.run(baseContext, async () => ({ id: 'rfq-1' }));

    await expect(
      service.run(
        {
          ...baseContext,
          requestBody: {
            lines: [
              { requestedText: 'Different item', quantity: 1, uomCode: 'pcs' },
            ],
          },
        },
        async () => ({ id: 'rfq-2' }),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('executes normally when no idempotency key is supplied', async () => {
    const create = jest.fn(async () => ({ ok: true }));

    await service.run({ ...baseContext, key: undefined }, create);
    await service.run({ ...baseContext, key: undefined }, create);

    expect(create).toHaveBeenCalledTimes(2);
  });

  it('rejects oversized idempotency keys', async () => {
    await expect(
      service.run({ ...baseContext, key: 'x'.repeat(161) }, async () => ({
        ok: true,
      })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('preserves the original mutation fence after lease expiry', async () => {
    jest.useFakeTimers({ now: new Date('2026-07-11T00:00:00.000Z') });
    let releaseOld!: (value: { id: string }) => void;
    const oldResult = service.run(
      baseContext,
      () =>
        new Promise<{ id: string }>((resolve) => {
          releaseOld = resolve;
        }),
    );
    await Promise.resolve();

    jest.clearAllTimers(); // simulate a crashed owner whose heartbeat stopped
    jest.advanceTimersByTime(61_000);
    await expect(service.run(baseContext, async () => ({ id: 'duplicate' }))).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_IN_PROGRESS' } });

    releaseOld({ id: 'rfq-old-owner' });
    await oldResult;
    await expect(
      service.run(baseContext, async () => ({ id: 'should-not-run' })),
    ).resolves.toEqual({
      response: { id: 'rfq-old-owner' },
      replayed: true,
    });
  });

  it('does not take over while a live owner keeps renewing its lease', async () => {
    jest.useFakeTimers({ now: new Date('2026-07-11T00:00:00.000Z') });
    let release!: (value: { id: string }) => void;
    const active = service.run(
      baseContext,
      () =>
        new Promise<{ id: string }>((resolve) => {
          release = resolve;
        }),
    );
    await Promise.resolve();

    jest.advanceTimersByTime(61_000);
    await expect(
      service.run(baseContext, async () => ({ id: 'duplicate' })),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_IN_PROGRESS' }),
    });
    release({ id: 'original' });
    await active;
  });
});

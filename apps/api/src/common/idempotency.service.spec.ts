import { noIdempotencyEffect } from './idempotency-retention';
import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { IdempotencyService } from './idempotency.service';

const context = {
  tenantId: 'tenant-1',
  userId: 'user-1',
  key: 'rfq-submission-1',
  method: 'POST',
  path: '/api/v1/rfqs',
  requestBody: { requesterCompanyId: 'company-1' },
};

describe('IdempotencyService lease recovery', () => {
  afterEach(() => jest.useRealTimers());

  it('never repeats an unknown mutation after its lease expires', async () => {
    jest.useFakeTimers({ now: new Date('2026-07-11T00:00:00.000Z') });
    const service = new IdempotencyService({
      connectionEnabled: false,
    } as PrismaService);
    let releaseOld!: (value: { id: string }) => void;
    const oldResult = service.run(
      context,
      () =>
        new Promise<{ id: string }>((resolve) => {
          releaseOld = resolve;
        }),
    );
    await Promise.resolve();

    jest.clearAllTimers(); // simulate a crashed owner whose heartbeat stopped
    jest.advanceTimersByTime(61_000);
    const duplicate = jest.fn(async () => ({ id: 'duplicate' }));
    await expect(service.run(context, duplicate)).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_IN_PROGRESS' } });
    expect(duplicate).not.toHaveBeenCalled();

    releaseOld({ id: 'rfq-old-owner' });
    await oldResult;
    await expect(
      service.run(context, async () => ({ id: 'should-not-run' })),
    ).resolves.toEqual({
      response: { id: 'rfq-old-owner' },
      replayed: true,
    });
  });

  it('does not take over while a live owner keeps renewing its lease', async () => {
    jest.useFakeTimers({ now: new Date('2026-07-11T00:00:00.000Z') });
    const service = new IdempotencyService({
      connectionEnabled: false,
    } as PrismaService);
    let release!: (value: { id: string }) => void;
    const active = service.run(
      context,
      () =>
        new Promise<{ id: string }>((resolve) => {
          release = resolve;
        }),
    );
    await Promise.resolve();

    jest.advanceTimersByTime(61_000);
    await expect(
      service.run(context, async () => ({ id: 'duplicate' })),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_IN_PROGRESS' }),
    });
    release({ id: 'original' });
    await active;
  });
});

describe('refusals tell the caller what to do next', () => {
  it('a key reused for a different request suggests a new key or the original request', async () => {
    const service = new IdempotencyService({ connectionEnabled: false } as PrismaService);
    await service.run(context, async () => ({ id: 'first' }));
    await expect(
      service.run({ ...context, requestBody: { requesterCompanyId: 'company-2' } }, async () => ({ id: 'second' })),
    ).rejects.toMatchObject({
      response: {
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: expect.stringContaining('different request'),
        suggestedActions: ['use_a_new_idempotency_key', 'retry_the_original_request'],
      },
    });
  });

  it.each([
    ['method', { method: 'PUT' }],
    ['path', { path: '/api/v1/quotations' }],
  ])('a key reused with a different %s is refused', async (_part, change) => {
    const service = new IdempotencyService({ connectionEnabled: false } as PrismaService);
    await service.run(context, async () => ({ id: 'first' }));
    await expect(service.run({ ...context, ...change }, async () => ({ id: 'second' }))).rejects.toMatchObject({
      response: { code: 'IDEMPOTENCY_KEY_REUSED' },
    });
  });

  it('an operation with an unknown outcome suggests retrying later with the same key', async () => {
    const service = new IdempotencyService({ connectionEnabled: false } as PrismaService);
    await expect(service.run(context, async () => { throw new BadRequestException('response lost'); })).rejects.toThrow('response lost');
    await expect(service.run(context, async () => ({}))).rejects.toMatchObject({
      response: { suggestedActions: ['retry_later_with_the_same_idempotency_key'] },
    });
  });
});

describe('private replay retention', () => {
  afterEach(() => jest.useRealTimers());
  it('preserves a business fence after TTL and permits known validation rejection retry', async () => {
    jest.useFakeTimers();
    const service = new IdempotencyService({ connectionEnabled: false } as PrismaService);
    await expect(service.run(context, async () => { throw noIdempotencyEffect(new BadRequestException('invalid')); })).rejects.toThrow('invalid');
    const effect = jest.fn(async () => ({ balanceId: 'once' }));
    await service.run(context, effect);
    jest.advanceTimersByTime(3 * 86400000);
    expect(await service.run(context, effect)).toEqual({ response: { balanceId: 'once' }, replayed: true });
    expect(effect).toHaveBeenCalledTimes(1);
  });
  it('does not repeat a mutation after transport failure', async () => {
    const service = new IdempotencyService({ connectionEnabled: false } as PrismaService);
    let mutations = 0;
    await expect(service.run(context, async () => { mutations++; throw new BadRequestException('response lost'); })).rejects.toThrow('response lost');
    await expect(service.run(context, async () => { mutations++; return {}; })).rejects.toThrow('outcome is unknown');
    expect(mutations).toBe(1);
  });
});

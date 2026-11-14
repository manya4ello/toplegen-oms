import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { LogisticsController } from './logistics.controller';

const actor: AuthUser = {
  id: '22222222-2222-4222-8222-222222222222',
  tenantId: '11111111-1111-4111-8111-111111111111',
  login: 'writer@example.test', displayName: 'Writer', roles: ['logistics_manager'],
  permissions: ['shipment.write'],
};

function harness() {
  const logistics = {
    notifyCustomer: jest.fn().mockResolvedValue({ sent: [] }),
    findCustomerNotificationOutcome: jest.fn().mockResolvedValue({ status: 'pending', sent: [] }),
  };
  const idempotency = { run: jest.fn(async (_input, work: () => Promise<unknown>) => ({ response: await work() })) };
  const controller = new LogisticsController(logistics as never, {} as never, idempotency as never);
  return { controller, logistics, idempotency };
}

describe('shipment notification expected-owner fence', () => {
  const shipmentId = '44444444-4444-4444-8444-444444444444';
  const body = { channelIds: ['channel-a'], message: 'Exact message' };

  it('rejects stale A headers under B before idempotency or provider work', () => {
    const { controller, logistics, idempotency } = harness();
    expect(() => controller.notifyCustomer(shipmentId, body, 'exact-key', actor.tenantId,
      '33333333-3333-4333-8333-333333333333', actor)).toThrow(ForbiddenException);
    expect(idempotency.run).not.toHaveBeenCalled();
    expect(logistics.notifyCustomer).not.toHaveBeenCalled();
  });

  it('requires the expected-owner pair but preserves a headerless caller', async () => {
    const { controller, logistics } = harness();
    expect(() => controller.notifyCustomer(shipmentId, body, 'exact-key', actor.tenantId,
      undefined, actor)).toThrow(BadRequestException);
    await controller.notifyCustomer(shipmentId, body, 'ordinary-key', undefined, undefined, actor);
    expect(logistics.notifyCustomer).toHaveBeenCalledWith(shipmentId, body, actor, 'ordinary-key', undefined);
  });

  it('fences a stale actor on read-only outcome lookup', () => {
    const { controller, logistics } = harness();
    expect(() => controller.findNotificationOutcome(shipmentId, body, 'exact-key', actor.tenantId,
      '33333333-3333-4333-8333-333333333333', actor)).toThrow(ForbiddenException);
    expect(logistics.findCustomerNotificationOutcome).not.toHaveBeenCalled();
  });
});

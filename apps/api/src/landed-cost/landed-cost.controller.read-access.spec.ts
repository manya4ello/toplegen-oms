/**
 * Landed-cost read access (risk П-15): delivery costs are readable only with
 * the right to the entity (shipment.read / purchase_order.read) AND the cost
 * right (pricing.cost.read). The controller is the guard, so it is exercised
 * directly with a mocked service; a denied call must never reach the service.
 */

import { ForbiddenException } from '@nestjs/common';
import { LandedCostController } from './landed-cost.controller';
import type { AuthUser } from '../auth/auth.types';

function actorWith(...permissions: string[]): AuthUser {
  return {
    id: 'u',
    tenantId: 'tenant-a',
    login: 'u',
    displayName: 'U',
    roles: [],
    permissions,
  } as unknown as AuthUser;
}

describe('LandedCostController.getLandedCostSummary access (П-15)', () => {
  const summary = { totalLandedCost: '100.00' };
  let service: { getLandedCostSummary: jest.Mock };
  let controller: LandedCostController;

  beforeEach(() => {
    service = { getLandedCostSummary: jest.fn().mockResolvedValue(summary) };
    controller = new LandedCostController(service as never);
  });

  it.each([
    ['shipment', 'shipment.read'],
    ['purchase_order', 'purchase_order.read'],
  ])(
    '%s: entity right + cost right reads the summary',
    async (entityType, entityRight) => {
      const result = await controller.getLandedCostSummary(
        entityType,
        'e-1',
        actorWith(entityRight, 'pricing.cost.read'),
      );
      expect(result).toBe(summary);
      expect(service.getLandedCostSummary).toHaveBeenCalledWith(
        entityType,
        'e-1',
      );
    },
  );

  it.each([
    ['shipment', 'shipment.read'],
    ['purchase_order', 'purchase_order.read'],
  ])(
    '%s: entity right without the cost right is forbidden',
    (entityType, entityRight) => {
      expect(() =>
        controller.getLandedCostSummary(
          entityType,
          'e-1',
          actorWith(entityRight),
        ),
      ).toThrow(ForbiddenException);
      expect(service.getLandedCostSummary).not.toHaveBeenCalled();
    },
  );

  it.each(['shipment', 'purchase_order'])(
    '%s: cost right without the entity right is forbidden',
    (entityType) => {
      expect(() =>
        controller.getLandedCostSummary(
          entityType,
          'e-1',
          actorWith('pricing.cost.read'),
        ),
      ).toThrow(ForbiddenException);
      expect(service.getLandedCostSummary).not.toHaveBeenCalled();
    },
  );

  it('the right to the other entity does not open this one', () => {
    expect(() =>
      controller.getLandedCostSummary(
        'shipment',
        'e-1',
        actorWith('purchase_order.read', 'pricing.cost.read'),
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      controller.getLandedCostSummary(
        'purchase_order',
        'e-1',
        actorWith('shipment.read', 'pricing.cost.read'),
      ),
    ).toThrow(ForbiddenException);
    expect(service.getLandedCostSummary).not.toHaveBeenCalled();
  });
});

import { BadRequestException } from '@nestjs/common';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import type { AuthUser } from '../auth/auth.types';
import { InventoryController } from '../inventory/inventory.controller';
import { LogisticsController } from './logistics.controller';

describe('normalized logistics controller contract', () => {
  const actor = {
    id: '11111111-1111-4111-8111-111111111111',
    tenantId: 'tenant-a',
    login: 'logistics@example.test',
    displayName: 'Logistics User',
    roles: ['logistician'],
    permissions: ['shipment.read', 'shipment.write', 'inventory.read', 'tasks.write'],
  } satisfies AuthUser;

  it('requires controlled-write permissions on source creation and discrepancies', () => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        LogisticsController.prototype.createInboundShipment,
      ),
    ).toEqual(['shipment.write', 'tasks.write']);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        LogisticsController.prototype.createOutboundShipment,
      ),
    ).toEqual(['shipment.write', 'tasks.write']);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        LogisticsController.prototype.reportDiscrepancy,
      ),
    ).toEqual(['shipment.write', 'tasks.write']);
    // Reserving stock is a warehouse write. It used to borrow shipment.write,
    // which stands in for one only while the two role sets coincide (BUG-211).
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        InventoryController.prototype.allocateInventory,
      ),
    ).toEqual(['inventory.read', 'inventory.write']);
  });

  it('rejects manual status mutation for normalized shipments', async () => {
    const movement = {
      isNormalizedShipment: jest.fn().mockResolvedValue(true),
      closeShipment: jest.fn(),
    };
    const legacy = { updateShipmentStatus: jest.fn() };
    const controller = new LogisticsController(
      legacy as never,
      movement as never,
      {} as never,
    );

    await expect(
      controller.updateShipmentStatus(
        '22222222-2222-4222-8222-222222222222',
        { status: 'in_transit' },
        'normalized-status-key',
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(legacy.updateShipmentStatus).not.toHaveBeenCalled();
  });

  it('delegates normalized closure with revision and idempotency key', async () => {
    const workspace = { shipment: { id: 'shipment-id', status: 'closed' } };
    const movement = {
      isNormalizedShipment: jest.fn().mockResolvedValue(true),
      closeShipment: jest.fn().mockResolvedValue(workspace),
    };
    const controller = new LogisticsController(
      {} as never,
      movement as never,
      {} as never,
    );

    await expect(
      controller.updateShipmentStatus(
        '22222222-2222-4222-8222-222222222222',
        { status: 'closed', expectedRevision: 7 },
        'normalized-close-key',
        actor,
      ),
    ).resolves.toBe(workspace);
    expect(movement.closeShipment).toHaveBeenCalledWith(
      '22222222-2222-4222-8222-222222222222',
      7,
      actor,
      'normalized-close-key',
    );
  });
});

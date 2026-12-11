import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { purchaseOrderInboundLockKey } from '../procurement/purchase-order-inbound-lock';
import { PurchaseOrderReceiptImportService } from '../procurement/purchase-order-receipt-import.service';
import { LogisticsMovementService } from './logistics-movement.service';

const tenantId = 'tenant-receipt-race';
const purchaseOrderId = '11111111-1111-4111-8111-111111111111';
const actor: AuthUser = {
  id: '33333333-3333-4333-8333-333333333333',
  tenantId,
  login: 'logistician',
  displayName: 'Logistician',
  roles: ['logistician'],
  permissions: ['shipment.read', 'shipment.write'],
};

describe('purchase-order inbound route serialization', () => {
  it('makes shipment creation lose deterministically after a direct receipt commits', async () => {
    const lockKeys: string[] = [];
    const tx = {
      $executeRaw: jest.fn(async (query: { values?: unknown[] }) => {
        const key = query.values?.find((value): value is string => typeof value === 'string');
        if (key) lockKeys.push(key);
      }),
      logShipmentOperation: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn(),
      },
      procPurchaseOrder: {
        findFirst: jest.fn().mockResolvedValue({
          id: purchaseOrderId,
          status: 'partially_received',
          lines: [],
          sourceDemandGroup: null,
        }),
      },
      procPurchaseOrderReceiptImport: {
        // This row is visible only after the canonical PO lock is acquired,
        // modelling the transaction that won the race and committed first.
        findFirst: jest.fn().mockResolvedValue({ id: 'applied-direct-receipt' }),
      },
    };
    const prisma = {
      connectionEnabled: true,
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx),
      ),
    };
    const service = new LogisticsMovementService(
      prisma as never,
      { getTenantId: () => tenantId } as never,
      { rememberEvent: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.createInboundShipment(
        purchaseOrderId,
        { lines: [] },
        actor,
        'shipment-race-key',
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(lockKeys).toContain(
      purchaseOrderInboundLockKey(tenantId, purchaseOrderId),
    );
    expect(
      tx.procPurchaseOrderReceiptImport.findFirst.mock.invocationCallOrder[0],
    ).toBeGreaterThan(tx.$executeRaw.mock.invocationCallOrder.at(-1) ?? 0);
    expect(tx.logShipmentOperation.update).not.toHaveBeenCalled();
  });

  it('allows only direct receipt to commit when shipment creation races behind the same PO lock', async () => {
    const importId = '22222222-2222-4222-8222-222222222222';
    const lineId = '55555555-5555-4555-8555-555555555555';
    const productId = '44444444-4444-4444-8444-444444444444';
    let directApplied = false;
    let releaseCanonicalAcquired!: () => void;
    const canonicalAcquired = new Promise<void>((resolve) => {
      releaseCanonicalAcquired = resolve;
    });
    const lockTails = new Map<string, Promise<void>>();
    const staged = {
      id: importId,
      purchaseOrderId,
      status: 'previewed',
      previewHash: 'preview-hash',
      contentHash: 'content-hash',
      rowsJson: [{
        rowNumber: 2,
        supplierCode: 'SUP-1',
        internalSku: '',
        quantity: '0.1',
        status: 'matched',
        purchaseOrderLineId: lineId,
        productId,
        productName: 'Fractional item',
        uom: 'kg',
        messages: [],
        deferredFields: [],
      }],
      fileName: 'receipt.xlsx',
      attachmentId: 'attachment-1',
      responseJson: null,
      applyRequestHash: null,
    };
    const po = {
      id: purchaseOrderId,
      poNo: 'PO-2026-0001',
      status: 'confirmed_by_supplier',
      supplierCompanyId: '66666666-6666-4666-8666-666666666666',
      timelineJson: [],
      sourceDemandGroup: null,
      lines: [{
        id: lineId,
        productId,
        description: 'Fractional item',
        quantity: new Prisma.Decimal(1),
        confirmedQty: new Prisma.Decimal(1),
        receivedQty: new Prisma.Decimal(0),
        supplierDispatchedQty: new Prisma.Decimal(0),
        uom: 'kg',
      }],
      shipments: [],
    };
    const models = {
      procPurchaseOrderReceiptImport: {
        findMany: jest.fn(async () => directApplied ? [staged] : []),
        findFirst: jest.fn(async (args: { where?: { id?: string; status?: string } }) => {
          if (args.where?.status === 'applied') {
            return directApplied ? { ...staged, status: 'applied' } : null;
          }
          return args.where?.id === importId ? staged : null;
        }),
        update: jest.fn(async (args: { data: { status?: string; responseJson?: unknown; applyRequestHash?: string } }) => {
          if (args.data.status === 'applied') {
            directApplied = true;
            Object.assign(staged, args.data);
          }
          return staged;
        }),
      },
      procPurchaseOrder: {
        findFirst: jest.fn().mockResolvedValue(po),
        update: jest.fn(),
      },
      procPurchaseOrderLine: {
        update: jest.fn(),
        findMany: jest.fn().mockResolvedValue([{
          quantity: new Prisma.Decimal(1),
          confirmedQty: new Prisma.Decimal(1),
          receivedQty: new Prisma.Decimal('0.1'),
        }]),
      },
      logInventoryMovement: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(),
      },
      logShipmentOperation: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
        update: jest.fn(),
      },
      logShipmentLine: { findMany: jest.fn().mockResolvedValue([]) },
      logShipment: { create: jest.fn() },
      authAuditEvent: { upsert: jest.fn() },
    };
    const prisma = {
      connectionEnabled: true,
      $transaction: jest.fn(async (callback: (tx: unknown) => unknown) => {
        const releases: Array<() => void> = [];
        const tx = {
          ...models,
          $executeRaw: jest.fn(async (query: { values?: unknown[] }) => {
            const key = query.values?.find(
              (value): value is string => typeof value === 'string',
            );
            if (!key) return;
            const previous = lockTails.get(key) ?? Promise.resolve();
            let release!: () => void;
            const mine = new Promise<void>((resolve) => {
              release = resolve;
            });
            lockTails.set(key, previous.then(() => mine));
            await previous;
            releases.push(release);
            if (key === purchaseOrderInboundLockKey(tenantId, purchaseOrderId)) {
              releaseCanonicalAcquired();
            }
          }),
        };
        try {
          return await callback(tx);
        } finally {
          for (const release of releases.reverse()) release();
        }
      }),
    };
    const tenantContext = { getTenantId: () => tenantId };
    const audit = {
      recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit-1' }),
      rememberEvent: jest.fn(),
    };
    const inventory = { invalidateCache: jest.fn() };
    const receipt = new PurchaseOrderReceiptImportService(
      prisma as never,
      tenantContext as never,
      {} as never,
      audit as never,
      inventory as never,
    );
    const shipment = new LogisticsMovementService(
      prisma as never,
      tenantContext as never,
      audit as never,
      {} as never,
      {} as never,
      inventory as never,
    );

    const directPromise = receipt.confirm(
      purchaseOrderId,
      importId,
      {
        previewHash: 'preview-hash',
        acknowledgeExcludedRows: false,
        location: 'Main warehouse',
      },
      actor,
      'direct-race-key',
    );
    await canonicalAcquired;
    const shipmentPromise = shipment.createInboundShipment(
      purchaseOrderId,
      { lines: [{ sourceLineId: lineId, quantity: 1 }] },
      actor,
      'shipment-race-key-2',
    );

    await Promise.all([
      expect(directPromise).resolves.toMatchObject({ status: 'applied' }),
      expect(shipmentPromise).rejects.toBeInstanceOf(ConflictException),
    ]);
    expect(models.logInventoryMovement.create).toHaveBeenCalledTimes(1);
    expect(models.logShipment.create).not.toHaveBeenCalled();
    expect(directApplied).toBe(true);
  });
});

import { Prisma } from '@prisma/client';
import {
  assertSerialNotAlreadyHeld,
  identityLabel,
  requireTrackedIdentity,
} from './tracked-identity';

function fakeTx(options: {
  product?: { tracksSerial?: boolean; tracksBatch?: boolean } | null;
  movements?: Array<{ movementType: string; quantity: number }>;
}) {
  const movements = options.movements ?? [];
  const product =
    options.product === null
      ? null
      : { tracksSerial: false, tracksBatch: false, ...(options.product ?? {}) };
  return {
    catalogProduct: {
      findFirst: jest.fn().mockResolvedValue(product),
    },
    logInventoryMovement: {
      findMany: jest.fn().mockResolvedValue(
        movements.map((m) => ({
          movementType: m.movementType,
          quantity: new Prisma.Decimal(m.quantity),
          fromBucket: null,
          toBucket: null,
        })),
      ),
    },
    $executeRaw: jest.fn().mockResolvedValue(0),
  };
}

describe('requireTrackedIdentity', () => {
  it('asks nothing of a product that is not tracked, and drops any stray identity', async () => {
    const tx = fakeTx({ product: { tracksSerial: false, tracksBatch: false } });

    const identity = await requireTrackedIdentity(
      tx as never,
      'tenant-A',
      'product-1',
      { batchNumber: 'stray' },
    );

    expect(identity).toEqual({});
  });

  it('asks nothing when the product cannot be found', async () => {
    const tx = fakeTx({ product: null });

    expect(
      await requireTrackedIdentity(tx as never, 'tenant-A', 'missing', {}),
    ).toEqual({});
  });

  it('is a no-op with no productId, never touching the database', async () => {
    const tx = fakeTx({});

    expect(await requireTrackedIdentity(tx as never, 'tenant-A', null, {})).toEqual({});
    expect(tx.catalogProduct.findFirst).not.toHaveBeenCalled();
  });

  it('refuses a tracked-batch product with no batch named', async () => {
    const tx = fakeTx({ product: { tracksBatch: true } });

    await expect(
      requireTrackedIdentity(tx as never, 'tenant-A', 'product-1', {}),
    ).rejects.toMatchObject({
      response: {
        code: 'INVENTORY_IDENTITY_REQUIRED',
        message: 'This product is tracked, so the batch must be named',
        missing: ['batchNumber'],
      },
    });
  });

  it('names both fields when a serial- and batch-tracked product gets neither', async () => {
    const tx = fakeTx({ product: { tracksSerial: true, tracksBatch: true } });

    await expect(
      requireTrackedIdentity(tx as never, 'tenant-A', 'product-1', {}),
    ).rejects.toMatchObject({
      response: {
        code: 'INVENTORY_IDENTITY_REQUIRED',
        message:
          'This product is tracked, so the serial number and batch must be named',
        missing: ['serialNumber', 'batchNumber'],
      },
    });
  });

  it('takes a caller-supplied message for the same missing-identity code', async () => {
    const tx = fakeTx({ product: { tracksBatch: true } });

    await expect(
      requireTrackedIdentity(tx as never, 'tenant-A', 'product-1', {}, {
        unnamedMessage: 'custom refusal for this call site',
      }),
    ).rejects.toMatchObject({
      response: {
        code: 'INVENTORY_IDENTITY_REQUIRED',
        message: 'custom refusal for this call site',
      },
    });
  });

  it('drops a batch given to a product that only tracks serial', async () => {
    const tx = fakeTx({ product: { tracksSerial: true, tracksBatch: false } });

    const identity = await requireTrackedIdentity(
      tx as never,
      'tenant-A',
      'product-1',
      { serialNumber: 'SER-1', batchNumber: 'stray' },
    );

    expect(identity).toEqual({ serialNumber: 'SER-1' });
  });

  it('refuses a serial movement of more than one unit', async () => {
    const tx = fakeTx({ product: { tracksSerial: true } });

    await expect(
      requireTrackedIdentity(
        tx as never,
        'tenant-A',
        'product-1',
        { serialNumber: 'SER-1' },
        { quantity: new Prisma.Decimal(2) },
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'INVENTORY_SERIAL_SINGLE_UNIT',
        message:
          'A serial number identifies one unit, so this movement must be of exactly one',
      },
    });
  });

  it('accepts exactly one unit of a serial movement', async () => {
    const tx = fakeTx({ product: { tracksSerial: true } });

    const identity = await requireTrackedIdentity(
      tx as never,
      'tenant-A',
      'product-1',
      { serialNumber: 'SER-1' },
      { quantity: new Prisma.Decimal(1) },
    );

    expect(identity).toEqual({ serialNumber: 'SER-1' });
  });

  it('refuses a counted quantity other than 0 or 1 for a serial stock count', async () => {
    const tx = fakeTx({ product: { tracksSerial: true } });

    await expect(
      requireTrackedIdentity(
        tx as never,
        'tenant-A',
        'product-1',
        { serialNumber: 'SER-1' },
        { serialCountedQuantity: new Prisma.Decimal(2) },
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'INVENTORY_SERIAL_SINGLE_UNIT',
        message:
          'A serial number identifies one unit, so the counted quantity must be 0 or 1',
      },
    });
  });

  it.each([0, 1])(
    'accepts a counted quantity of %d for a serial stock count',
    async (value) => {
      const tx = fakeTx({ product: { tracksSerial: true } });

      const identity = await requireTrackedIdentity(
        tx as never,
        'tenant-A',
        'product-1',
        { serialNumber: 'SER-1' },
        { serialCountedQuantity: new Prisma.Decimal(value) },
      );

      expect(identity).toEqual({ serialNumber: 'SER-1' });
    },
  );

  it('leaves a batch-only product alone under the serial quantity rule', async () => {
    const tx = fakeTx({ product: { tracksBatch: true } });

    const identity = await requireTrackedIdentity(
      tx as never,
      'tenant-A',
      'product-1',
      { batchNumber: 'LOT-1' },
      { quantity: new Prisma.Decimal(5) },
    );

    expect(identity).toEqual({ batchNumber: 'LOT-1' });
  });
});

describe('assertSerialNotAlreadyHeld', () => {
  it('does nothing when no serial is named', async () => {
    const tx = fakeTx({});

    await expect(
      assertSerialNotAlreadyHeld(tx as never, 'tenant-A', 'product-1', {}),
    ).resolves.toBeUndefined();
    expect(tx.logInventoryMovement.findMany).not.toHaveBeenCalled();
  });

  it('does nothing without a product to scope the check to', async () => {
    const tx = fakeTx({});

    await expect(
      assertSerialNotAlreadyHeld(tx as never, 'tenant-A', null, {
        serialNumber: 'SER-1',
      }),
    ).resolves.toBeUndefined();
  });

  it('refuses a serial that is already on hand', async () => {
    const tx = fakeTx({
      movements: [{ movementType: 'warehouse_receipt', quantity: 1 }],
    });

    await expect(
      assertSerialNotAlreadyHeld(tx as never, 'tenant-A', 'product-1', {
        serialNumber: 'SER-1',
      }),
    ).rejects.toMatchObject({
      response: {
        code: 'INVENTORY_SERIAL_ALREADY_HELD',
        message:
          'Serial SER-1 is already on hand; a serial number identifies one unit and cannot be received twice',
        serialNumber: 'SER-1',
      },
    });
    expect(tx.$executeRaw).toHaveBeenCalled();
  });

  it('allows a serial that is not currently on hand', async () => {
    const tx = fakeTx({ movements: [] });

    await expect(
      assertSerialNotAlreadyHeld(tx as never, 'tenant-A', 'product-1', {
        serialNumber: 'SER-1',
      }),
    ).resolves.toBeUndefined();
  });
});

describe('identityLabel', () => {
  it('is empty for an untracked identity', () => {
    expect(identityLabel({})).toBe('');
  });

  it('names a batch', () => {
    expect(identityLabel({ batchNumber: 'LOT-7' })).toBe(' in batch LOT-7');
  });

  it('names a serial and a batch together', () => {
    expect(
      identityLabel({ serialNumber: 'SER-1', batchNumber: 'LOT-7' }),
    ).toBe(' in serial SER-1 / batch LOT-7');
  });
});

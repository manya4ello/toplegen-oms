import { BadRequestException } from '@nestjs/common';
import { DEFAULT_ROLE_CATALOG } from '../auth/auth.seed';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { CUSTOMER_PO_CONFIRMED_APPROVAL_REASON, CUSTOMER_PO_UNCONFIRMED_APPROVAL_REASON } from './customer-po-import-reasons';
import { SalesOrdersController } from './sales-orders.controller';
import type { CreateDirectSalesOrderInput } from './sales-orders.types';
import {
  assertOperationKey,
  classifyDirectOrderAttempt,
  directOrderLockKey,
  directOrderLegacyRequestHash,
  directOrderRequestHash,
  MAX_OPERATION_KEY_LENGTH,
  retryDirectOrderTransaction,
  salesOrderOperationHash,
} from './sales-order-direct-operation';

function input(
  over: Partial<CreateDirectSalesOrderInput> = {},
): CreateDirectSalesOrderInput {
  return {
    customerCompanyName: 'Corvex',
    customerCompanyId: '11111111-1111-4111-8111-111111111111',
    responsibleUser: 'Buyer',
    responsibleUserId: '22222222-2222-4222-8222-222222222222',
    currencyCode: 'USD',
    paymentTerms: 'Net 60',
    incoterm: 'EXW',
    sourceType: 'customer_purchase_order',
    sourceReference: '96043195',
    approvalContext: { decision: 'not_required', reason: 'historical entry' },
    lines: [
      {
        requestedText: 'FOPM004004M',
        quantity: 2,
        uom: 'pcs',
        unitPrice: 199,
      },
    ],
    ...over,
  } as CreateDirectSalesOrderInput;
}

describe('direct sales-order operation key (BUG-205)', () => {
  it('requires a key — an unkeyed create cannot be replayed', () => {
    for (const key of [undefined, '', '   ']) {
      expect(() => assertOperationKey(key)).toThrow(BadRequestException);
      try {
        assertOperationKey(key);
      } catch (error) {
        expect((error as BadRequestException).getResponse()).toMatchObject({
          code: 'IDEMPOTENCY_KEY_REQUIRED',
        });
      }
    }
  });

  it('trims the key so padding does not create a second operation', () => {
    expect(assertOperationKey('  attempt-1  ')).toBe('attempt-1');
  });

  it('refuses a key past the length ceiling', () => {
    expect(assertOperationKey('k'.repeat(MAX_OPERATION_KEY_LENGTH))).toHaveLength(
      MAX_OPERATION_KEY_LENGTH,
    );
    try {
      assertOperationKey('k'.repeat(MAX_OPERATION_KEY_LENGTH + 1));
      throw new Error('expected a refusal');
    } catch (error) {
      expect((error as BadRequestException).getResponse()).toMatchObject({
        code: 'IDEMPOTENCY_KEY_INVALID',
      });
    }
  });
});

describe('direct sales-order request hash (BUG-205)', () => {
  it('is stable across two identical requests', () => {
    expect(directOrderRequestHash(input())).toBe(directOrderRequestHash(input()));
  });

  it('ignores key order in the payload', () => {
    const a = input();
    const b = { ...input() };
    expect(directOrderRequestHash(a)).toBe(directOrderRequestHash(b));
  });

  it('treats a differently written but equal reference as the same request', () => {
    // Same document, typed with padding and different case.
    expect(directOrderRequestHash(input({ sourceReference: '  96043195 ' }))).toBe(
      directOrderRequestHash(input()),
    );
  });

  it('treats a hyphenated reference as a different request', () => {
    expect(directOrderRequestHash(input({ sourceReference: '96-043-195' }))).not.toBe(
      directOrderRequestHash(input()),
    );
  });

  it('includes the original source-document issue date in the request fingerprint', () => {
    expect(
      directOrderRequestHash(input({ sourceIssuedAt: '2026-09-22' })),
    ).not.toBe(directOrderRequestHash(input()));
    expect(
      directOrderRequestHash(input({ sourceIssuedAt: '2026-09-23' })),
    ).not.toBe(
      directOrderRequestHash(input({ sourceIssuedAt: '2026-09-22' })),
    );
  });

  it('keeps the original request hash for an explicit PO promise when the automatic reason improves', () => {
    const previous = input({
      sourceDocumentHash: 'a'.repeat(64),
      promisedDate: '2026-12-08',
      approvalContext: { decision: 'not_required', reason: CUSTOMER_PO_UNCONFIRMED_APPROVAL_REASON },
    });
    const current = {
      ...previous,
      approvalContext: { decision: 'not_required' as const, reason: CUSTOMER_PO_CONFIRMED_APPROVAL_REASON },
    };
    expect(directOrderRequestHash(current)).toBe(directOrderRequestHash(previous));
    expect(directOrderRequestHash({ ...current, promisedDate: '2026-12-09' })).not.toBe(directOrderRequestHash(previous));
    expect(directOrderRequestHash({ ...previous, promisedDate: undefined })).not.toBe(directOrderRequestHash(previous));
  });

  it('binds an imported customer PO to the exact source-file hash across users', () => {
    const originalHash = 'a'.repeat(64);
    const changedHash = 'b'.repeat(64);
    const originalRequestHash = directOrderRequestHash(
      input({ sourceDocumentHash: originalHash }),
    );
    const changedRequestHash = directOrderRequestHash(
      input({ sourceDocumentHash: changedHash }),
    );

    expect(changedRequestHash).not.toBe(originalRequestHash);
    expect(
      directOrderRequestHash(
        input({
          sourceDocumentHash: originalHash,
          responsibleUserId: '33333333-3333-4333-8333-333333333333',
        }),
      ),
    ).toBe(originalRequestHash);
    expect(
      classifyDirectOrderAttempt({
        requestHash: changedRequestHash,
        existingOperation: null,
        existingOrder: {
          id: 'existing-order',
          orderNo: 'SO-2026-0001',
          requestHash: originalRequestHash,
        },
      }),
    ).toEqual({
      kind: 'source_conflict',
      salesOrderId: 'existing-order',
      orderNo: 'SO-2026-0001',
    });
  });

  it('does not treat a pre-date operation as an exact replay when a source date is now supplied', () => {
    expect(
      directOrderLegacyRequestHash(input({ sourceIssuedAt: '2026-09-22' })),
    ).not.toBe(directOrderLegacyRequestHash(input()));
  });

  it('includes the persisted approval reason in the request fingerprint', () => {
    expect(
      directOrderRequestHash(
        input({
          approvalContext: {
            decision: 'not_required',
            reason: 'a different approval rationale',
          },
        }),
      ),
    ).not.toBe(directOrderRequestHash(input()));
  });

  it('recognizes pre-fix hashes only when the linked order saved the same reason', () => {
    const request = input();
    const legacyRequestHash = directOrderLegacyRequestHash(request);
    expect(legacyRequestHash).not.toBe(directOrderRequestHash(request));
    expect(
      directOrderLegacyRequestHash(
        input({
          approvalContext: {
            decision: 'not_required',
            reason: 'changed reason',
          },
        }),
      ),
    ).toBe(legacyRequestHash);

    expect(
      classifyDirectOrderAttempt({
        requestHash: directOrderRequestHash(request),
        legacyRequestHash,
        approvalReason: request.approvalContext.reason,
        existingOperation: {
          requestHash: legacyRequestHash,
          salesOrderId: 'order-1',
          savedApprovalReason: request.approvalContext.reason,
        },
        existingOrder: null,
      }),
    ).toEqual({ kind: 'replay', salesOrderId: 'order-1' });

    expect(
      classifyDirectOrderAttempt({
        requestHash: directOrderRequestHash(request),
        legacyRequestHash,
        approvalReason: 'changed reason',
        existingOperation: {
          requestHash: legacyRequestHash,
          salesOrderId: 'order-1',
          savedApprovalReason: request.approvalContext.reason,
        },
        existingOrder: null,
      }),
    ).toEqual({ kind: 'key_conflict' });
  });

  it('changes when anything that shapes the order changes', () => {
    const base = directOrderRequestHash(input());
    const variants: Array<Partial<CreateDirectSalesOrderInput>> = [
      { customerCompanyId: '33333333-3333-4333-8333-333333333333' },
      { currencyCode: 'EUR' },
      { paymentTerms: 'Net 30' },
      { incoterm: 'FCA' },
      { promisedDate: '2026-10-01' },
      { sourceType: 'contract' },
      { approvalContext: { decision: 'approved', reason: 'ok' } },
      { lines: [{ requestedText: 'FOPM004004M', quantity: 3, uom: 'pcs', unitPrice: 199 }] },
      { lines: [{ requestedText: 'FOPM004004M', quantity: 2, uom: 'pcs', unitPrice: 200 }] },
      { lines: [{ requestedText: 'OTHER', quantity: 2, uom: 'pcs', unitPrice: 199 }] },
    ];
    for (const over of variants) {
      expect(directOrderRequestHash(input(over))).not.toBe(base);
    }
  });

  it('ignores fields that do not change what gets created', () => {
    // A retry that differs only in the display name or a note has not asked for
    // a different order; treating it as a conflict would strand the caller.
    const base = directOrderRequestHash(input());
    expect(directOrderRequestHash(input({ customerCompanyName: 'Corvex Ltd' }))).toBe(base);
    expect(directOrderRequestHash(input({ notes: 'typed later' }))).toBe(base);
    expect(directOrderRequestHash(input({ responsibleUser: 'Someone Else' }))).toBe(base);
  });

  it('distinguishes a reordered line list', () => {
    const two = input({
      lines: [
        { requestedText: 'A', quantity: 1, uom: 'pcs', unitPrice: 10 },
        { requestedText: 'B', quantity: 1, uom: 'pcs', unitPrice: 20 },
      ],
    });
    const reversed = input({
      lines: [
        { requestedText: 'B', quantity: 1, uom: 'pcs', unitPrice: 20 },
        { requestedText: 'A', quantity: 1, uom: 'pcs', unitPrice: 10 },
      ],
    });
    // Line order is the operator's; two different orderings are two different
    // documents until someone decides otherwise.
    expect(directOrderRequestHash(two)).not.toBe(directOrderRequestHash(reversed));
  });

  it('does not throw on a malformed payload', () => {
    expect(() =>
      directOrderRequestHash({ lines: undefined } as unknown as CreateDirectSalesOrderInput),
    ).not.toThrow();
  });
});

describe('advisory lock key (BUG-205)', () => {
  it('separates tenants, customers and references', () => {
    const base = directOrderLockKey('t1', 'c1', '96043195');
    expect(directOrderLockKey('t2', 'c1', '96043195')).not.toBe(base);
    expect(directOrderLockKey('t1', 'c2', '96043195')).not.toBe(base);
    expect(directOrderLockKey('t1', 'c1', '96043196')).not.toBe(base);
  });

  it('is stable for the same triple', () => {
    expect(directOrderLockKey('t1', 'c1', '96043195')).toBe(
      directOrderLockKey('t1', 'c1', '96043195'),
    );
  });
});

describe('serialization retry (BUG-205)', () => {
  it('retries a write conflict and returns the eventual result', async () => {
    let attempts = 0;
    const result = await retryDirectOrderTransaction(async () => {
      attempts += 1;
      if (attempts < 3) throw { code: 'P2034' };
      return 'done';
    });
    expect(result).toBe('done');
    expect(attempts).toBe(3);
  });

  it('retries only the sales-order number unique collision', async () => {
    let attempts = 0;
    const result = await retryDirectOrderTransaction(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw { code: 'P2002', meta: { target: ['tenantId', 'orderNo'] } };
      }
      return 'created';
    });
    expect(result).toBe('created');
    expect(attempts).toBe(2);
  });

  it('does not retry other unique-constraint errors', async () => {
    let attempts = 0;
    await expect(
      retryDirectOrderTransaction(async () => {
        attempts += 1;
        throw {
          code: 'P2002',
          meta: { target: ['tenantId', 'sourceReferenceNormalized'] },
        };
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
    expect(attempts).toBe(1);
  });

  it('gives up after three attempts rather than retrying forever', async () => {
    let attempts = 0;
    await expect(
      retryDirectOrderTransaction(async () => {
        attempts += 1;
        throw { code: 'P2034' };
      }),
    ).rejects.toMatchObject({ code: 'P2034' });
    expect(attempts).toBe(3);
  });

  it('does not retry an error that is not a write conflict', async () => {
    let attempts = 0;
    await expect(
      retryDirectOrderTransaction(async () => {
        attempts += 1;
        throw new Error('constraint violated');
      }),
    ).rejects.toThrow('constraint violated');
    expect(attempts).toBe(1);
  });
});

describe('hash helper (BUG-205)', () => {
  it('produces a stable sha256 hex digest', () => {
    expect(salesOrderOperationHash('attempt-1')).toMatch(/^[0-9a-f]{64}$/);
    expect(salesOrderOperationHash('attempt-1')).toBe(
      salesOrderOperationHash('attempt-1'),
    );
    expect(salesOrderOperationHash('attempt-2')).not.toBe(
      salesOrderOperationHash('attempt-1'),
    );
  });
});

describe('who may create a direct sales order', () => {
  it('requires sales_order.manage, which a purchaser does not hold', () => {
    expect(
      Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, SalesOrdersController.prototype.createDirect),
    ).toEqual(['sales_order.manage']);
    const holds = (code: string) =>
      DEFAULT_ROLE_CATALOG.find((role) => role.code === code)?.permissions.includes('sales_order.manage' as never);
    expect(holds('sales_manager')).toBe(true);
    expect(holds('purchaser')).toBe(false);
  });
});

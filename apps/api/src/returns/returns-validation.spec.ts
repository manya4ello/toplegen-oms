/**
 * Return validation against the linked sales order (BUG-156).
 *
 * createReturn accepted a return for 10000 units against 5 delivered (or a
 * non-existent order), producing a credit note for an arbitrary amount. It now
 * resolves the order, caps quantity at delivered − already-returned, and takes
 * the unit price from the order line.
 */

import { BadRequestException } from '@nestjs/common';
import { ReturnsService } from './returns.service';
import type { AuthUser } from '../auth/auth.types';
import type { CreateReturnRequest } from './returns.types';

let currentTenantId = 'tenant-a';
const mockTenantContext = { getTenantId: () => currentTenantId };
const mockPrisma = { connectionEnabled: false, connectIfConfigured: jest.fn().mockResolvedValue(false) };
const mockAudit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
const mockAlerts = { createAlert: jest.fn().mockResolvedValue(undefined) };

const actor = { id: 'u', login: 'a', displayName: 'A', tenantId: 'tenant-a' } as unknown as AuthUser;

function orderWorkspace(deliveredQty: number) {
  return {
    order: { orderNo: 'SO-2026-0001', currencyCode: 'USD' },
    lines: [
      {
        productName: 'Drill X200',
        requestedText: 'Drill X200',
        deliveredQty,
        unitPrice: 'USD 10.00',
        quantity: deliveredQty,
      },
    ],
  };
}

function makeService(getSalesOrderWorkspace: jest.Mock) {
  return new ReturnsService(
    mockPrisma as any,
    mockAudit as any,
    mockAlerts as any,
    mockTenantContext as any,
    { getSalesOrderWorkspace } as any,
  );
}

function input(quantity: number, overrides: Partial<CreateReturnRequest> = {}): CreateReturnRequest {
  return {
    linkedOrderId: 'order-1',
    linkedOrderNo: 'SO-2026-0001',
    customerCompanyName: 'Acme',
    responsibleUser: 'a',
    lines: [{ productName: 'Drill X200', quantity, uom: 'pcs', reason: 'defect' }],
    ...overrides,
  };
}

describe('Return validation vs sales order (BUG-156)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    currentTenantId = 'tenant-a';
  });

  it('rejects a return against a non-existent order', async () => {
    const service = makeService(jest.fn().mockRejectedValue(new Error('not found')));
    await expect(service.createReturn(input(1), actor)).rejects.toThrow(BadRequestException);
  });

  it('rejects a quantity above what was delivered', async () => {
    const service = makeService(jest.fn().mockResolvedValue(orderWorkspace(5)));
    await expect(service.createReturn(input(10000), actor)).rejects.toThrow(BadRequestException);
  });

  it('rejects a product that was not delivered on the order', async () => {
    const service = makeService(jest.fn().mockResolvedValue(orderWorkspace(0)));
    await expect(service.createReturn(input(1), actor)).rejects.toThrow(BadRequestException);
  });

  it('accepts a valid return and takes the unit price from the order line', async () => {
    const service = makeService(jest.fn().mockResolvedValue(orderWorkspace(10)));
    const ws = await service.createReturn(
      input(3, { lines: [{ productName: 'Drill X200', quantity: 3, uom: 'pcs', unitPrice: 'USD 999.99', reason: 'defect' }] }),
      actor,
    );
    expect(ws.lines[0]!.unitPrice).toBe('USD 10.00'); // order price, not client's 999.99
    expect(ws.returnRequest.totalAmount).toBe('USD 30.00'); // 3 × 10.00
  });

  it('counts already-returned quantity so cumulative returns cannot exceed delivered', async () => {
    const service = makeService(jest.fn().mockResolvedValue(orderWorkspace(10)));
    await service.createReturn(input(8), actor); // 8 of 10
    // a second return of 5 would total 13 > 10 → rejected
    await expect(service.createReturn(input(5), actor)).rejects.toThrow(BadRequestException);
    // but 2 more is fine (8 + 2 = 10)
    const ok = await service.createReturn(input(2), actor);
    expect(ok.returnRequest.id).toBeTruthy();
  });
});

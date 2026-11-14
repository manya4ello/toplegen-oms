/**
 * Help/AI RBAC gating (BUG-143) regression gate.
 *
 * fetchEntityById / fetchBusinessContextFromRefs surfaced entity data
 * (customer, amount, responsible) with no module-permission check, so a user
 * without sales_order.read could ask the assistant "status of SO-2026-0001" and
 * read it. The lookups now default-deny by the actor's permissions.
 */

import { HelpService } from './help.service';
import { PrismaService } from '../database/prisma.service';

const SO_ROW = {
  id: 'so-1',
  orderNo: 'SO-2026-0001',
  status: 'confirmed',
  customerCompanyName: 'Acme Corp',
  totalAmount: '1000.00',
  currencyCode: 'USD',
  promisedDate: '2026-07-01',
  responsibleUserName: 'Alice',
  nextAction: 'ship it',
};

function makeService() {
  const prisma = {
    connectionEnabled: true,
    salesOrder: {
      findFirst: jest.fn().mockResolvedValue(SO_ROW),
      findMany: jest.fn().mockResolvedValue([SO_ROW]),
    },
    crmCompany: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const service = new HelpService(null, prisma as unknown as PrismaService, null);
  return { service, prisma };
}

const ctx = { entityType: 'salesOrder' as const, entityId: 'so-1' };

describe('Help/AI entity RBAC gating (BUG-143)', () => {
  it('fetchEntityById returns null and does not query when the actor lacks the permission', async () => {
    const { service, prisma } = makeService();
    const result = await (service as any).fetchEntityById(ctx, 'tenant-1', []);
    expect(result).toBeNull();
    expect(prisma.salesOrder.findFirst).not.toHaveBeenCalled();
  });

  it('fetchEntityById returns the entity when the actor has the permission', async () => {
    const { service, prisma } = makeService();
    const result = await (service as any).fetchEntityById(ctx, 'tenant-1', [
      'sales_order.read',
    ]);
    expect(result).toContain('SO-2026-0001');
    expect(result).toContain('Acme Corp');
    expect(prisma.salesOrder.findFirst).toHaveBeenCalledTimes(1);
  });

  it('fetchEntityById allows a trusted internal caller (permissions undefined)', async () => {
    const { service } = makeService();
    const result = await (service as any).fetchEntityById(ctx, 'tenant-1', undefined);
    expect(result).toContain('SO-2026-0001');
  });

  it('fetchBusinessContextFromRefs ignores an SO ref when the actor lacks sales_order.read', async () => {
    const { service, prisma } = makeService();
    const result = await (service as any).fetchBusinessContextFromRefs(
      'what is the status of SO-2026-0001',
      'tenant-1',
      new Set<string>(),
      [],
    );
    expect(prisma.salesOrder.findMany).not.toHaveBeenCalled();
    // no readable refs and no company permission → nothing surfaced
    expect(result).toBeNull();
  });

  it('fetchBusinessContextFromRefs loads an SO ref when the actor has sales_order.read', async () => {
    const { service, prisma } = makeService();
    const result = await (service as any).fetchBusinessContextFromRefs(
      'what is the status of SO-2026-0001',
      'tenant-1',
      new Set<string>(),
      ['sales_order.read'],
    );
    expect(prisma.salesOrder.findMany).toHaveBeenCalledTimes(1);
    expect(result).toContain('SO-2026-0001');
  });
});

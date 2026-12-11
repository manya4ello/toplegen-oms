import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { PortalService } from './portal.service';
import type { PortalPrincipal } from './portal-auth.service';

jest.setTimeout(60_000);
const postgres = process.env.PORTAL_QUANTITY_PG_TESTS === 'true' && process.env.DATABASE_URL ? describe : describe.skip;
postgres('portal RFQ quantity PostgreSQL contract', () => {
  const tenantId = `portal-quantity-${randomUUID()}`;
  const principal = { portalUserId: randomUUID(), activeTenantId: tenantId, companyName: 'Quantity test', name: 'Test', email: 'test@example.test', canPlaceOrders: true } as PortalPrincipal;
  const context = { getTenantId: () => tenantId, run: (_tenant: string, callback: () => unknown) => callback() };
  // This contract exercises the real portal normalization/write path and real
  // Decimal storage; capture/task orchestration is outside this test's scope.
  const capture = {
    receive: jest.fn(async () => ({ duplicate: false, capture: { id: randomUUID() } })),
    linkOperational: jest.fn(), classify: jest.fn(), ensureControlled: jest.fn(),
  };
  let prisma: PrismaService, service: PortalService;
  const oldAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(context as never);
    await prisma.connectIfConfigured();
    service = new PortalService(prisma, {} as never, {} as never, {} as never, context as never, capture as never);
  });
  afterAll(async () => {
    if (prisma) {
      await prisma.salesRfq.deleteMany({ where: { tenantId } });
      await prisma.$disconnect();
    }
    if (oldAutoConnect === undefined) delete process.env.DATABASE_AUTO_CONNECT;
    else process.env.DATABASE_AUTO_CONNECT = oldAutoConnect;
  });
  it('preserves both omitted quantity and positive boundary values through the portal service', async () => {
    const result = await service.createRfq({ lines: [
      { requestedText: 'Quantity unknown' },
      { requestedText: 'Smallest', quantity: 0.0001 },
      { requestedText: 'Upper bound', quantity: 1_000_000_000 },
    ] } as never, principal, randomUUID());
    const lines = await prisma.salesRfqLine.findMany({ where: { rfqId: result.id }, orderBy: { lineNo: 'asc' } });
    expect(lines.map(line => line.quantity?.toNumber() ?? null)).toEqual([null, 0.0001, 1_000_000_000]);
    expect(lines.map(line => line.uomCode)).toEqual(['pcs', 'pcs', 'pcs']);
  });
  it('offers configured units to an ordering portal member and persists the selected unit', async () => {
    const code = 'case-' + randomUUID().slice(0, 8);
    await prisma.refUnitOfMeasure.create({ data: { code } });
    try {
      await expect(service.getRfqUnits({ ...principal, canPlaceOrders: false })).rejects.toThrow('RFQ creation is unavailable');
      const directory = await service.getRfqUnits(principal);
      expect(directory.units).toContain(code);
      const result = await service.createRfq({ lines: [{ requestedText: 'Precision sleeve', uomCode: code }] } as never, principal, randomUUID());
      const line = await prisma.salesRfqLine.findFirstOrThrow({ where: { rfqId: result.id } });
      expect(line.uomCode).toBe(code);
    } finally {
      await prisma.refUnitOfMeasure.delete({ where: { code } });
    }
  });
  it('rejects explicit invalid demand before capture or PostgreSQL writes', async () => {
    const count = await prisma.salesRfq.count({ where: { tenantId } });
    capture.receive.mockClear();
    for (const quantity of [0, -1, 0.00001, 1.00001, 1e14, true]) {
      await expect(service.createRfq({ lines: [{ requestedText: 'Invalid', quantity }] } as never, principal, randomUUID())).rejects.toThrow('lines[0]');
    }
    expect(capture.receive).not.toHaveBeenCalled();
    expect(await prisma.salesRfq.count({ where: { tenantId } })).toBe(count);
  });
});

import { RfqsService } from './rfqs.service';
import { DEFAULT_RFQS } from './rfqs.seed';

describe('RfqsService baseline seed ordering', () => {
  it('keeps links to active seed products owned by the selected tenant', async () => {
    const tenantId = 'tenant-fresh';
    const productIds = [
      ...new Set(
        DEFAULT_RFQS.flatMap((entry) =>
          entry.lines.flatMap((line) =>
            line.productId ? [line.productId] : [],
          ),
        ),
      ),
    ];
    const upsert = jest.fn().mockResolvedValue({});
    const findProducts = jest.fn().mockResolvedValue(
      productIds.map((id) => ({ id })),
    );
    const prisma = {
      connectionEnabled: true,
      salesRfq: { count: jest.fn().mockResolvedValue(0), upsert },
      crmCompany: { findFirst: jest.fn().mockResolvedValue(null) },
      catalogProduct: { findMany: findProducts },
    };
    const service = new RfqsService(
      { getThreadRecord: jest.fn().mockRejectedValue(new Error('not seeded yet')) } as never,
      prisma as never,
      {} as never,
      {} as never,
      { getTenantId: jest.fn().mockReturnValue(tenantId) } as never,
      {} as never,
    );

    await service.seedIfNeeded(true);

    expect(findProducts).toHaveBeenCalledWith({
      where: { tenantId, id: { in: productIds }, isActive: true },
      select: { id: true },
    });
    const linkedIds = upsert.mock.calls.flatMap(
      ([args]) =>
        args.create.lines.create
          .map((line: { productId: string | null }) => line.productId)
          .filter(Boolean),
    );
    expect(new Set(linkedIds)).toEqual(new Set(productIds));
    const repairedLinkedIds = upsert.mock.calls.flatMap(([args]) =>
      (args.update.lines?.upsert ?? [])
        .map(
          (line: { update: { productId: string | null } }) =>
            line.update.productId,
        )
        .filter(Boolean),
    );
    expect(new Set(repairedLinkedIds)).toEqual(new Set(productIds));
  });

  it('keeps foreign keys nullable when tenant thread and company are not seeded yet', async () => {
    const upsert = jest.fn().mockResolvedValue({});
    const prisma = {
      connectionEnabled: true,
      salesRfq: {
        count: jest.fn().mockResolvedValue(0),
        upsert,
      },
      crmCompany: { findFirst: jest.fn().mockResolvedValue(null) },
      catalogProduct: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const inbox = {
      getThreadRecord: jest.fn().mockRejectedValue(new Error('not seeded yet')),
    };
    const service = new RfqsService(
      inbox as never,
      prisma as never,
      {} as never,
      {} as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-fresh') } as never,
      {} as never,
    );

    await service.seedIfNeeded(true);

    expect(upsert).toHaveBeenCalledTimes(2);
    const calls = upsert.mock.calls as unknown as Array<
      [
        {
          update: Record<string, unknown>;
          create: Record<string, unknown> & {
            lines: { create: Array<{ productId: string | null }> };
          };
        },
      ]
    >;
    for (const [args] of calls) {
      expect(args.update).toMatchObject({
        sourceThreadId: null,
        requesterCompanyId: null,
        requesterContactId: null,
      });
      expect(args.create).toMatchObject({
        sourceThreadId: null,
        requesterCompanyId: null,
        requesterContactId: null,
      });
      expect(
        args.create.lines.create.every((line) => line.productId === null),
      ).toBe(true);
      expect(typeof args.create.requesterCompanyName).toBe('string');
    }
  });
});

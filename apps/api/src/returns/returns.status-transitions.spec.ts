/**
 * Return lifecycle (risk С-22):
 *   requested -> approved -> in_transit -> received -> credited
 * rejection only from requested / approved / received, terminal states stay
 * terminal, and a return against a historical (imported / legacy) order is
 * impossible - neither created nor moved.
 */

import { BadRequestException, ConflictException } from '@nestjs/common';
import { ReturnsService } from './returns.service';
import type { AuthUser } from '../auth/auth.types';
import type { ReturnStatus } from './returns.types';

const mockTenantContext = { getTenantId: () => 'tenant-a' };
const mockPrisma = {
  connectionEnabled: false,
  connectIfConfigured: jest.fn().mockResolvedValue(false),
};
const mockAudit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
const mockAlerts = { createAlert: jest.fn().mockResolvedValue(undefined) };

const actor = {
  id: 'u',
  login: 'a',
  displayName: 'A',
  tenantId: 'tenant-a',
} as unknown as AuthUser;

const ALL_STATUSES: ReturnStatus[] = [
  'requested',
  'approved',
  'in_transit',
  'received',
  'credited',
  'rejected',
];

// Happy path, and how each state is reached in the tests.
const PATH_TO: Record<ReturnStatus, ReturnStatus[]> = {
  requested: [],
  approved: ['approved'],
  in_transit: ['approved', 'in_transit'],
  received: ['approved', 'in_transit', 'received'],
  credited: ['approved', 'in_transit', 'received', 'credited'],
  rejected: ['rejected'],
};

const LEGAL: Record<ReturnStatus, ReturnStatus[]> = {
  requested: ['approved', 'rejected'],
  approved: ['in_transit', 'rejected'],
  in_transit: ['received'],
  received: ['credited', 'rejected'],
  credited: [],
  rejected: [],
};

let order: Record<string, unknown>;

function orderWorkspace() {
  return {
    order,
    lines: [
      {
        productName: 'Drill X200',
        requestedText: 'Drill X200',
        deliveredQty: 10,
        unitPrice: 'USD 10.00',
        quantity: 10,
      },
    ],
  };
}

function makeService() {
  return new ReturnsService(
    mockPrisma as any,
    mockAudit as any,
    mockAlerts as any,
    mockTenantContext as any,
    {
      getSalesOrderWorkspace: jest
        .fn()
        .mockImplementation(async () => orderWorkspace()),
    } as any,
  );
}

async function returnInStatus(
  service: ReturnsService,
  target: ReturnStatus,
): Promise<string> {
  const created = await service.createReturn(
    {
      linkedOrderId: 'order-1',
      linkedOrderNo: 'SO-2026-0001',
      customerCompanyName: 'Acme',
      lines: [
        {
          productName: 'Drill X200',
          quantity: 1,
          uom: 'pcs',
          reason: 'defect',
        },
      ],
    },
    actor,
  );
  const id = created.returnRequest.id;
  for (const step of PATH_TO[target]) {
    await service.updateReturnStatus(id, step, actor);
  }
  return id;
}

describe('Return status transitions (С-22)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    order = {
      orderNo: 'SO-2026-0001',
      currencyCode: 'USD',
      origin: 'native',
      status: 'confirmed',
    };
  });

  it('walks the full lifecycle requested -> approved -> in_transit -> received -> credited', async () => {
    const service = makeService();
    const id = await returnInStatus(service, 'received');
    const credited = await service.updateReturnStatus(id, 'credited', actor);
    expect(credited.returnRequest.status).toBe('credited');
    expect(credited.creditNote.issued).toBe(true);
  });

  const cases = ALL_STATUSES.flatMap((from) =>
    ALL_STATUSES.map((to) => ({ from, to, legal: LEGAL[from].includes(to) })),
  );

  it.each(cases.filter((c) => c.legal))(
    'allows $from -> $to',
    async ({ from, to }) => {
      const service = makeService();
      const id = await returnInStatus(service, from);
      const result = await service.updateReturnStatus(id, to, actor);
      expect(result.returnRequest.status).toBe(to);
    },
  );

  it.each(cases.filter((c) => !c.legal))(
    'refuses $from -> $to and keeps the status',
    async ({ from, to }) => {
      const service = makeService();
      const id = await returnInStatus(service, from);
      await expect(service.updateReturnStatus(id, to, actor)).rejects.toThrow(
        BadRequestException,
      );
      expect((await service.getReturnWorkspace(id)).returnRequest.status).toBe(
        from,
      );
    },
  );

  describe('historical (imported / legacy) orders', () => {
    it.each([
      [
        'external_history origin',
        { origin: 'external_history', status: 'confirmed' },
      ],
      [
        'historical_executed status',
        { origin: 'native', status: 'historical_executed' },
      ],
    ])(
      'cannot create a return against an order with %s',
      async (_label, marker) => {
        order = { ...order, ...marker };
        const service = makeService();
        await expect(
          service.createReturn(
            {
              linkedOrderId: 'order-1',
              linkedOrderNo: 'SO-2026-0001',
              customerCompanyName: 'Acme',
              lines: [
                {
                  productName: 'Drill X200',
                  quantity: 1,
                  uom: 'pcs',
                  reason: 'defect',
                },
              ],
            },
            actor,
          ),
        ).rejects.toThrow(ConflictException);
      },
    );

    it('cannot move an existing return once its order is historical', async () => {
      const service = makeService();
      const id = await returnInStatus(service, 'requested');
      order = {
        ...order,
        origin: 'external_history',
        status: 'historical_executed',
      };
      await expect(
        service.updateReturnStatus(id, 'approved', actor),
      ).rejects.toThrow(ConflictException);
      expect((await service.getReturnWorkspace(id)).returnRequest.status).toBe(
        'requested',
      );
    });
  });
});

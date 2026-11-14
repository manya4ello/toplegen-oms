import { PortalService } from './portal.service';
import type { PortalPrincipal } from './portal-auth.service';

const principal: PortalPrincipal = {
  portalUserId: 'portal-user-1',
  activeTenantId: 'tenant-1',
  allTenantIds: ['tenant-1'],
  companyId: 'company-1',
  companyName: 'Acme',
  canPlaceOrders: true,
  name: 'Ada Buyer',
  email: 'ada@example.com',
  lang: 'en',
};

function createHarness(duplicate = false) {
  const prisma = {
    connectionEnabled: true,
    salesRfq: {
      create: jest.fn().mockResolvedValue({ id: 'rfq-1', rfqNo: 'PRF-1' }),
      findFirst: jest.fn().mockResolvedValue({ id: 'rfq-1', rfqNo: 'PRF-1' }),
    },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(
    async (fn: (tx: typeof prisma) => unknown) => fn(prisma),
  );
  const capture = {
    receive: jest.fn().mockResolvedValue({
      capture: {
        id: 'capture-1',
        primaryEntityType: duplicate ? 'rfq' : null,
        primaryEntityId: duplicate ? 'rfq-1' : null,
        classificationStatus: duplicate ? 'succeeded' : 'pending',
        controlledTaskId: duplicate ? 'task-1' : null,
        disposition: duplicate ? 'controlled_new' : null,
      },
      reserved: !duplicate,
      duplicate,
      requiresProcessing: !duplicate,
    }),
    linkOperational: jest.fn().mockResolvedValue({}),
    classify: jest.fn().mockResolvedValue({}),
    ensureControlled: jest
      .fn()
      .mockResolvedValue({ controlledTaskId: 'task-1' }),
  };
  const tenantContext = {
    run: jest.fn((_tenantId: string, fn: () => unknown) => fn()),
  };
  const service = new PortalService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    tenantContext as never,
    capture as never,
  );
  return { service, prisma, capture, tenantContext };
}

describe('Portal RFQ capture integration', () => {
  const input = {
    notes: 'Please quote',
    lines: [{ requestedText: 'Widget', quantity: 2, uomCode: 'pcs' }],
  };

  it('captures, links and controls a new portal RFQ', async () => {
    const { service, prisma, capture, tenantContext } = createHarness();

    await expect(
      service.createRfq(input, principal, 'request-1'),
    ).resolves.toEqual({
      id: 'rfq-1',
      rfqNo: 'PRF-1',
    });
    expect(tenantContext.run).toHaveBeenCalledWith(
      'tenant-1',
      expect.any(Function),
    );
    expect(capture.receive).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: 'portal',
        deduplicationKey: 'request-1',
      }),
      expect.objectContaining({ actorType: 'human', actorId: 'portal-user-1' }),
    );
    expect(capture.linkOperational).toHaveBeenCalled();
    expect(capture.ensureControlled).toHaveBeenCalled();
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(capture.linkOperational).toHaveBeenCalledWith(
      'capture-1',
      expect.objectContaining({ entityType: 'rfq', entityId: 'rfq-1' }),
      expect.any(Object),
      prisma,
    );
  });

  it('returns the linked RFQ for a controlled duplicate', async () => {
    const { service, prisma, capture } = createHarness(true);

    await expect(
      service.createRfq(input, principal, 'request-1'),
    ).resolves.toEqual({
      id: 'rfq-1',
      rfqNo: 'PRF-1',
    });
    expect(prisma.salesRfq.create).not.toHaveBeenCalled();
    expect(capture.ensureControlled).not.toHaveBeenCalled();
  });

  it('resumes control for a linked RFQ after a prior post-commit control failure', async () => {
    const { service, prisma, capture } = createHarness();
    capture.ensureControlled
      .mockRejectedValueOnce(new Error('task database unavailable'))
      .mockResolvedValueOnce({ controlledTaskId: 'task-1' });

    await expect(
      service.createRfq(input, principal, 'request-1'),
    ).rejects.toThrow('task database unavailable');
    capture.receive.mockResolvedValueOnce({
      capture: {
        id: 'capture-1',
        primaryEntityType: 'rfq',
        primaryEntityId: 'rfq-1',
        classificationStatus: 'succeeded',
        controlledTaskId: null,
        disposition: null,
      },
      reserved: false,
      duplicate: true,
      requiresProcessing: true,
    });

    await expect(
      service.createRfq(input, principal, 'request-1'),
    ).resolves.toEqual({
      id: 'rfq-1',
      rfqNo: 'PRF-1',
    });
    expect(prisma.salesRfq.create).toHaveBeenCalledTimes(1);
    expect(capture.ensureControlled).toHaveBeenCalledTimes(2);
  });
});

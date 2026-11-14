import { InboxEntityLinkService } from './inbox-entity-link.service';

describe('InboxEntityLinkService supplier inquiry references', () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const inquiry = {
    id: '22222222-2222-4222-8222-222222222222',
    inquiryNo: 'INQ-2026-TEST',
    supplierCompanyName: 'Supplier',
  };
  const prisma = {
    connectionEnabled: true,
    procSupplierInquiry: {
      findFirst: jest.fn().mockResolvedValue(inquiry),
      findMany: jest.fn().mockResolvedValue([inquiry]),
    },
    salesIntakeThread: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const service = new InboxEntityLinkService(
    prisma as never,
    { getTenantId: () => tenantId } as never,
  );

  it('resolves INQ inside the active tenant', async () => {
    await expect(
      service.resolveRef('INQ-2026-TEST', 'supplier_inquiry'),
    ).resolves.toBe(inquiry.id);
    expect(prisma.procSupplierInquiry.findFirst).toHaveBeenCalledWith({
      where: { tenantId, inquiryNo: 'INQ-2026-TEST' },
    });
  });

  it('auto-links a reply directly to the supplier inquiry', async () => {
    await service.autoLinkFromSubject(
      '33333333-3333-4333-8333-333333333333',
      'Re: request [ref:INQ-2026-TEST]',
    );
    expect(prisma.salesIntakeThread.updateMany).toHaveBeenCalledWith({
      where: {
        id: '33333333-3333-4333-8333-333333333333',
        tenantId,
      },
      data: {
        linkedEntityType: 'supplier_inquiry',
        linkedEntityId: inquiry.id,
        linkedEntityRef: inquiry.inquiryNo,
        status: 'linked',
      },
    });
  });
});

import { BadRequestException } from '@nestjs/common';
import { RfqsService } from './rfqs.service';

const actor = {
  id: 'sales-user',
  login: 'sales@example.com',
  displayName: 'Sales User',
  tenantId: 'tenant-a',
  permissions: ['rfq.write'],
} as never;

function makeService(
  prisma: Record<string, unknown> = { connectionEnabled: false },
) {
  return new RfqsService(
    {} as never,
    prisma as never,
    { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
    {} as never,
    { getTenantId: () => 'tenant-a' } as never,
    { createHandoff: jest.fn().mockResolvedValue(undefined) } as never,
  );
}

describe('RFQ Incoterms service flow', () => {
  it('creates, updates and clears a code/place pair', async () => {
    const prisma: Record<string, unknown> = { connectionEnabled: false };
    const service = makeService(prisma);
    const created = await service.createManual(
      {
        requesterCompanyName: 'Acme',
        responsibleUser: 'Sales User',
        incotermCode: ' fca ',
        incotermPlace: ' Haifa, Israel ',
        lines: [{ requestedText: 'Widget', quantity: 1, uom: 'pcs' }],
      },
      actor,
    );

    expect(created.rfq).toMatchObject({
      incotermCode: 'FCA',
      incotermPlace: 'Haifa, Israel',
    });
    expect(created.lines[0]?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );

    prisma.connectionEnabled = true;
    prisma.salesRfq = {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    const updated = await service.updateRfq(
      created.rfq.id,
      { incotermCode: 'EXW', incotermPlace: 'Tel Aviv Port' },
      actor,
    );
    expect(updated.rfq).toMatchObject({
      incotermCode: 'EXW',
      incotermPlace: 'Tel Aviv Port',
    });
    expect(
      (prisma.salesRfq as { updateMany: jest.Mock }).updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          incotermCode: 'EXW',
          incotermPlace: 'Tel Aviv Port',
        }),
      }),
    );

    const placeUpdated = await service.updateRfq(
      created.rfq.id,
      { incotermPlace: 'Ashdod Port' },
      actor,
    );
    expect(placeUpdated.rfq).toMatchObject({
      incotermCode: 'EXW',
      incotermPlace: 'Ashdod Port',
    });

    await expect(
      service.updateRfq(created.rfq.id, { incotermCode: '' }, actor),
    ).rejects.toMatchObject({
      response: { code: 'INCOTERM_PAIR_REQUIRED' },
      status: 400,
    });

    const cleared = await service.updateRfq(
      created.rfq.id,
      { incotermCode: '', incotermPlace: '' },
      actor,
    );
    expect(cleared.rfq).toMatchObject({
      incotermCode: null,
      incotermPlace: null,
    });
  });

  it('rejects incomplete or unsupported terms before creating an RFQ', async () => {
    const service = makeService();
    const base = {
      requesterCompanyName: 'Acme',
      responsibleUser: 'Sales User',
      lines: [{ requestedText: 'Widget', quantity: 1, uom: 'pcs' }],
    };

    await expect(
      service.createManual({ ...base, incotermCode: 'EXW' }, actor),
    ).rejects.toMatchObject({
      response: { code: 'INCOTERM_PAIR_REQUIRED' },
      status: 400,
    });
    await expect(
      service.createManual(
        { ...base, incotermCode: 'DU_D2', incotermPlace: 'Haifa' },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('serializes concurrent partial updates so the stored and cached pair converges', async () => {
    const prisma: Record<string, unknown> = { connectionEnabled: false };
    const service = makeService(prisma);
    const created = await service.createManual(
      {
        requesterCompanyName: 'Acme',
        responsibleUser: 'Sales User',
        incotermCode: 'FCA',
        incotermPlace: 'Haifa',
        lines: [{ requestedText: 'Widget', quantity: 1, uom: 'pcs' }],
      },
      actor,
    );

    const persisted = { incotermCode: 'FCA', incotermPlace: 'Haifa' };
    let releaseFirstWrite!: () => void;
    const firstWriteGate = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    let markFirstWriteStarted!: () => void;
    const firstWriteStarted = new Promise<void>((resolve) => {
      markFirstWriteStarted = resolve;
    });
    let writeCount = 0;
    const updateMany = jest.fn(
      async ({ data }: { data: Record<string, unknown> }) => {
        writeCount += 1;
        if (writeCount === 1) {
          markFirstWriteStarted();
          await firstWriteGate;
        }
        Object.assign(persisted, data);
        return { count: 1 };
      },
    );
    prisma.connectionEnabled = true;
    prisma.salesRfq = { updateMany };

    const codeUpdate = service.updateRfq(
      created.rfq.id,
      { incotermCode: 'EXW' },
      actor,
    );
    await firstWriteStarted;
    const placeUpdate = service.updateRfq(
      created.rfq.id,
      { incotermPlace: 'Ashdod' },
      actor,
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const writesWhileFirstIsBlocked = updateMany.mock.calls.length;

    releaseFirstWrite();
    await Promise.all([codeUpdate, placeUpdate]);

    expect(writesWhileFirstIsBlocked).toBe(1);
    expect(persisted).toMatchObject({
      incotermCode: 'EXW',
      incotermPlace: 'Ashdod',
    });
    const cached = await service.getRfqWorkspace(created.rfq.id);
    expect(cached.rfq).toMatchObject({
      incotermCode: 'EXW',
      incotermPlace: 'Ashdod',
    });
  });

  it('does not let a concurrent status write overwrite the Incoterm pair', async () => {
    const prisma: Record<string, unknown> = { connectionEnabled: false };
    const service = makeService(prisma);
    const created = await service.createManual(
      {
        requesterCompanyName: 'Acme',
        responsibleUser: 'Sales User',
        incotermCode: 'FCA',
        incotermPlace: 'Haifa',
        lines: [{ requestedText: 'Widget', quantity: 1, uom: 'pcs' }],
      },
      actor,
    );

    const persisted: Record<string, unknown> = {
      status: 'new',
      incotermCode: 'FCA',
      incotermPlace: 'Haifa',
    };
    let releaseStatusWrite!: () => void;
    const statusWriteGate = new Promise<void>((resolve) => {
      releaseStatusWrite = resolve;
    });
    let markStatusWriteStarted!: () => void;
    const statusWriteStarted = new Promise<void>((resolve) => {
      markStatusWriteStarted = resolve;
    });
    const updateMany = jest.fn(
      async ({ data }: { data: Record<string, unknown> }) => {
        const snapshot = { ...data };
        if (snapshot.status === 'under_review') {
          markStatusWriteStarted();
          await statusWriteGate;
        }
        Object.assign(persisted, snapshot);
        return { count: 1 };
      },
    );
    prisma.connectionEnabled = true;
    prisma.salesRfq = { updateMany };

    const statusUpdate = service.updateStatus(
      created.rfq.id,
      { status: 'under_review' },
      actor,
    );
    await statusWriteStarted;
    const incotermUpdate = service.updateRfq(
      created.rfq.id,
      { incotermCode: 'EXW' },
      actor,
    );
    releaseStatusWrite();
    await Promise.all([statusUpdate, incotermUpdate]);

    const statusWrite = updateMany.mock.calls.find(
      ([args]) => args.data.status === 'under_review',
    )?.[0];
    expect(statusWrite?.data).not.toHaveProperty('incotermCode');
    expect(statusWrite?.data).not.toHaveProperty('incotermPlace');
    expect(persisted).toMatchObject({
      status: 'under_review',
      incotermCode: 'EXW',
      incotermPlace: 'Haifa',
    });
    const cached = await service.getRfqWorkspace(created.rfq.id);
    expect(cached.rfq).toMatchObject({
      status: 'under_review',
      incotermCode: 'EXW',
      incotermPlace: 'Haifa',
    });
  });
});

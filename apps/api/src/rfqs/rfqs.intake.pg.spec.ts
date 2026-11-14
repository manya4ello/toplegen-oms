import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { RfqsService } from './rfqs.service';
import { AuditService } from '../users/audit.service';
import type { AuthUser } from '../auth/auth.types';

// A cold Prisma engine plus the first connection to a freshly migrated Windows
// test database can legitimately exceed Jest's 5 second default hook timeout.
jest.setTimeout(60_000);

const describePostgres =
  process.env.RFQ_INTAKE_PG_TESTS === 'true' && process.env.DATABASE_URL
    ? describe
    : describe.skip;

describePostgres('RFQ reviewed intake PostgreSQL persistence', () => {
  const tenantId = `rfq-intake-pg-${randomUUID()}`;
  const actorId = randomUUID();
  const companyId = randomUUID();
  const contactId = randomUUID();
  const productId = randomUUID();
  let prisma: PrismaService;
  let service: RfqsService;
  let connected = false;
  const originalAutoConnect = process.env.DATABASE_AUTO_CONNECT;

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService({ getTenantId: () => tenantId } as never);
    await prisma.connectIfConfigured();
    connected = true;
    await prisma.authUser.create({
      data: {
        id: actorId,
        tenantId,
        login: `rfq-intake-${actorId}@example.test`,
        displayName: 'RFQ Intake PG User',
        rolesJson: ['sales_manager'],
      },
    });
    await prisma.crmCompany.create({
      data: {
        id: companyId,
        tenantId,
        legalName: 'RFQ Intake PG Company',
        displayName: 'RFQ Intake PG Company',
      },
    });
    await prisma.crmContact.create({
      data: {
        id: contactId,
        companyId,
        fullName: 'RFQ Intake PG Contact',
      },
    });
    await prisma.catalogProduct.create({
      data: {
        id: productId,
        tenantId,
        defaultName: 'RFQ Intake PG Product',
        baseUomCode: 'pcs',
      },
    });
    service = new RfqsService(
      {} as never,
      prisma,
      { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      { getTenantId: () => tenantId } as never,
      { createHandoff: jest.fn().mockResolvedValue(undefined) } as never,
    );
  });

  afterAll(async () => {
    try {
      if (connected) {
        await prisma.salesRfq.deleteMany({ where: { tenantId } });
        await prisma.catalogProduct.deleteMany({
          where: { id: productId, tenantId },
        });
        await prisma.crmContact.deleteMany({ where: { id: contactId } });
        await prisma.crmCompany.deleteMany({
          where: { id: companyId, tenantId },
        });
        await prisma.authUser.deleteMany({ where: { id: actorId, tenantId } });
      }
    } finally {
      if (connected) await prisma.$disconnect();
      connected = false;
      process.env.DATABASE_AUTO_CONNECT = originalAutoConnect;
    }
  });

  it('survives cache reload with contact, due date and product UUID intact', async () => {
    const targetResponseAt = '2026-07-15T12:00:00.000Z';
    const created = await service.createManual(
      {
        requesterCompanyId: companyId,
        requesterContactId: contactId,
        requesterCompanyName: 'RFQ Intake PG Company',
        requesterContactName: 'RFQ Intake PG Contact',
        responsibleUser: 'RFQ Intake PG User',
        targetResponseAt,
        notes: 'PostgreSQL persistence proof',
        nextAction: 'Start sourcing',
        lines: [
          {
            requestedText: 'RFQ Intake PG Product',
            productId,
            productName: 'RFQ Intake PG Product',
            quantity: 3,
            uom: 'pcs',
          },
        ],
      },
      {
        id: actorId,
        tenantId,
        login: 'rfq-intake-pg',
        displayName: 'RFQ Intake PG User',
        roles: ['sales_manager'],
      } as never,
    );

    const persistedLine = await prisma.salesRfqLine.findFirstOrThrow({
      where: { rfqId: created.rfq.id },
      select: { id: true },
    });
    expect(created.lines[0]?.id).toBe(persistedLine.id);

    await service.reloadFromDb();
    const reloaded = await service.getRfqWorkspace(created.rfq.id);

    expect(reloaded.lines[0]?.id).toBe(created.lines[0]?.id);

    expect(reloaded.rfq.requesterContactId).toBe(contactId);
    expect(reloaded.rfq.targetResponseAt).toBe(targetResponseAt);
    expect(reloaded.lines).toEqual([
      expect.objectContaining({ productId, quantity: 3, uom: 'pcs' }),
    ]);
  });

  it('seeds RFQ display data without requiring Inbox or CRM seed order', async () => {
    const seedIds = [
      'ff100001-0000-0000-0000-000000000001',
      'ff100002-0000-0000-0000-000000000001',
    ];
    // Baseline seed ids are intentionally deployment-global in the
    // single-company profile. Reserve them for this disposable DB proof so a
    // prior baseline run in the same database cannot make the upsert update a
    // different test tenant.
    await prisma.salesRfq.deleteMany({
      where: { OR: [{ tenantId }, { id: { in: seedIds } }] },
    });
    await service.seedIfNeeded(true);

    const seeded = await prisma.salesRfq.findMany({
      where: {
        tenantId,
        id: { in: seedIds },
      },
      orderBy: { rfqNo: 'asc' },
    });
    expect(seeded).toHaveLength(2);
    expect(
      seeded.every(
        (rfq) =>
          rfq.sourceThreadId === null &&
          rfq.requesterCompanyId === null &&
          rfq.requesterContactId === null &&
          typeof rfq.requesterCompanyName === 'string',
      ),
    ).toBe(true);
  });
});

// Moved from rfqs.append.pg.spec.ts.
const postgres = process.env.RFQ_APPEND_PG_TESTS === 'true' && process.env.DATABASE_URL ? describe : describe.skip;
postgres('saved RFQ append PostgreSQL contract', () => {
  const tenantId = `append-test-${randomUUID()}`;
  const actor = { id: randomUUID(), tenantId, login: 'append-test', displayName: 'Append test' } as AuthUser;
  const rfqId = randomUUID(), oldId = randomUUID();
  let prisma: PrismaService, service: RfqsService, audit: AuditService;
  const context = { getTenantId: () => tenantId };
  const oldAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(context as never);
    await prisma.connectIfConfigured();
    await prisma.authUser.create({ data: { id: actor.id, tenantId, login: `${actor.id}@example.test`, displayName: actor.displayName, rolesJson: [] } });
    await prisma.salesRfq.create({ data: { id: rfqId, tenantId, rfqNo: 'APPEND-TEST', requesterCompanyName: 'Test', responsibleUserName: 'Test', status: 'quoted', receivedAt: new Date(),
      linkedQuotationsJson: [{ id: 'existing-quotation', quotationNo: 'EXISTING', status: 'draft', currentRevisionNo: 1 }],
      lines: { create: { id: oldId, lineNo: 1, requestedText: 'Original', quantity: 7, uomCode: 'pcs' } } } });
    audit = new AuditService(prisma, context as never, { get: () => undefined } as never);
    service = new RfqsService({} as never, prisma, audit, {} as never, context as never, {} as never);
  });
  afterAll(async () => {
    if (prisma) {
      await prisma.salesRfq.deleteMany({ where: { tenantId } });
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.authUser.deleteMany({ where: { id: actor.id, tenantId } });
      await prisma.$disconnect();
    }
    if (oldAutoConnect === undefined) delete process.env.DATABASE_AUTO_CONNECT;
    else process.env.DATABASE_AUTO_CONNECT = oldAutoConnect;
  });
  it('persists 211 rows and one audit; cold replay preserves original IDs and quotations', async () => {
    const command = { expectedLineCount: 1, lines: Array.from({ length: 211 }, (_, i) => ({ requestedText: `Added ${i}`, quantity: 1.2345, uom: 'pcs' })) };
    const first = await service.appendLines(rfqId, command, actor, 'batch');
    expect(first.lines).toHaveLength(212);
    await service.reloadFromDb();
    const replay = await service.appendLines(rfqId, command, actor, 'batch');
    expect(replay.lines).toHaveLength(212);
    expect(replay.lines.find(line => line.id === oldId)).toMatchObject({ requestedText: 'Original', quantity: 7 });
    expect(replay.linkedQuotations[0]?.id).toBe('existing-quotation');
    expect(await prisma.authAuditEvent.count({ where: { tenantId, action: 'rfq.lines_appended' } })).toBe(1);
    expect(await prisma.salesRfqLine.count({ where: { rfqId } })).toBe(212);
    await expect(service.appendLines(rfqId, { expectedLineCount: 212, lines: [{ requestedText: 'Overprecision', quantity: 1.00000001, uom: 'pcs' }] }, actor, 'precision')).rejects.toThrow();
    expect(await prisma.salesRfqLine.count({ where: { rfqId } })).toBe(212);
  });
  it('row lock rejects a second writer and DB rollback leaves cache unchanged', async () => {
    const command = { expectedLineCount: 212, lines: [{ requestedText: 'Concurrent', quantity: 2, uom: 'pcs' }] };
    const other = new RfqsService({} as never, prisma, audit, {} as never, context as never, {} as never);
    const results = await Promise.allSettled([service.appendLines(rfqId, command, actor, 'one'), other.appendLines(rfqId, command, actor, 'two')]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.salesRfqLine.count({ where: { rfqId } })).toBe(213);
    await service.reloadFromDb();
    const spy = jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('audit failure'));
    await expect(service.appendLines(rfqId, { ...command, expectedLineCount: 213 }, actor, 'rollback')).rejects.toThrow('audit failure');
    spy.mockRestore();
    expect(await prisma.salesRfqLine.count({ where: { rfqId } })).toBe(213);
    expect((await service.getRfqWorkspace(rfqId)).lines).toHaveLength(213);
  });
});

import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { SalesOrderDemandSourcingService } from './sales-order-demand-sourcing.service';
import { ProcurementSourcingService } from './sourcing.service';
import { sourcingHash } from './sourcing.shared';
import { stableStringify } from '../common/idempotency.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const RFQ_ID = '22222222-2222-4222-8222-222222222222';
const LINE_ID = '33333333-3333-4333-8333-333333333333';
const LINE_ID_2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const UNKNOWN_LINE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SUPPLIER_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_SUPPLIER_ID = '55555555-5555-4555-8555-555555555555';
const PRODUCT_ID = '66666666-6666-4666-8666-666666666666';
const LINK_ID = '77777777-7777-4777-8777-777777777777';
const DEMAND_GROUP_ID = '99999999-9999-4999-8999-999999999999';
const DETERMINISTIC_RFQ_ID = 'ff100001-0000-0000-0000-000000000001';
const DETERMINISTIC_LINE_ID = 'ff100001-0001-0000-0000-000000000001';
const DETERMINISTIC_SUPPLIER_ID = 'aa000003-0000-0000-0000-000000000001';
const PELTON = { id: OTHER_SUPPLIER_ID, displayName: 'Pelton', aliases: [] as string[] };

function actor(): AuthUser {
  return {
    id: '88888888-8888-4888-8888-888888888888',
    tenantId: TENANT_ID,
    login: 'buyer',
    displayName: 'Buyer',
    roles: ['procurement_manager'],
    permissions: ['purchase_order.write'],
  };
}

type RfqLine = ReturnType<typeof rfqRow>['lines'][number];

function rfqRow(over: Record<string, unknown> = {}) {
  return {
    id: RFQ_ID,
    tenantId: TENANT_ID,
    rfqNo: 'RFQ-2026-0042',
    status: 'under_review',
    requesterCompanyId: null as string | null,
    dealerCompanyId: null,
    endCustomerCompanyId: null,
    requesterCompanyName: 'Customer',
    notes: null as string | null,
    lines: [
      {
        id: LINE_ID,
        lineNo: 1,
        requestedText: 'Canonical drill',
        productId: PRODUCT_ID as string | null,
        productName: 'Canonical drill',
        quantity: new Prisma.Decimal(25),
        uomCode: 'pcs',
        requestedDueDate: new Date('2026-08-01T00:00:00.000Z'),
        product: { id: PRODUCT_ID, internalCode: 'DRILL-001' } as { id: string; internalCode: string } | null,
      },
    ],
    ...over,
  };
}

/** An RFQ with the catalogued first line plus a second one. */
function twoLineRfq(second: Partial<RfqLine> = {}) {
  const row = rfqRow();
  return rfqRow({ lines: [...row.lines, { ...row.lines[0]!, id: LINE_ID_2, lineNo: 2, ...second }] });
}

/** An RFQ like RFQ-2026-0010: real demand, nothing matched to the catalog. */
function uncatalogedRfq(over: Record<string, unknown> = {}) {
  const row = rfqRow();
  return rfqRow({
    lines: [{ ...row.lines[0]!, productId: null, product: null, requestedText: 'FOPM004004M' }],
    ...over,
  });
}

function supplierLink(over: Record<string, unknown> = {}) {
  return {
    id: LINK_ID,
    productId: PRODUCT_ID,
    supplierCompanyId: SUPPLIER_ID,
    supplierProductCode: 'SUP-DRILL-1',
    moq: new Prisma.Decimal(10),
    qtyMultiple: new Prisma.Decimal(5),
    leadTimeDays: 14,
    preferredFlag: true,
    lastKnownPrice: new Prisma.Decimal('12.50'),
    lastPriceCurrencyCode: 'USD',
    effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
    effectiveUntil: null,
    supplierCompany: { id: SUPPLIER_ID, displayName: 'Eligible Supplier' },
    ...over,
  };
}

function activeInquiryRow() {
  return {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    inquiryNo: 'INQ-2026-EXISTING',
    supplierCompanyId: SUPPLIER_ID,
    supplierCompanyName: 'Eligible Supplier',
    linesCount: 1,
    status: 'draft',
    demandGroupId: DEMAND_GROUP_ID,
  };
}

/**
 * The service over a transaction that remembers the one sourcing operation it
 * is asked to store, so a repeated call finds what the first one wrote.
 */
function createHarness() {
  let operation: { id: string; requestHash: string; responseJson: unknown } | null = null;
  const createOperation = jest.fn(async (args: any) => {
    operation = { id: args.data.id, requestHash: args.data.requestHash, responseJson: args.data.responseJson };
    return operation;
  });
  const updateOperation = jest.fn(async (args: any) => {
    if (!operation) throw new Error('operation missing');
    operation = { ...operation, responseJson: args.data.responseJson };
    return operation;
  });
  const createGroup = jest.fn(async (args: any) => ({
    id: DEMAND_GROUP_ID,
    items: args.data.items.create.map((item: any, index: number) => ({
      id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${index}`,
      sourceId: item.sourceId,
    })),
  }));
  const createInquiry = jest.fn().mockResolvedValue({ id: 'inquiry' });
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    tenant: { findUnique: jest.fn().mockResolvedValue({ defaultCurrency: 'ILS' }) },
    salesRfq: { findFirst: jest.fn().mockResolvedValue(rfqRow()) },
    catalogSupplierProductLink: { findMany: jest.fn().mockResolvedValue([supplierLink()]) },
    // Resolves a supplier the buyer named when the catalog has no link for it.
    // Empty by default: a company that is not an active supplier of the tenant
    // must still be refused.
    crmCompany: { findMany: jest.fn().mockResolvedValue([] as unknown[]) },
    procSourcingOperation: {
      findUnique: jest.fn(async () => operation),
      create: createOperation,
      update: updateOperation,
    },
    procSupplierInquiry: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([] as unknown[]),
      create: createInquiry,
    },
    procDemandGroup: { findUnique: jest.fn().mockResolvedValue(null), create: createGroup },
  };
  const prisma = {
    connectionEnabled: true,
    salesRfq: tx.salesRfq,
    catalogSupplierProductLink: tx.catalogSupplierProductLink,
    crmCompany: tx.crmCompany,
    procSupplierInquiry: tx.procSupplierInquiry,
    procDemandGroup: tx.procDemandGroup,
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
  };
  const audit = {
    recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit-1' }),
    rememberEvent: jest.fn(),
  };
  const tenantContext = { getTenantId: jest.fn().mockReturnValue(TENANT_ID) };
  const service = new ProcurementSourcingService(
    prisma as never,
    tenantContext as never,
    audit as never,
    new SalesOrderDemandSourcingService(prisma as never, tenantContext as never, audit as never),
  );
  return { service, prisma, tx, audit, createGroup, createInquiry, createOperation };
}

function command(over: Record<string, unknown> = {}, supplierCompanyId = SUPPLIER_ID) {
  return {
    selections: [{ supplierCompanyId, rfqLineIds: [LINE_ID] }],
    responsibleUser: 'Buyer',
    deadlineAt: '2026-07-20T00:00:00.000Z',
    notes: 'Quote exact item',
    ...over,
  };
}

/** Nothing may be written when a request is refused. */
function expectNothingWritten(h: ReturnType<typeof createHarness>) {
  expect(h.createOperation).not.toHaveBeenCalled();
  expect(h.createGroup).not.toHaveBeenCalled();
  expect(h.createInquiry).not.toHaveBeenCalled();
}

describe('which suppliers an RFQ can be routed to', () => {
  it('lists the catalog-linked suppliers of this tenant with the criteria that put them there', async () => {
    const { service, tx } = createHarness();

    const result = await service.getEligibleSuppliers(RFQ_ID, actor());

    expect(result.readiness).toBe('ready');
    expect(result.activeCycle).toBeNull();
    expect(result.lines[0]!.candidates[0]).toMatchObject({
      supplierCompanyId: SUPPLIER_ID,
      criteria: ['SUPPLIER_PRODUCT_LINK', 'PREFERRED_LINK', 'CURRENT_PRICE'],
      moq: 10,
      qtyMultiple: 5,
      leadTimeDays: 14,
      lastKnownPrice: 12.5,
      currency: 'USD',
    });
    expect(tx.salesRfq.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: RFQ_ID, tenantId: TENANT_ID } }),
    );
    expect(tx.catalogSupplierProductLink.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          product: { tenantId: TENANT_ID, isActive: true },
          supplierCompany: expect.objectContaining({ tenantId: TENANT_ID, isActive: true }),
        }),
      }),
    );
  });

  it('names only the criteria a link actually has', async () => {
    const { service, tx } = createHarness();
    tx.catalogSupplierProductLink.findMany.mockResolvedValue([
      supplierLink({ preferredFlag: false, lastKnownPrice: null, moq: null }),
    ]);

    const [candidate] = (await service.getEligibleSuppliers(RFQ_ID, actor())).lines[0]!.candidates;

    expect(candidate).toMatchObject({ criteria: ['SUPPLIER_PRODUCT_LINK'], moq: null, lastKnownPrice: null });
  });

  it('puts the preferred supplier first', async () => {
    const { service, tx } = createHarness();
    tx.catalogSupplierProductLink.findMany.mockResolvedValue([
      supplierLink({ id: 'link-a', supplierCompanyId: OTHER_SUPPLIER_ID, preferredFlag: false, supplierCompany: { id: OTHER_SUPPLIER_ID, displayName: 'AAA First Alphabetically' } }),
      supplierLink(),
    ]);

    const candidates = (await service.getEligibleSuppliers(RFQ_ID, actor())).lines[0]!.candidates;

    expect(candidates.map((candidate) => candidate.supplierCompanyId)).toEqual([SUPPLIER_ID, OTHER_SUPPLIER_ID]);
  });

  it('never offers a party to the RFQ as its own supplier', async () => {
    const { service, tx } = createHarness();
    tx.salesRfq.findFirst.mockResolvedValue(rfqRow({ requesterCompanyId: SUPPLIER_ID }));

    const result = await service.getEligibleSuppliers(RFQ_ID, actor());

    expect(result.lines[0]!.candidates).toEqual([]);
  });

  it('returns the active sourcing cycle with the lines that were left out of it', async () => {
    const { service, tx } = createHarness();
    const excluded = { rfqLineId: LINE_ID_2, requestedText: 'Client will source this item independently', reason: 'Client asked us not to source this line' };
    tx.salesRfq.findFirst.mockResolvedValue(twoLineRfq({ requestedText: excluded.requestedText, quantity: new Prisma.Decimal(0), uomCode: '' }));
    tx.procSupplierInquiry.findMany.mockResolvedValueOnce([activeInquiryRow()]);
    tx.procDemandGroup.findUnique.mockResolvedValueOnce({ excludedRfqLinesJson: [excluded] });

    const result = await service.getEligibleSuppliers(RFQ_ID, actor());

    expect(result.activeCycle).toEqual({
      demandGroupId: DEMAND_GROUP_ID,
      excludedLines: [excluded],
      inquiries: [
        {
          inquiryId: activeInquiryRow().id,
          inquiryNo: 'INQ-2026-EXISTING',
          supplierCompanyId: SUPPLIER_ID,
          supplierCompanyName: 'Eligible Supplier',
          linesCount: 1,
          status: 'draft',
        },
      ],
    });
    // The excluded line has no quantity, yet routing stays open and coverage counts only included lines.
    expect(result.readiness).toBe('ready');
    expect(result.catalogCoverage).toEqual({ linesWithCandidates: 1, totalLines: 1 });
  });

  it('can route an RFQ whose lines are not in the catalog at all', async () => {
    const { service, tx } = createHarness();
    tx.salesRfq.findFirst.mockResolvedValue(uncatalogedRfq());
    tx.catalogSupplierProductLink.findMany.mockResolvedValue([]);

    const result = await service.getEligibleSuppliers(RFQ_ID, actor());

    // The line still reports what the catalog could not do for it, but that is advice, not a veto.
    expect(result.lines[0]!.blockers).toEqual(['PRODUCT_UNRESOLVED']);
    expect(result.catalogCoverage).toEqual({ linesWithCandidates: 0, totalLines: 1 });
    expect(result.readiness).toBe('ready');
  });

  it.each([
    ['no quantity', { quantity: new Prisma.Decimal(0) }],
    ['no unit of measure', { uomCode: '  ' }],
  ])('blocks demand with %s, and refuses to create inquiries for it', async (_name, broken) => {
    const harness = createHarness();
    harness.tx.salesRfq.findFirst.mockResolvedValue(rfqRow({ lines: [{ ...rfqRow().lines[0]!, ...broken }] }));

    const result = await harness.service.getEligibleSuppliers(RFQ_ID, actor());
    expect(result.lines[0]!.blockers).toContain('INVALID_DEMAND');
    expect(result.readiness).toBe('blocked');

    await expect(
      harness.service.createInquiries(RFQ_ID, command(), actor(), 'invalid-demand'),
    ).rejects.toMatchObject({ status: 409, response: { code: 'RFQ_SOURCING_BLOCKED', rfqLineIds: [LINE_ID] } });
    expectNothingWritten(harness);
  });

  it('refuses a cancelled RFQ', async () => {
    const { service, tx } = createHarness();
    tx.salesRfq.findFirst.mockResolvedValue(rfqRow({ status: 'cancelled' }));

    await expect(service.getEligibleSuppliers(RFQ_ID, actor())).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('suggestions for the buyer', () => {
  it('proposes the supplier the request names, for every routable line', async () => {
    const { service, tx } = createHarness();
    tx.salesRfq.findFirst.mockResolvedValue(
      uncatalogedRfq({ notes: 'Email 04.09.2026 from supply@belmont.example - Maria Logistics asked if Pelton requests are allowed; 8 Pelton cutter positions.' }),
    );
    tx.catalogSupplierProductLink.findMany.mockResolvedValue([]);
    tx.crmCompany.findMany.mockResolvedValue([PELTON, { id: SUPPLIER_ID, displayName: 'Unrelated Supplier', aliases: [] }]);

    const result = await service.getEligibleSuppliers(RFQ_ID, actor());

    expect(result.suggestions).toEqual([
      { supplierCompanyId: OTHER_SUPPLIER_ID, supplierCompanyName: 'Pelton', reason: 'NAMED_IN_REQUEST', rfqLineIds: [LINE_ID], matchedTerm: 'Pelton' },
    ]);
  });

  it('proposes the named supplier only for lines that can be asked for', async () => {
    const { service, tx } = createHarness();
    const row = uncatalogedRfq({ notes: 'Pelton parts' });
    tx.salesRfq.findFirst.mockResolvedValue({ ...row, lines: [...row.lines, { ...row.lines[0]!, id: LINE_ID_2, lineNo: 2, quantity: new Prisma.Decimal(0) }] });
    tx.catalogSupplierProductLink.findMany.mockResolvedValue([]);
    tx.crmCompany.findMany.mockResolvedValue([PELTON]);

    const result = await service.getEligibleSuppliers(RFQ_ID, actor());

    expect(result.suggestions).toEqual([expect.objectContaining({ reason: 'NAMED_IN_REQUEST', rfqLineIds: [LINE_ID] })]);
  });

  it('keeps one entry for a supplier named in the request and linked in the catalog, with the stronger catalog reason', async () => {
    const { service, tx } = createHarness();
    tx.salesRfq.findFirst.mockResolvedValue(rfqRow({ notes: 'Eligible Supplier already quoted this last year' }));
    tx.crmCompany.findMany.mockResolvedValue([{ id: SUPPLIER_ID, displayName: 'Eligible Supplier', aliases: [] }]);

    const result = await service.getEligibleSuppliers(RFQ_ID, actor());

    expect(result.suggestions).toHaveLength(1);
    expect(result.suggestions[0]).toMatchObject({ supplierCompanyId: SUPPLIER_ID, reason: 'CATALOG_LINK', rfqLineIds: [LINE_ID] });
  });

  it('never proposes a company the RFQ came from', async () => {
    const { service, tx } = createHarness();
    tx.salesRfq.findFirst.mockResolvedValue(uncatalogedRfq({ requesterCompanyId: OTHER_SUPPLIER_ID, notes: 'Pelton parts, as usual' }));
    tx.catalogSupplierProductLink.findMany.mockResolvedValue([]);
    tx.crmCompany.findMany.mockResolvedValue([PELTON]);

    expect((await service.getEligibleSuppliers(RFQ_ID, actor())).suggestions).toEqual([]);
  });

  it('does not pay for suggestions when creating inquiries', async () => {
    const { service, tx } = createHarness();

    await service.createInquiries(RFQ_ID, command(), actor(), 'no-suggestion-query');

    // Any company lookup inside the transaction resolves a named supplier by id, never the tenant-wide suggestion scan.
    for (const [args] of tx.crmCompany.findMany.mock.calls as Array<[{ where?: { id?: unknown } }]>) {
      expect(args?.where?.id).toBeDefined();
    }
  });
});

describe('creating supplier inquiries from an RFQ', () => {
  it('writes demand, operation, inquiry and line snapshots in one transaction, and audits it', async () => {
    const { service, prisma, tx, audit, createGroup, createInquiry } = createHarness();

    const result = await service.createInquiries(RFQ_ID, command(), actor(), 'routing-command-1');

    expect(result.inquiries).toHaveLength(1);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(createInquiry).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT_ID,
        supplierCompanyId: SUPPLIER_ID,
        sourceRfqId: RFQ_ID,
        linesCount: 1,
        status: 'draft',
        lines: {
          create: [
            expect.objectContaining({
              tenantId: TENANT_ID,
              sourceRfqLineId: LINE_ID,
              productId: PRODUCT_ID,
              quantity: new Prisma.Decimal(25),
              supplierProductLinkId: LINK_ID,
              supplierProductCode: 'SUP-DRILL-1',
              moq: new Prisma.Decimal(10),
              qtyMultiple: new Prisma.Decimal(5),
              lastKnownPrice: new Prisma.Decimal('12.50'),
              currency: 'USD',
            }),
          ],
        },
      }),
    });
    expect(createGroup).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ baseCurrency: 'ILS' }) }),
    );
    expect(audit.recordEventDurably).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'procurement.sourcing_inquiries_created', entityId: RFQ_ID }),
      expect.any(String),
      tx,
    );
    expect(audit.rememberEvent).toHaveBeenCalledTimes(1);
  });

  it('keeps catalog evidence when the link exists and the buyer agrees with it', async () => {
    const { service, createInquiry } = createHarness();

    await service.createInquiries(RFQ_ID, command(), actor(), 'catalog-path');

    const written = createInquiry.mock.calls[0]![0].data;
    expect(written.selectionCriteriaJson[0]).toMatchObject({ supplierProductLinkId: LINK_ID });
    expect(written.selectionCriteriaJson[0].criteria).not.toContain('OPERATOR_ASSIGNED');
    expect(written.lines.create[0].supplierProductCode).toBe('SUP-DRILL-1');
  });

  it('accepts the canonical deterministic UUIDs used by seeded records', async () => {
    const { service, tx } = createHarness();
    tx.salesRfq.findFirst.mockResolvedValue(
      rfqRow({ id: DETERMINISTIC_RFQ_ID, lines: rfqRow().lines.map((line) => ({ ...line, id: DETERMINISTIC_LINE_ID })) }),
    );
    tx.catalogSupplierProductLink.findMany.mockResolvedValue([
      supplierLink({ supplierCompanyId: DETERMINISTIC_SUPPLIER_ID, supplierCompany: { id: DETERMINISTIC_SUPPLIER_ID, displayName: 'Seeded Supplier' } }),
    ]);

    const result = await service.createInquiries(
      DETERMINISTIC_RFQ_ID,
      command({ selections: [{ supplierCompanyId: DETERMINISTIC_SUPPLIER_ID, rfqLineIds: [DETERMINISTIC_LINE_ID] }] }),
      actor(),
      'seeded-routing-command',
    );

    expect(result.inquiries).toHaveLength(1);
  });

  describe('request checks', () => {
    it('requires an idempotency key of at most 160 characters', async () => {
      const harness = createHarness();

      await expect(harness.service.createInquiries(RFQ_ID, command(), actor())).rejects.toMatchObject({
        response: { code: 'IDEMPOTENCY_KEY_REQUIRED' },
      });
      await expect(
        harness.service.createInquiries(RFQ_ID, command(), actor(), 'k'.repeat(161)),
      ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_INVALID' } });
      expectNothingWritten(harness);
    });

    it('refuses an actor from another tenant', async () => {
      const harness = createHarness();

      await expect(
        harness.service.createInquiries(RFQ_ID, command(), { ...actor(), tenantId: 'other-tenant' }, 'key'),
      ).rejects.toMatchObject({ status: 403 });
      expectNothingWritten(harness);
    });

    it('refuses a company that is neither linked in the catalog nor an active supplier', async () => {
      const harness = createHarness();

      await expect(
        harness.service.createInquiries(RFQ_ID, command({}, OTHER_SUPPLIER_ID), actor(), 'unknown-supplier'),
      ).rejects.toMatchObject({ status: 409, response: { code: 'SUPPLIER_NOT_ELIGIBLE' } });
      expectNothingWritten(harness);
    });

    it('refuses canonical RFQ lines that no supplier was asked about', async () => {
      const harness = createHarness();
      harness.tx.salesRfq.findFirst.mockResolvedValueOnce(twoLineRfq());

      await expect(
        harness.service.createInquiries(RFQ_ID, command(), actor(), 'routing-with-gap'),
      ).rejects.toMatchObject({ status: 400, response: { code: 'RFQ_LINES_UNCOVERED', rfqLineIds: [LINE_ID_2] } });
      expectNothingWritten(harness);
    });

    it('refuses a different-key retry while the RFQ already has an active sourcing cycle', async () => {
      const harness = createHarness();
      harness.tx.procSupplierInquiry.findMany.mockResolvedValueOnce([activeInquiryRow()]);

      await expect(
        harness.service.createInquiries(RFQ_ID, command(), actor(), 'different-routing-command'),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'RFQ_ALREADY_ROUTED', demandGroupId: DEMAND_GROUP_ID },
      });
      expectNothingWritten(harness);
    });

    it.each([
      ['a duplicate supplier', { selections: [{ supplierCompanyId: SUPPLIER_ID, rfqLineIds: [LINE_ID] }, { supplierCompanyId: SUPPLIER_ID, rfqLineIds: [LINE_ID] }] }, /Duplicate supplier selection/],
      ['a supplier with no lines', { selections: [{ supplierCompanyId: SUPPLIER_ID, rfqLineIds: [] }] }, /at least one RFQ line/],
      ['a line that is not on this RFQ', { selections: [{ supplierCompanyId: SUPPLIER_ID, rfqLineIds: [LINE_ID, UNKNOWN_LINE_ID] }] }, /does not belong to this RFQ/],
      ['an invalid deadline', { deadlineAt: 'next tuesday' }, /deadlineAt must be a valid date/],
    ])('refuses %s', async (_name, patch, expected) => {
      const harness = createHarness();

      await expect(
        harness.service.createInquiries(RFQ_ID, command(patch), actor(), 'invalid-request'),
      ).rejects.toThrow(expected);
      expectNothingWritten(harness);
    });
  });

  describe('lines the buyer leaves out', () => {
    const reason = 'Client asked us not to source this line';

    it('stores the omitted line as an audited snapshot and sources only the included one, leaving the RFQ untouched', async () => {
      const { service, tx, createGroup, createInquiry, audit } = createHarness();
      const sourceRfq = twoLineRfq({ requestedText: 'Client will source this item independently', quantity: new Prisma.Decimal(0), uomCode: '' });
      const linesBefore = sourceRfq.lines.map((line) => ({ ...line }));
      tx.salesRfq.findFirst.mockResolvedValue(sourceRfq);
      const snapshot = { rfqLineId: LINE_ID_2, requestedText: 'Client will source this item independently', reason };

      const created = await service.createInquiries(
        RFQ_ID,
        command({ excludedLines: [{ rfqLineId: LINE_ID_2, reason }] }),
        actor(),
        'excluded-line',
      );

      expect(created.excludedLines).toEqual([snapshot]);
      const group = createGroup.mock.calls[0]![0].data;
      expect(group.excludedRfqLinesJson).toEqual([snapshot]);
      expect(group.items.create).toEqual([expect.objectContaining({ sourceId: LINE_ID })]);
      expect(createInquiry.mock.calls[0]![0].data.lines.create).toEqual([
        expect.objectContaining({ sourceRfqLineId: LINE_ID, quantity: new Prisma.Decimal(25) }),
      ]);
      expect(audit.recordEventDurably.mock.calls[0]![0].detail).toMatchObject({ excludedLines: [snapshot] });
      expect(sourceRfq.lines).toEqual(linesBefore);
    });

    it.each([
      ['an unknown RFQ line', { excludedLines: [{ rfqLineId: UNKNOWN_LINE_ID, reason: 'Not requested' }] }, /does not belong to this RFQ/],
      ['the same line twice', { excludedLines: [{ rfqLineId: LINE_ID_2, reason: 'Not requested' }, { rfqLineId: LINE_ID_2, reason: 'Duplicate' }] }, /Duplicate excluded RFQ line/],
      ['a line that is also selected', { excludedLines: [{ rfqLineId: LINE_ID, reason: 'Not requested' }] }, /cannot be selected and excluded/],
      ['a line with no reason', { excludedLines: [{ rfqLineId: LINE_ID_2, reason: '   ' }] }, /requires a reason/],
    ])('refuses %s', async (_name, patch, expected) => {
      const harness = createHarness();
      harness.tx.salesRfq.findFirst.mockResolvedValue(twoLineRfq());

      await expect(
        harness.service.createInquiries(RFQ_ID, command(patch), actor(), 'invalid-exclusion'),
      ).rejects.toThrow(expected);
      expectNothingWritten(harness);
    });

    it('refuses a cycle with no included RFQ lines', async () => {
      const harness = createHarness();
      harness.tx.salesRfq.findFirst.mockResolvedValue(twoLineRfq());

      await expect(
        harness.service.createInquiries(
          RFQ_ID,
          {
            selections: [{ supplierCompanyId: SUPPLIER_ID, rfqLineIds: [OTHER_SUPPLIER_ID] }],
            excludedLines: [
              { rfqLineId: LINE_ID, reason: 'Not sourcing' },
              { rfqLineId: LINE_ID_2, reason: 'Also not sourcing' },
            ],
          },
          actor(),
          'no-included-lines',
        ),
      ).rejects.toMatchObject({ status: 400, response: { code: 'RFQ_NO_INCLUDED_LINES' } });
      expectNothingWritten(harness);
    });

    it('truncates a long reason to 500 characters without splitting a Unicode character', async () => {
      const { service, tx, createGroup } = createHarness();
      tx.salesRfq.findFirst.mockResolvedValue(twoLineRfq());

      await service.createInquiries(
        RFQ_ID,
        command({ excludedLines: [{ rfqLineId: LINE_ID_2, reason: '😀'.repeat(501) }] }),
        actor(),
        'truncated-reason',
      );

      const saved = createGroup.mock.calls[0]![0].data.excludedRfqLinesJson[0].reason as string;
      expect(Array.from(saved)).toHaveLength(500);
      expect(saved).toBe('😀'.repeat(500));
    });
  });

  describe('a supplier the buyer names', () => {
    it('is asked for the line with no catalog data invented for it', async () => {
      const { service, tx, createInquiry } = createHarness();
      tx.salesRfq.findFirst.mockResolvedValue(uncatalogedRfq());
      tx.catalogSupplierProductLink.findMany.mockResolvedValue([]);
      tx.crmCompany.findMany.mockResolvedValue([PELTON]);

      const result = await service.createInquiries(RFQ_ID, command({}, OTHER_SUPPLIER_ID), actor(), 'named-supplier');

      expect(result.inquiries[0]).toMatchObject({ supplierCompanyId: OTHER_SUPPLIER_ID, linesCount: 1, status: 'draft' });
      const written = createInquiry.mock.calls[0]![0].data;
      expect(written.supplierCompanyName).toBe('Pelton');
      // Why this supplier got this line is recorded, not guessed at later.
      expect(written.selectionCriteriaJson).toEqual([
        { rfqLineId: LINE_ID, supplierProductLinkId: null, criteria: ['OPERATOR_ASSIGNED'] },
      ]);
      expect(written.lines.create[0]).toMatchObject({
        sourceRfqLineId: LINE_ID,
        productId: null,
        requestedText: 'FOPM004004M',
        supplierProductLinkId: null,
        supplierProductCode: null,
        moq: null,
        qtyMultiple: null,
        leadTimeDays: null,
        lastKnownPrice: null,
        currency: null,
        eligibilityCriteriaJson: ['OPERATOR_ASSIGNED'],
      });
    });

    it('is refused when it is one of the parties the RFQ came from', async () => {
      const harness = createHarness();
      harness.tx.salesRfq.findFirst.mockResolvedValue(uncatalogedRfq({ requesterCompanyId: OTHER_SUPPLIER_ID }));
      harness.tx.catalogSupplierProductLink.findMany.mockResolvedValue([]);
      // A genuine supplier, just also this RFQ's customer.
      harness.tx.crmCompany.findMany.mockResolvedValue([PELTON]);

      await expect(
        harness.service.createInquiries(RFQ_ID, command({}, OTHER_SUPPLIER_ID), actor(), 'self-dealing'),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'SUPPLIER_NOT_ELIGIBLE', message: expect.stringContaining('party to this RFQ') },
      });
      expectNothingWritten(harness);
    });
  });

  describe('repeating a request', () => {
    it('answers the same key and request with the first result and writes nothing twice', async () => {
      const { service, createGroup, createInquiry, audit } = createHarness();
      const body = command({ excludedLines: [] });
      const first = await service.createInquiries(RFQ_ID, body, actor(), 'routing-command-1');

      const replay = await service.createInquiries(RFQ_ID, body, actor(), 'routing-command-1');

      expect(replay).toEqual(first);
      expect(createGroup).toHaveBeenCalledTimes(1);
      expect(createInquiry).toHaveBeenCalledTimes(1);
      expect(audit.recordEventDurably).toHaveBeenCalledTimes(1);
    });

    it('keeps the exclusions in the replayed result', async () => {
      const { service, tx } = createHarness();
      tx.salesRfq.findFirst.mockResolvedValue(twoLineRfq());
      const body = command({ excludedLines: [{ rfqLineId: LINE_ID_2, reason: 'Buyer decision A' }] });
      const first = await service.createInquiries(RFQ_ID, body, actor(), 'exclusion-idempotency');

      const replay = await service.createInquiries(RFQ_ID, body, actor(), 'exclusion-idempotency');

      expect(replay).toEqual(first);
      expect(replay.excludedLines).toEqual([{ rfqLineId: LINE_ID_2, requestedText: 'Canonical drill', reason: 'Buyer decision A' }]);
    });

    it('treats a request without exclusions and one with an empty list as the same request', async () => {
      const { service, createGroup } = createHarness();
      await service.createInquiries(RFQ_ID, command(), actor(), 'legacy-fingerprint');

      const replay = await service.createInquiries(RFQ_ID, command({ excludedLines: [] }), actor(), 'legacy-fingerprint');

      expect(replay.inquiries).toHaveLength(1);
      expect(createGroup).toHaveBeenCalledTimes(1);
    });

    it('keeps replaying a request stored before exclusions existed', async () => {
      const harness = createHarness();
      const body = command();
      const legacyHash = sourcingHash(
        stableStringify({
          rfqId: RFQ_ID,
          selections: body.selections,
          responsibleUser: body.responsibleUser,
          deadlineAt: body.deadlineAt,
          notes: body.notes,
        }),
      );
      const stored = { operationId: 'op-legacy', demandGroupId: DEMAND_GROUP_ID, inquiries: [] as unknown[] };
      harness.tx.procSourcingOperation.findUnique.mockResolvedValue({ id: 'op-legacy', requestHash: legacyHash, responseJson: stored });

      const replay = await harness.service.createInquiries(RFQ_ID, body, actor(), 'stored-before-exclusions');

      expect(replay).toEqual({ ...stored, excludedLines: [] });
      expectNothingWritten(harness);
    });

    it('treats the same selection in another order as the same request', async () => {
      const { service, tx, createGroup } = createHarness();
      tx.salesRfq.findFirst.mockResolvedValue(twoLineRfq());
      tx.catalogSupplierProductLink.findMany.mockResolvedValue([supplierLink()]);
      const selection = (lineIds: string[]) => command({ selections: [{ supplierCompanyId: SUPPLIER_ID, rfqLineIds: lineIds }] });
      await service.createInquiries(RFQ_ID, selection([LINE_ID, LINE_ID_2]), actor(), 'order-insensitive');

      await service.createInquiries(RFQ_ID, selection([LINE_ID_2, LINE_ID]), actor(), 'order-insensitive');

      expect(createGroup).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['a changed note', false, {}, { notes: 'Different request' }],
      ['a changed exclusion reason', true, { excludedLines: [{ rfqLineId: LINE_ID_2, reason: 'Buyer decision A' }] }, { excludedLines: [{ rfqLineId: LINE_ID_2, reason: 'Buyer decision B' }] }],
    ])('refuses the same key with %s', async (_name, twoLines, firstPatch, changedPatch) => {
      const { service, tx, createGroup, createInquiry } = createHarness();
      if (twoLines) tx.salesRfq.findFirst.mockResolvedValue(twoLineRfq());
      await service.createInquiries(RFQ_ID, command(firstPatch), actor(), 'one-key');

      await expect(
        service.createInquiries(RFQ_ID, command({ ...firstPatch, ...changedPatch }), actor(), 'one-key'),
      ).rejects.toMatchObject({ status: 409, response: { code: 'IDEMPOTENCY_CONFLICT' } });
      expect(createGroup).toHaveBeenCalledTimes(1);
      expect(createInquiry).toHaveBeenCalledTimes(1);
    });
  });

  describe('when the database cannot serialize the transaction', () => {
    const conflict = () => Object.assign(new Error('serialization conflict'), { code: 'P2034' });

    it('retries the whole transaction and then answers with the exact stored result', async () => {
      const { service, prisma, tx, createGroup, createInquiry, audit } = createHarness();
      let attempt = 0;
      prisma.$transaction.mockImplementation(async (callback: (client: typeof tx) => unknown) => {
        attempt += 1;
        const result = await callback(tx);
        if (attempt === 1) throw conflict();
        return result;
      });

      const result = await service.createInquiries(RFQ_ID, command(), actor(), 'retry-routing-command');

      expect(result.demandGroupId).toBe(DEMAND_GROUP_ID);
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
      expect(createGroup).toHaveBeenCalledTimes(1);
      expect(createInquiry).toHaveBeenCalledTimes(1);
      expect(audit.recordEventDurably).toHaveBeenCalledTimes(1);
      expect(audit.rememberEvent).not.toHaveBeenCalled();
    });

    it('gives up after three attempts and reports the conflict', async () => {
      const { service, prisma } = createHarness();
      const error = conflict();
      prisma.$transaction.mockRejectedValue(error);

      await expect(service.createInquiries(RFQ_ID, command(), actor(), 'retry-exhausted')).rejects.toBe(error);
      expect(prisma.$transaction).toHaveBeenCalledTimes(3);
    });

    it('does not retry any other failure', async () => {
      const { service, prisma } = createHarness();
      const error = Object.assign(new Error('unique violation'), { code: 'P2002' });
      prisma.$transaction.mockRejectedValue(error);

      await expect(service.createInquiries(RFQ_ID, command(), actor(), 'no-retry')).rejects.toBe(error);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });
  });

  it('does not remember the audit event when the durable audit write fails', async () => {
    const { service, audit } = createHarness();
    audit.recordEventDurably.mockRejectedValueOnce(new Error('audit unavailable'));

    await expect(service.createInquiries(RFQ_ID, command(), actor(), 'audit-failure')).rejects.toThrow('audit unavailable');
    expect(audit.rememberEvent).not.toHaveBeenCalled();
  });
});

import 'reflect-metadata';
import { PATH_METADATA, GUARDS_METADATA } from '@nestjs/common/constants';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { QuotationsController } from './quotations.controller';
import { RfqsController } from '../rfqs/rfqs.controller';
import { OperationalApiController } from '../public-api/operational-api.controller';
import { QuotationsService } from './quotations.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { TenantContextService } from '../common/tenant-context.service';
import type { AuthUser } from '../auth/auth.types';

const RFQ_ID = 'opaque-rfq';
const RFQ_NO = 'RFQ-2026-0042';

const actor: AuthUser = {
  id: 'sales',
  tenantId: 'tenant-a',
  login: 'sales',
  displayName: 'Sales',
  roles: [],
  permissions: ['quotation.manage', 'quotation.read', 'rfq.read'],
};
const pricingActor: AuthUser = {
  ...actor,
  id: 'pricing-user',
  permissions: [
    ...actor.permissions,
    'pricing.cost.read',
    'pricing.margin.read',
    'pricing.supplier_terms.read',
  ],
};
const unlinked = {
  requesterCompanyName: 'Customer',
  requesterCompanyId: 'customer-a',
  currencyCode: 'USD',
  lines: [{ requestedText: 'Widget', quantity: 2 }],
};
const linked = { ...unlinked, linkedRfqId: RFQ_ID };

/** A saved RFQ row, in the shape the RFQ service reloads from the database. */
function rfqRow(overrides: Record<string, unknown> = {}) {
  return {
    id: RFQ_ID,
    tenantId: 'tenant-a',
    rfqNo: RFQ_NO,
    status: 'under_review',
    requesterCompanyId: 'customer-a',
    requesterContactId: null,
    requesterCompanyName: 'Customer',
    requesterContactName: 'Buyer',
    responsibleUserName: 'Sales',
    assignedPurchaserName: null,
    receivedAt: new Date('2026-03-31T08:20:00Z'),
    targetResponseAt: null,
    incotermCode: null,
    incotermPlace: null,
    dealerCompanyName: 'Customer',
    endCustomerCompanyName: 'Customer',
    sourceThreadId: null,
    notes: 'Saved notes',
    nextAction: 'Saved action',
    participantsJson: null,
    participantsVersion: 0,
    piiRevision: 0,
    linkedQuotationsJson: null,
    timelineJson: null,
    sourceThread: null,
    lines: [
      {
        id: 'rfq-line-1',
        lineNo: 1,
        requestedText: 'Widget',
        productId: null,
        productName: null,
        quantity: 2,
        uomCode: 'pcs',
        targetPrice: null,
        requestedDueDate: null,
      },
    ],
    ...overrides,
  };
}

/**
 * Real quotation and RFQ services and controllers, sharing one prisma double.
 * Nothing is connected once the saved RFQ has been loaded; `enablePersistence`
 * turns the database double on for the tests about transactions.
 */
async function setup(rfq: Record<string, unknown> = {}) {
  const rfqRows = [rfqRow(rfq)];
  const prisma: any = {
    connectionEnabled: false,
    catalogProduct: { findFirst: jest.fn().mockResolvedValue(null) },
    captureRecord: { findMany: jest.fn().mockResolvedValue([]) },
    salesRfq: {
      findMany: jest.fn(async ({ where }: any) =>
        rfqRows.filter((row) => row.tenantId === where.tenantId),
      ),
    },
    salesQuotation: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const handoffs = { createHandoff: jest.fn().mockResolvedValue(null) };
  const context = new TenantContextService({
    selectedTenantId: 'tenant-a',
  } as never);
  const rfqs = new RfqsService(
    {} as never,
    prisma,
    audit as never,
    {} as never,
    context as never,
    handoffs as never,
  );
  const quotations = new QuotationsService(
    rfqs,
    prisma,
    {} as never,
    audit as never,
    {
      getMarginForPrice: () => ({ marginPct: 0, belowMinMargin: false }),
      getMinimumMarginPct: () => 10,
      getPricingForLine: jest.fn().mockResolvedValue({
        sellingPrice: 0,
        marginPct: 0,
        belowMinMargin: false,
        appliedRule: null,
      }),
    } as never,
    { createAlert: jest.fn(), resolveByEntity: jest.fn() } as never,
    context as never,
    handoffs as never,
    { getRateForDate: jest.fn().mockResolvedValue('1') } as never,
    {
      list: jest.fn().mockResolvedValue([]),
      getDefaultForCountry: jest.fn().mockResolvedValue(null),
    } as never,
  );
  const loadTenant = async () => {
    prisma.connectionEnabled = true;
    await Promise.all([rfqs.reloadFromDb(), quotations.reloadFromDb()]);
    prisma.connectionEnabled = false;
  };
  await loadTenant();
  const internal = new QuotationsController(
    quotations,
    {} as never,
    {} as never,
  );
  const rfqController = new RfqsController(rfqs, {} as never);
  const idempotency = {
    run: jest.fn(async (_input: unknown, fn: () => Promise<any>) => ({
      response: await fn(),
      replayed: false,
    })),
  };
  const publicController = new OperationalApiController(
    {} as never,
    quotations,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    idempotency as never,
  );
  return {
    prisma,
    audit,
    handoffs,
    context,
    rfqs,
    quotations,
    internal,
    rfqController,
    publicController,
    idempotency,
    loadTenant,
    rfqRows,
    // A copy: the workspace is the live cached record, and a test compares
    // what it saw earlier with what is there later.
    rfqView: async () => structuredClone(await rfqs.getRfqWorkspace(RFQ_ID)),
  };
}

/** A transaction double stages both aggregates and publishes only successful commits. */
function enablePersistence(s: Awaited<ReturnType<typeof setup>>) {
  const stored = {
    rfq: {
      id: RFQ_ID,
      tenantId: 'tenant-a',
      rfqNo: RFQ_NO,
      status: 'under_review',
      requesterCompanyId: 'customer-a' as string | null,
      notes: 'independently saved notes',
      nextAction: 'independently saved action',
      linkedQuotationsJson: null as any,
      timelineJson: null as any,
    },
    quotations: [] as any[],
  };
  const failures = {
    rfqWrite: false,
    quotationWrite: false,
    missingRfq: false,
  };
  s.prisma.connectionEnabled = true;
  s.prisma.tenant = {
    findUnique: jest.fn().mockResolvedValue({ country: null }),
  };
  s.prisma.crmCompany = {
    findFirst: jest.fn().mockResolvedValue({
      id: 'customer-a',
      countryCode: null,
      vatRuleId: null,
    }),
  };
  const updateRfq =
    (target: typeof stored.rfq) =>
    async ({ where, data }: any) => {
      if (where.id !== target.id || where.tenantId !== target.tenantId)
        return { count: 0 };
      if (failures.rfqWrite) throw new Error('RFQ write failed');
      Object.assign(target, structuredClone(data));
      return { count: 1 };
    };
  s.prisma.salesRfq.updateMany = jest.fn(updateRfq(stored.rfq));
  s.prisma.$transaction = jest.fn(
    async (operation: (tx: any) => Promise<unknown>) => {
      const rfq = structuredClone(stored.rfq);
      const quotations = structuredClone(stored.quotations);
      const tx = {
        $queryRaw: jest.fn(async () =>
          failures.missingRfq ? [] : [{ id: rfq.id }],
        ),
        salesRfq: {
          findFirst: jest.fn(async ({ where }: any) =>
            !failures.missingRfq &&
            where.id === rfq.id &&
            where.tenantId === rfq.tenantId
              ? structuredClone(rfq)
              : null,
          ),
          updateMany: jest.fn(updateRfq(rfq)),
        },
        salesQuotation: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn(async ({ data }: any) => {
            quotations.push(structuredClone(data));
            if (failures.quotationWrite)
              throw new Error('Quotation write failed');
            return data;
          }),
        },
      };
      const result = await operation(tx);
      Object.assign(stored.rfq, rfq);
      stored.quotations = quotations;
      return result;
    },
  );
  return { stored, failures };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Holds the RFQ conversion at its first read, so a second caller joins it in flight. */
function holdConversionAtRfqRead(s: Awaited<ReturnType<typeof setup>>) {
  const started = deferred();
  const release = deferred();
  const getWorkspace = s.rfqs.getRfqWorkspace.bind(s.rfqs);
  jest.spyOn(s.rfqs, 'getRfqWorkspace').mockImplementationOnce(async (id) => {
    started.resolve();
    await release.promise;
    return getWorkspace(id);
  });
  return { started, release };
}

describe('quotation detail routes', () => {
  it.each([
    ['quotation', QuotationsController, 'getQuotation', 'quotation.read'],
    ['RFQ', RfqsController, 'getRfq', 'rfq.read'],
  ] as const)(
    '%s detail is GET :id behind authentication and its read permission',
    (_label, controller, name, permission) => {
      const handler = (controller.prototype as any)[name];

      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(':id');
      expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual([
        permission,
      ]);
      expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toEqual([
        AuthGuard,
        PermissionsGuard,
      ]);
    },
  );

  it('quotation detail returns the caller workspace with cost hidden from a caller without the pricing permission', async () => {
    const s = await setup();
    const created = await s.quotations.createQuotation(unlinked, actor);

    const detail = await s.internal.getQuotation(created.quotation.id, actor);

    expect(detail).toEqual(
      await s.quotations.getQuotationWorkspace(created.quotation.id, actor),
    );
    expect(detail.currentRevision.lines[0]!.costPrice).toBeNull();
  });

  it('RFQ detail returns the RFQ workspace', async () => {
    const s = await setup();

    expect(await s.rfqController.getRfq(RFQ_ID, actor)).toEqual(
      await s.rfqView(),
    );
  });

  it('answers 404 for an id that does not exist in the tenant', async () => {
    const s = await setup();

    await expect(
      s.internal.getQuotation('foreign-quotation', actor),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      s.rfqController.getRfq('foreign-rfq', actor),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('linking a manual quotation to an RFQ', () => {
  it('takes the RFQ number from the RFQ, never from the caller, and leaves the RFQ workflow alone', async () => {
    const s = await setup();
    const before = await s.rfqView();

    const created = await s.quotations.createQuotation(
      {
        ...unlinked,
        linkedRfqId: ` ${RFQ_ID} `,
        linkedRfqNo: 'invented',
      } as never,
      actor,
    );

    expect(created.quotation).toMatchObject({
      linkedRfqId: RFQ_ID,
      linkedRfqNo: RFQ_NO,
    });
    expect(created.currentRevision.lines[0]!.unitPrice).toContain('0.00');
    expect(created.currentRevision.lines[0]).not.toHaveProperty(
      'pricingBasisSnapshot',
    );
    expect(created.timeline.some((entry) => entry.label.includes(RFQ_NO))).toBe(
      true,
    );
    const after = await s.rfqView();
    expect(after.rfq).toEqual(before.rfq);
    expect(after.linkedQuotations).toEqual([
      {
        id: created.quotation.id,
        quotationNo: created.quotation.quotationNo,
        status: 'draft',
        currentRevisionNo: 1,
      },
    ]);
    expect(after.timeline).toHaveLength(1);
  });

  it('leaves a quotation created without a link unlinked', async () => {
    const s = await setup();

    const created = await s.quotations.createQuotation(unlinked, actor);

    expect(created.quotation.linkedRfqId).toBeNull();
    expect(created.quotation.linkedRfqNo).toBeNull();
    expect((await s.rfqView()).linkedQuotations).toEqual([]);
  });

  it.each([null, '', '  ', 4, [RFQ_ID], {}])(
    'rejects the malformed link %p without side effects',
    async (linkedRfqId) => {
      const s = await setup();
      const before = await s.rfqView();

      await expect(
        s.quotations.createQuotation(
          { ...unlinked, linkedRfqId } as never,
          actor,
        ),
      ).rejects.toMatchObject({ status: 400 });

      expect(await s.quotations.listQuotations()).toEqual([]);
      expect(await s.rfqView()).toEqual(before);
      expect(s.audit.recordEvent).not.toHaveBeenCalled();
      expect(s.handoffs.createHandoff).not.toHaveBeenCalled();
    },
  );

  it.each(['converted', 'lost', 'closed', 'cancelled'])(
    'refuses an RFQ in the terminal status %s',
    async (status) => {
      const s = await setup({ status });

      await expect(
        s.quotations.createQuotation(linked, actor),
      ).rejects.toMatchObject({ status: 409 });

      expect(await s.quotations.listQuotations()).toEqual([]);
    },
  );

  it.each([
    ['an RFQ outside the tenant', {}, { linkedRfqId: 'foreign-rfq' }, 404],
    ['no customer on the request', {}, { requesterCompanyId: undefined }, 400],
    ['a different customer', {}, { requesterCompanyId: 'other' }, 400],
    ['an RFQ with no resolved customer', { requesterCompanyId: null }, {}, 409],
  ])('refuses %s', async (_label, rfq, request, status) => {
    const s = await setup(rfq);

    await expect(
      s.quotations.createQuotation({ ...linked, ...request } as never, actor),
    ).rejects.toMatchObject({ status });

    expect(await s.quotations.listQuotations()).toEqual([]);
  });

  it('refuses a link queued behind a status change that closes the RFQ', async () => {
    const s = await setup();

    const status = s.rfqs.updateStatus(RFQ_ID, { status: 'closed' }, actor);
    const rejected = expect(
      s.quotations.createQuotation(linked, actor),
    ).rejects.toMatchObject({ status: 409 });
    await Promise.all([status, rejected]);

    expect(await s.quotations.listQuotations()).toEqual([]);
  });
});

describe('quotation list filters', () => {
  async function threeQuotations() {
    const s = await setup();
    const notes = { notes: 'specialneedle' };
    await s.quotations.createQuotation({ ...unlinked, ...notes }, actor);
    const first = await s.quotations.createQuotation(
      { ...linked, ...notes },
      actor,
    );
    const second = await s.quotations.createQuotation(
      { ...linked, notes: 'SPECIALNEEDLE' },
      actor,
    );
    return { s, first, second };
  }

  it('internal list applies text, company, status and RFQ together, before paging', async () => {
    const { s, first } = await threeQuotations();

    const page = await s.internal.listQuotations(
      ' specialneedle ',
      'customer-a',
      'draft',
      undefined,
      '1',
      '1',
      ` ${RFQ_ID} `,
    );

    expect(page.items.map((item: { id: string }) => item.id)).toEqual([
      first.quotation.id,
    ]);
    expect(page.total).toBe(2);
  });

  it('public list applies the same filters, before paging', async () => {
    const { s, second } = await threeQuotations();

    const page = await s.publicController.listQuotations(
      'specialneedle',
      'customer-a',
      'draft',
      '1',
      '0',
      RFQ_ID,
    );

    expect(page.items.map((item: { id: string }) => item.id)).toEqual([
      second.quotation.id,
    ]);
  });

  it('finds nothing for an RFQ with no quotations, and finds one quotation by its number', async () => {
    const { s, first } = await threeQuotations();

    expect(
      await s.quotations.listQuotations(
        undefined,
        undefined,
        undefined,
        'foreign-rfq',
      ),
    ).toEqual([]);
    expect(
      await s.quotations.listQuotations(first.quotation.quotationNo),
    ).toHaveLength(1);
  });

  it.each(['', ' ', null, [RFQ_ID], 4])(
    'rejects the malformed RFQ filter %p',
    async (linkedRfqId) => {
      const s = await setup();

      await expect(
        s.quotations.listQuotations(
          undefined,
          undefined,
          undefined,
          linkedRfqId as never,
        ),
      ).rejects.toMatchObject({ status: 400 });
    },
  );
});

describe('public API quotation create', () => {
  it('refuses a line without an explicit price before reserving the idempotency key', async () => {
    const s = await setup();

    expect(() =>
      s.publicController.createQuotation(linked as never, actor, 'key'),
    ).toThrow(/explicit unitPrice/);

    expect(s.idempotency.run).not.toHaveBeenCalled();
  });

  it('keeps the explicit price and hashes the normalized RFQ link', async () => {
    const s = await setup();

    const created = await s.publicController.createQuotation(
      {
        ...unlinked,
        linkedRfqId: ` ${RFQ_ID} `,
        lines: [{ requestedText: 'Widget', quantity: 2, unitPrice: 12 }],
      } as never,
      actor,
      'priced-key',
    );

    expect(created.quotation).toMatchObject({
      linkedRfqId: RFQ_ID,
      linkedRfqNo: RFQ_NO,
    });
    expect(created.currentRevision.lines[0]!.unitPrice).toContain('12.00');
    expect(
      (s.idempotency.run.mock.calls[0]![0] as any).requestBody.linkedRfqId,
    ).toBe(RFQ_ID);
  });
});

describe('committing the quotation and its RFQ link together', () => {
  it('stores both links and the authoritative RFQ number without replacing RFQ metadata', async () => {
    const s = await setup();
    const { stored } = enablePersistence(s);
    stored.rfq.rfqNo = 'RFQ-authoritative';

    const created = await s.quotations.createQuotation(linked, actor);

    expect(stored.quotations).toHaveLength(1);
    expect(stored.quotations[0]).toMatchObject({
      linkedRfqId: RFQ_ID,
      linkedRfqNo: 'RFQ-authoritative',
    });
    expect(created.quotation.linkedRfqNo).toBe('RFQ-authoritative');
    expect(stored.rfq).toMatchObject({
      status: 'under_review',
      notes: 'independently saved notes',
      nextAction: 'independently saved action',
    });
    expect(stored.rfq.linkedQuotationsJson.map((item: any) => item.id)).toEqual(
      [created.quotation.id],
    );
    const cached = await s.rfqView();
    expect(cached.timeline).toEqual(stored.rfq.timelineJson);
    expect(cached.linkedQuotations).toEqual(stored.rfq.linkedQuotationsJson);
  });

  it.each(['rfqWrite', 'quotationWrite'] as const)(
    'a %s failure leaves storage and caches unchanged, with no audit or handoff',
    async (failure) => {
      const s = await setup();
      const { stored, failures } = enablePersistence(s);
      const cachedBefore = await s.rfqView();
      const storedBefore = structuredClone(stored);
      failures[failure] = true;

      await expect(s.quotations.createQuotation(linked, actor)).rejects.toThrow(
        'write failed',
      );

      expect(stored).toEqual(storedBefore);
      expect(await s.rfqView()).toEqual(cachedBefore);
      expect(await s.quotations.listQuotations()).toEqual([]);
      expect(s.audit.recordEvent).not.toHaveBeenCalled();
      expect(s.handoffs.createHandoff).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['terminal', 409],
    ['unresolved', 409],
    ['mismatched', 400],
    ['missing', 404],
  ] as const)(
    'rechecks a %s saved RFQ inside the transaction, trusting storage over the cache',
    async (change, status) => {
      const s = await setup();
      const { stored, failures } = enablePersistence(s);
      if (change === 'terminal') stored.rfq.status = 'closed';
      if (change === 'unresolved') stored.rfq.requesterCompanyId = null;
      if (change === 'mismatched')
        stored.rfq.requesterCompanyId = 'different-customer';
      if (change === 'missing') failures.missingRfq = true;
      const before = structuredClone(stored);
      const cachedBefore = await s.rfqView();

      await expect(
        s.quotations.createQuotation(linked, actor),
      ).rejects.toMatchObject({ status });

      expect(stored).toEqual(before);
      expect(await s.rfqView()).toEqual(cachedBefore);
      expect(await s.quotations.listQuotations()).toEqual([]);
      expect(s.audit.recordEvent).not.toHaveBeenCalled();
      expect(s.handoffs.createHandoff).not.toHaveBeenCalled();
    },
  );

  it('two manual links made at once both survive, with distinct quotation numbers', async () => {
    const s = await setup();
    const { stored } = enablePersistence(s);

    const [first, second] = await Promise.all([
      s.quotations.createQuotation(linked, actor),
      s.quotations.createQuotation(linked, actor),
    ]);

    expect(first.quotation.id).not.toBe(second.quotation.id);
    expect(first.quotation.quotationNo).not.toBe(second.quotation.quotationNo);
    expect(stored.quotations).toHaveLength(2);
    expect(stored.rfq.linkedQuotationsJson.map((item: any) => item.id)).toEqual(
      [second.quotation.id, first.quotation.id],
    );
    const cached = await s.rfqView();
    expect(cached.linkedQuotations).toEqual(stored.rfq.linkedQuotationsJson);
    expect(stored.rfq.status).toBe('under_review');
    expect(cached.rfq.status).toBe('under_review');
  });

  it('publishes neither cache before commit, and later RFQ writes wait without losing the link', async () => {
    const s = await setup();
    const { stored } = enablePersistence(s);
    const started = deferred();
    const commit = deferred();
    const transaction = s.prisma.$transaction.getMockImplementation();
    s.prisma.$transaction.mockImplementation(
      async (operation: (tx: any) => Promise<any>) =>
        transaction(async (tx: any) => {
          const result = await operation(tx);
          started.resolve();
          await commit.promise;
          return result;
        }),
    );

    const create = s.quotations.createQuotation(linked, actor);
    await started.promise;
    const status = s.rfqs.updateStatus(RFQ_ID, { status: 'closed' }, actor);
    const metadata = s.rfqs.updateRfq(
      RFQ_ID,
      { notes: 'operator notes', nextAction: 'operator action' },
      actor,
    );
    const quotationsWhilePending = await s.quotations.listQuotations();
    const rfqWhilePending = await s.rfqView();
    const writesWhilePending = s.prisma.salesRfq.updateMany.mock.calls.length;
    commit.resolve();
    const created = await create;
    await Promise.all([status, metadata]);

    expect(quotationsWhilePending).toEqual([]);
    expect(rfqWhilePending.linkedQuotations).toEqual([]);
    expect(writesWhilePending).toBe(0);
    expect(stored.rfq).toMatchObject({
      status: 'closed',
      notes: 'operator notes',
      nextAction: 'operator action',
    });
    expect(stored.rfq.linkedQuotationsJson.map((item: any) => item.id)).toEqual(
      [created.quotation.id],
    );
    const cached = await s.rfqView();
    expect(cached.linkedQuotations).toEqual(stored.rfq.linkedQuotationsJson);
    expect(cached.timeline).toEqual(stored.rfq.timelineJson);
  });
});

describe('converting an RFQ that already has a manual quotation', () => {
  it('refuses to convert an RFQ with no award and no linked quotation', async () => {
    const s = await setup();

    await expect(
      s.quotations.createFromRfq(RFQ_ID, actor),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('returns the linked quotation instead of pricing a new one', async () => {
    const s = await setup();
    const manual = await s.quotations.createQuotation(linked, actor);

    const converted = await s.quotations.createFromRfq(RFQ_ID, actor);

    expect(converted.quotation.id).toBe(manual.quotation.id);
    expect(await s.quotations.listQuotations()).toHaveLength(1);
  });

  it('hides pricing from a caller who joined a conversion started by someone allowed to see it', async () => {
    const s = await setup();
    const manual = await s.quotations.createQuotation(linked, pricingActor);
    const { started, release } = holdConversionAtRfqRead(s);

    const first = s.quotations.createFromRfq(RFQ_ID, pricingActor);
    await started.promise;
    const second = s.quotations.createFromRfq(RFQ_ID, actor);
    release.resolve();
    const [firstView, secondView] = await Promise.all([first, second]);

    expect(firstView.quotation.id).toBe(manual.quotation.id);
    expect(firstView.currentRevision.lines[0]!.costPrice).not.toBeNull();
    expect(secondView.quotation.id).toBe(manual.quotation.id);
    expect(secondView.currentRevision.lines[0]!.costPrice).toBeNull();
    expect(secondView.currentRevision.lines[0]!.marginPct).toBeNull();
    expect(await s.quotations.listQuotations()).toHaveLength(1);
  });

  it('another tenant with the same RFQ id gets its own quotation, not the conversion in flight', async () => {
    const s = await setup();
    const tenantB = { ...actor, tenantId: 'tenant-b' };
    await s.quotations.createQuotation(linked, actor);
    s.rfqRows.push(rfqRow({ tenantId: 'tenant-b' }));
    const own = await s.context.run('tenant-b', async () => {
      await s.loadTenant();
      return s.quotations.createQuotation(linked, tenantB);
    });
    const { started, release } = holdConversionAtRfqRead(s);

    const first = s.context.run('tenant-a', () =>
      s.quotations.createFromRfq(RFQ_ID, actor),
    );
    await started.promise;
    const second = s.context.run('tenant-b', () =>
      s.quotations.createFromRfq(RFQ_ID, tenantB),
    );
    release.resolve();
    await first;

    expect((await second).quotation.id).toBe(own.quotation.id);
  });

  it('does not let another tenant join a conversion in flight', async () => {
    const s = await setup();
    await s.quotations.createQuotation(linked, actor);
    await s.context.run('tenant-b', () => s.loadTenant());
    const { started, release } = holdConversionAtRfqRead(s);

    const first = s.context.run('tenant-a', () =>
      s.quotations.createFromRfq(RFQ_ID, actor),
    );
    await started.promise;
    const foreign = s.context
      .run('tenant-b', () =>
        s.quotations.createFromRfq(RFQ_ID, { ...actor, tenantId: 'tenant-b' }),
      )
      .then(
        (result) => result,
        (error) => error,
      );
    release.resolve();
    await first;

    expect(await foreign).toMatchObject({ status: 404 });
    expect(
      await s.context.run('tenant-b', () => s.quotations.listQuotations()),
    ).toEqual([]);
  });
});

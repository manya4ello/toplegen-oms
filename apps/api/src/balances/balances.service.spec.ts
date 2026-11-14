import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { BalancesService } from './balances.service';
import { DEFAULT_BALANCE_ENTRIES } from './balances.seed';

// Without a database the service runs on its seed entries; with one it reads
// `finBalanceEntry` rows. Both are driven through public methods only.

const actor: AuthUser = {
  id: 'user-1',
  tenantId: 'tenant-1',
  login: 'admin',
  displayName: 'Admin',
  roles: ['system_admin'],
  permissions: [],
};

const seed = (referenceNo: string) =>
  DEFAULT_BALANCE_ENTRIES.find((entry) => entry.referenceNo === referenceNo)!;
const SEEDED_RECEIVABLE = seed('SO-2026-0001'); // USD 720.00, current

const SETTLE = {
  outcome: 'paid',
  reason: 'customer_payment_received',
} as const;

function dbRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'row-1',
    companyId: 'co-1',
    companyName: 'Acme',
    kind: 'receivable',
    referenceType: 'sales_order',
    referenceNo: 'SO-1',
    currencyCode: 'USD',
    amount: '100.00',
    dueDate: '2099-01-01',
    status: 'current',
    note: '',
    followUpOwner: null,
    followUpPriority: null,
    nextFollowUpAt: null,
    reconciliationState: 'open',
    resolutionOutcome: null,
    resolutionReason: null,
    resolutionDocumentId: null,
    resolutionDocumentNo: null,
    reconciliationJson: null,
    ...overrides,
  };
}

function build(
  options: {
    rows?: unknown[] | ((tenantId: string) => unknown[]);
    ilsRate?: Record<string, number | null>;
    tenantContext?: TenantContextService;
  } = {},
) {
  const connected = options.rows !== undefined;
  const prisma = {
    connectionEnabled: connected,
    connectIfConfigured: jest.fn().mockResolvedValue(connected),
    finBalanceEntry: {
      count: jest.fn().mockResolvedValue(0),
      upsert: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn(async ({ where }: { where: { tenantId: string } }) =>
        typeof options.rows === 'function'
          ? options.rows(where.tenantId)
          : (options.rows ?? []),
      ),
    },
  };
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const alerts = { createAlert: jest.fn().mockResolvedValue(undefined) };
  const companies = {
    getCompanyWorkspace: jest
      .fn()
      .mockResolvedValue({ company: { id: 'co-1' } }),
  };
  const currencies = {
    convertToIls: jest.fn(async (amount: number, currency: string) => {
      const rate = options.ilsRate?.[currency];
      if (rate === null) return null;
      return amount * (rate ?? 1);
    }),
  };
  const documents = {
    listEntityDocuments: jest.fn().mockResolvedValue([]),
    listDocuments: jest.fn().mockResolvedValue([]),
  };
  const service = new BalancesService(
    companies as never,
    currencies as never,
    prisma as never,
    documents as never,
    audit as never,
    alerts as never,
    options.tenantContext ?? ({ getTenantId: () => 'tenant-1' } as never),
  );
  return { service, prisma, audit, alerts, companies, currencies, documents };
}

describe('BalancesService seed data', () => {
  it('writes ledger money as numbers parsed from the display amount', async () => {
    const { service, prisma } = build({ rows: [] });

    await service.seedIfNeeded(true);

    const upsert = prisma.finBalanceEntry.upsert;
    expect(upsert).toHaveBeenCalledTimes(DEFAULT_BALANCE_ENTRIES.length);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          amount: 'USD 720.00',
          originalAmount: 720,
          openAmount: 720,
          settledAmount: 0,
        }),
        update: expect.objectContaining({
          originalAmount: 720,
          openAmount: 720,
        }),
      }),
    );
  });

  it('does not reseed a ledger that already has entries', async () => {
    const { service, prisma } = build({ rows: [] });
    prisma.finBalanceEntry.count.mockResolvedValue(3);

    await service.seedIfNeeded();

    expect(prisma.finBalanceEntry.upsert).not.toHaveBeenCalled();
  });

  it('accepts the seed when every company resolves and the dual-role company has both sides', async () => {
    await expect(build().service.validateSeedLinks()).resolves.toBeUndefined();
  });

  it.each([
    [
      'a company that does not exist',
      new NotFoundException('Company not found'),
    ],
    ['an unexpected failure', new Error('database unavailable')],
  ])('fails seed validation on %s', async (_label, error) => {
    const { service, companies } = build();
    companies.getCompanyWorkspace.mockRejectedValueOnce(error);

    await expect(service.validateSeedLinks()).rejects.toBe(error);
  });

  it.each(['advance_issued', 'goods_obligation'])(
    'accepts a dual-role company whose payable side is a %s',
    async (kind) => {
      const { service } = build({
        rows: [
          dbRow({
            id: 'r',
            companyId: 'aa000003-0000-0000-0000-000000000001',
            kind: 'receivable',
          }),
          dbRow({
            id: 'p',
            companyId: 'aa000003-0000-0000-0000-000000000001',
            kind,
          }),
        ],
      });
      await service.onModuleInit();

      await expect(service.validateSeedLinks()).resolves.toBeUndefined();
    },
  );

  it('fails seed validation when the dual-role company lacks its payable side', async () => {
    const { service } = build({
      rows: [dbRow({ companyId: 'aa000003-0000-0000-0000-000000000001' })],
    });
    await service.onModuleInit();

    await expect(service.validateSeedLinks()).rejects.toThrow(
      'dual-role company split is incomplete',
    );
  });
});

describe('BalancesService overdue payment alerts at startup', () => {
  it('raises alerts for past-due receivables and payables only', async () => {
    const { service, alerts } = build({
      rows: [
        dbRow({
          id: 'ar',
          kind: 'receivable',
          status: 'overdue',
          dueDate: '2020-01-01',
          referenceNo: 'AR-1',
        }),
        dbRow({
          id: 'ap',
          kind: 'payable',
          status: 'overdue',
          dueDate: '2020-01-01',
          referenceNo: 'AP-1',
        }),
        dbRow({
          id: 'future',
          kind: 'receivable',
          status: 'overdue',
          dueDate: '2999-01-01',
        }),
        dbRow({
          id: 'current',
          kind: 'receivable',
          status: 'current',
          dueDate: '2020-01-01',
        }),
        dbRow({
          id: 'adv',
          kind: 'advance_issued',
          status: 'overdue',
          dueDate: '2020-01-01',
        }),
      ],
    });

    await service.onModuleInit();

    expect(
      alerts.createAlert.mock.calls.map(([alert]) => [
        alert.category,
        alert.entityId,
      ]),
    ).toEqual([
      ['overdue_payment_in', 'ar'],
      ['overdue_payment_out', 'ap'],
    ]);
  });

  it('starts without a database and raises nothing', async () => {
    const { service, alerts } = build();

    await service.onModuleInit();

    expect(alerts.createAlert).not.toHaveBeenCalled();
  });
});

describe('BalancesService updating an entry', () => {
  const id = SEEDED_RECEIVABLE.id;

  describe('status', () => {
    it('changes the status, notes it in the history and audits the change', async () => {
      const { service, audit } = build();

      const { entry } = await service.updateBalanceEntryStatus(
        id,
        { status: 'overdue' },
        actor,
      );

      expect(entry.status).toBe('overdue');
      expect(entry.reconciliationHistory[0]).toMatchObject({
        action: 'status_updated',
        summary: 'Status changed from current to overdue.',
      });
      expect(audit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'balance.status_updated',
          entityId: id,
          detail: expect.objectContaining({
            previousStatus: 'current',
            nextStatus: 'overdue',
          }),
        }),
      );
    });

    it('refuses an unknown entry', async () => {
      await expect(
        build().service.updateBalanceEntryStatus(
          'nope',
          { status: 'overdue' },
          actor,
        ),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('reschedule', () => {
    it('moves the due date, marks the entry scheduled and audits both dates', async () => {
      const { service, audit } = build();

      const { entry } = await service.rescheduleBalanceEntry(
        id,
        { dueDate: '2030-12-31' },
        actor,
      );

      expect(entry).toMatchObject({
        dueDate: '2030-12-31',
        status: 'scheduled',
      });
      expect(audit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'balance.rescheduled',
          detail: expect.objectContaining({
            previousDueDate: SEEDED_RECEIVABLE.dueDate,
            nextDueDate: '2030-12-31',
          }),
        }),
      );
    });

    it.each(['31/12/2026', 'next month', '2026-1-5', ''])(
      'refuses the date %j',
      async (dueDate) => {
        const { service, audit } = build();

        await expect(
          service.rescheduleBalanceEntry(id, { dueDate }, actor),
        ).rejects.toThrow(BadRequestException);
        expect(audit.recordEvent).not.toHaveBeenCalled();
      },
    );

    it('refuses an unknown entry', async () => {
      await expect(
        build().service.rescheduleBalanceEntry(
          'nope',
          { dueDate: '2030-01-01' },
          actor,
        ),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('settle', () => {
    it('clears a fully settled entry to 0.00', async () => {
      const { service } = build();

      const { entry } = await service.settleBalanceEntry(
        id,
        { remainingAmount: '0', ...SETTLE },
        actor,
      );

      expect(entry).toMatchObject({
        amount: '0.00',
        status: 'current',
        resolutionOutcome: 'paid',
      });
    });

    it('keeps a partly settled entry open and scheduled with the remainder as a 2-decimal amount', async () => {
      const { service } = build();

      const { entry } = await service.settleBalanceEntry(
        id,
        { remainingAmount: '400', ...SETTLE },
        actor,
      );

      expect(entry).toMatchObject({ amount: '400.00', status: 'scheduled' });
    });

    it('accepts settling down to exactly the open amount', async () => {
      const { service } = build();

      const { entry } = await service.settleBalanceEntry(
        id,
        { remainingAmount: '720', ...SETTLE },
        actor,
      );

      expect(entry.amount).toBe('720.00');
    });

    it.each([
      ['empty', ''],
      ['whitespace', '   '],
      ['not a number', 'abc'],
      ['negative', '-0.01'],
      ['above the open amount', '720.01'],
    ])(
      'refuses a remaining amount that is %s',
      async (_label, remainingAmount) => {
        const { service, audit } = build();

        await expect(
          service.settleBalanceEntry(id, { remainingAmount, ...SETTLE }, actor),
        ).rejects.toThrow(BadRequestException);
        expect(audit.recordEvent).not.toHaveBeenCalled();
        const workspace = await service.getBalancesWorkspace();
        expect(workspace.receivables.find((e) => e.id === id)?.amount).toBe(
          'USD 720.00',
        );
      },
    );

    it('refuses a resolution document that is not attached to the entry', async () => {
      const { service, documents } = build();
      documents.listEntityDocuments.mockResolvedValue([
        {
          id: 'doc-1',
          documentNo: 'D-1',
          title: 't',
          status: 'issued',
          updatedAt: '2026-01-01',
        },
      ]);

      await expect(
        service.settleBalanceEntry(
          id,
          { remainingAmount: '0', ...SETTLE, resolutionDocumentId: 'doc-999' },
          actor,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('links an attached resolution document and audits the settlement', async () => {
      const { service, documents, audit } = build();
      documents.listEntityDocuments.mockResolvedValue([
        {
          id: 'doc-1',
          documentNo: 'D-1',
          title: 't',
          status: 'issued',
          updatedAt: '2026-01-01',
        },
      ]);

      const { entry } = await service.settleBalanceEntry(
        id,
        { remainingAmount: '0', ...SETTLE, resolutionDocumentId: 'doc-1' },
        actor,
      );

      expect(entry).toMatchObject({
        resolutionDocumentId: 'doc-1',
        resolutionDocumentNo: 'D-1',
        reconciliationState: 'resolved',
      });
      expect(audit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'balance.settled',
          detail: expect.objectContaining({
            previousAmount: 'USD 720.00',
            remainingAmount: '0.00',
            outcome: 'paid',
          }),
        }),
      );
    });

    it('refuses an unknown entry', async () => {
      await expect(
        build().service.settleBalanceEntry(
          'nope',
          { remainingAmount: '0', ...SETTLE },
          actor,
        ),
      ).rejects.toThrow(NotFoundException);
    });
  });
});

describe('BalancesService workspace', () => {
  it('splits entries by kind and counts overdue and follow-up items', async () => {
    const { service } = build({
      rows: [
        dbRow({
          id: 'ar-1',
          kind: 'receivable',
          status: 'overdue',
          nextFollowUpAt: '2026-04-10',
        }),
        dbRow({ id: 'ar-2', kind: 'receivable' }),
        dbRow({ id: 'ap-1', kind: 'payable' }),
        dbRow({ id: 'adv-1', kind: 'advance_received' }),
        dbRow({ id: 'gob-1', kind: 'goods_obligation' }),
      ],
    });

    const ws = await service.getBalancesWorkspace();

    expect(ws.receivables.map((e) => e.id)).toEqual(['ar-1', 'ar-2']);
    expect(ws.payables.map((e) => e.id)).toEqual(['ap-1']);
    expect(ws.advances.map((e) => e.id)).toEqual(['adv-1']);
    expect(ws.goodsObligations.map((e) => e.id)).toEqual(['gob-1']);
    expect(ws.overdueItems.map((e) => e.id)).toEqual(['ar-1']);
    expect(ws.followUpQueue.map((e) => e.id)).toEqual(['ar-1']);
    expect(ws.summary).toMatchObject({ overdueCount: 1, itemsWithFollowUp: 1 });
  });

  it('orders the follow-up queue by priority, then by the latest date', async () => {
    const { service } = build({
      rows: [
        dbRow({
          id: 'normal-late',
          followUpPriority: 'normal',
          nextFollowUpAt: '2026-05-01',
        }),
        dbRow({
          id: 'critical-early',
          followUpPriority: 'critical',
          nextFollowUpAt: '2026-04-01',
        }),
        dbRow({
          id: 'attention',
          followUpPriority: 'attention',
          nextFollowUpAt: '2026-04-15',
        }),
        dbRow({
          id: 'critical-late',
          followUpPriority: 'critical',
          nextFollowUpAt: '2026-04-20',
        }),
      ],
    });

    const ws = await service.getBalancesWorkspace();

    expect(ws.followUpQueue.map((e) => e.id)).toEqual([
      'critical-late',
      'critical-early',
      'attention',
      'normal-late',
    ]);
  });

  it('pages each list by limit and offset', async () => {
    const { service } = build({
      rows: ['a', 'b', 'c'].map((id, index) =>
        dbRow({ id, dueDate: `2099-01-0${index + 1}` }),
      ),
    });

    const ws = await service.getBalancesWorkspace({ limit: 1, offset: 1 });

    expect(ws.receivables.map((e) => e.id)).toEqual(['b']);
  });

  it('totals receivables and payables in ILS, leaving out currencies without a rate and counting them', async () => {
    const { service } = build({
      ilsRate: { USD: 3.5, EUR: null, ILS: 1 },
      rows: [
        dbRow({
          id: 'ar-usd',
          kind: 'receivable',
          currencyCode: 'USD',
          amount: '100.00',
        }),
        dbRow({
          id: 'ar-ils',
          kind: 'receivable',
          currencyCode: 'ILS',
          amount: '50.00',
        }),
        dbRow({
          id: 'ar-eur',
          kind: 'receivable',
          currencyCode: 'EUR',
          amount: '999.00',
        }),
        dbRow({
          id: 'ap-usd',
          kind: 'payable',
          currencyCode: 'USD',
          amount: '40.00',
        }),
        dbRow({
          id: 'ap-eur',
          kind: 'payable',
          currencyCode: 'EUR',
          amount: '5.00',
        }),
      ],
    });

    const { summary } = await service.getBalancesWorkspace();

    expect(summary).toMatchObject({
      totalArIls: 400,
      totalApIls: 140,
      netPositionIls: 260,
      unconvertibleCount: 2,
    });
  });

  it('shows a receivable created by another transaction on the next read', async () => {
    let rows = [dbRow({ id: 'old-entry' })];
    const { service } = build({ rows: () => rows });
    await service.getBalancesWorkspace();

    rows = [dbRow({ id: 'new-receivable', referenceNo: 'SO-2026-0042' })];
    const workspace = await service.getBalancesWorkspace();

    expect(workspace.receivables.map((e) => e.id)).toEqual(['new-receivable']);
  });

  it('keeps balance rows and cancellation history scoped during concurrent tenant reads', async () => {
    const tenantContext = new TenantContextService();
    const cancellation = {
      id: 'event-b',
      eventType: 'obligation_cancelled',
      occurredAt: new Date('2026-11-07T12:00:00Z'),
      actorName: 'Buyer B',
      signedAmount: -40,
      openAmountAfter: 0,
      detailJson: { summary: 'Supplier B cancellation reason' },
    };
    const rows: Record<string, unknown[]> = {
      'tenant-a': [dbRow({ id: 'receivable-a' })],
      'tenant-b': [dbRow({
        id: 'payable-b',
        kind: 'payable',
        amount: '0.00',
        status: 'cancelled',
        events: [cancellation],
      })],
    };
    const { service, currencies } = build({
      tenantContext,
      rows: (tenantId) => rows[tenantId] ?? [],
    });
    let enterFx!: () => void;
    const fxStarted = new Promise<void>((resolve) => { enterFx = resolve; });
    let resumeFx!: (amount: number) => void;
    const fxResult = new Promise<number>((resolve) => { resumeFx = resolve; });
    currencies.convertToIls.mockImplementationOnce(() => {
      enterFx();
      return fxResult;
    });

    const readingA = tenantContext.run('tenant-a', () => service.getBalancesWorkspace());
    await fxStarted;
    const workspaceB = await tenantContext.run('tenant-b', () => service.getBalancesWorkspace());
    resumeFx(100);
    const workspaceA = await readingA;

    expect(workspaceB.payables[0]).toMatchObject({
      id: 'payable-b',
      reconciliationHistory: [{ summary: cancellation.detailJson.summary }],
    });
    expect(workspaceA.receivables.map((entry) => entry.id)).toEqual(['receivable-a']);
    expect(workspaceA.payables).toEqual([]);
    expect(workspaceA.summary.totalArIls).toBe(100);
  });

  it('flags an overdue entry only while it has no follow-up owner', async () => {
    const { service } = build({
      rows: [
        dbRow({ id: 'orphan', status: 'overdue', followUpOwner: null }),
        dbRow({ id: 'owned', status: 'overdue', followUpOwner: 'Dana' }),
      ],
    });

    const ws = await service.getBalancesWorkspace();

    const flags = (id: string) =>
      ws.overdueItems.find((entry) => entry.id === id)!.reconciliationFlags;
    expect(flags('orphan')).toContain('overdue_without_owner');
    expect(flags('owned')).not.toContain('overdue_without_owner');
  });

  describe('a fully paid entry', () => {
    const REMAINDER_FLAG = 'partial_balance_remaining';
    const evidence = {
      id: 'doc-1',
      documentNo: 'RCPT-1',
      title: 'Receipt',
      status: 'issued',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const closed = (id: string, amount: string) =>
      dbRow({
        id,
        amount,
        reconciliationState: 'resolved',
        resolutionDocumentId: evidence.id,
        resolutionDocumentNo: evidence.documentNo,
      });
    const load = async (rows: unknown[]) => {
      const { service, documents } = build({ rows });
      documents.listEntityDocuments.mockResolvedValue([evidence]);
      return service.getBalancesWorkspace();
    };

    it.each(['0.00', '0'])(
      'with %s left has no remainder flag, needs no action and is ready to close',
      async (amount) => {
        const ws = await load([closed('paid', amount)]);

        expect(ws.receivables[0].reconciliationFlags).not.toContain(REMAINDER_FLAG);
        expect(ws.receivables[0].recommendedNextAction).toBe(
          'No immediate action required; keep the reconciliation trail for audit support.',
        );
        expect(ws.summary.readyForResolutionCount).toBe(1);
      },
    );

    it.each(['0.01', '100.00'])(
      'is not confused with one that still has %s left',
      async (amount) => {
        const ws = await load([closed('open', amount)]);

        expect(ws.receivables[0].reconciliationFlags).toContain(REMAINDER_FLAG);
        expect(ws.summary.readyForResolutionCount).toBe(0);
      },
    );

    it('is ready to close only with a document behind it', async () => {
      const { service } = build({ rows: [dbRow({ amount: '0.00' })] });

      const ws = await service.getBalancesWorkspace();

      expect(ws.summary.readyForResolutionCount).toBe(0);
    });

    it('loses the remainder flag straight after being settled', async () => {
      const { service } = build();

      const { entry } = await service.settleBalanceEntry(
        SEEDED_RECEIVABLE.id,
        { remainingAmount: '0', ...SETTLE },
        actor,
      );

      expect(entry.amount).toBe('0.00');
      expect(entry.reconciliationFlags).not.toContain(REMAINDER_FLAG);
    });
  });
});

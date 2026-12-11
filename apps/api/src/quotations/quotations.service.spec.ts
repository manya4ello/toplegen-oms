import { supplierTierBasis } from '../procurement/supplier-price-tiers';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import { QuotationsService } from './quotations.service';
import type { PrismaService } from '../database/prisma.service';
import type { QuotationRecord } from './quotations.seed';
import type { AuthUser } from '../auth/auth.types';
import { quotationRevisionSnapshotHash } from './quotation-revision-snapshot';
import { UNRESOLVED_QUOTATION_VAT } from './quotation-vat';
import { IdempotencyService } from '../common/idempotency.service';

const TENANT = 'default';
const ID = 'qt-test-001';
const PRODUCT_ID = '7c8f1ba5-cabb-445f-86e1-4c74e9e98f73';
const COUNTRY_RULE_ID = '2dd90d75-771f-443b-8174-9e3a70048cb1';
const CUSTOMER_RULE_ID = '4dd90d75-771f-443b-8174-9e3a70048cb1';

const actor: AuthUser = {
  id: 'user-1',
  login: 'admin',
  displayName: 'Admin User',
  roles: ['admin'],
  permissions: [
    'pricing.cost.read',
    'pricing.margin.read',
    'pricing.supplier_terms.read',
  ],
  tenantId: TENANT,
};
const approver: AuthUser = {
  ...actor,
  id: 'user-2',
  login: 'director',
  displayName: 'Director User',
  roles: ['director'],
  permissions: [...actor.permissions, 'quotation.approve'],
};

const countryRule = {
  id: COUNTRY_RULE_ID,
  tenantId: TENANT,
  countryCode: 'IL',
  ruleType: 'standard' as const,
  rate: 0.18,
  label: 'VAT 18%',
  isDefault: true,
  isActive: true,
};
const customerRule = {
  ...countryRule,
  id: CUSTOMER_RULE_ID,
  label: 'Customer VAT 5%',
  rate: 0.05,
  isDefault: false,
};
const pinnedVat = (ratePct: number, ruleId: string, label = 'VAT') => ({
  basis: 'rule_override' as const,
  ruleId,
  label,
  ratePct,
  resolvedAt: '2026-08-10T09:00:00.000Z',
});
const exportVat = {
  basis: 'export' as const,
  ruleId: null,
  label: 'Export VAT 0%',
  ratePct: 0,
  resolvedAt: '2026-08-10T09:00:00.000Z',
};

// ── Data builders ─────────────────────────────────────────────────────────────

/** A one-line draft: 5 pcs at USD 100.00, cost USD 80.00. */
function aQuotation(
  overrides: Partial<QuotationRecord['quotation']> = {},
): QuotationRecord {
  return {
    quotation: {
      id: ID,
      quotationNo: 'QT-TEST-001',
      status: 'draft',
      currentRevisionNo: 1,
      requesterCompanyName: 'TestCo',
      responsibleUser: 'agent',
      currencyCode: 'USD',
      totalAmount: 'USD 500.00',
      validUntil: '2026-12-31',
      linkedRfqNo: 'RFQ-001',
      linkedRfqId: 'rfq-1',
      notes: '',
      approvalRequired: false,
      approvalState: 'not required',
      customerMessage: '',
      ...overrides,
    },
    revisions: [
      {
        revisionId: `${ID}-r1`,
        revisionNo: 1,
        status: 'draft',
        createdAt: '2026-07-14T08:00:00.000Z',
        sentAt: null,
        currencyCode: 'USD',
        exchangeRateAtQuote: null,
        validUntil: '2026-12-31',
        incoterm: 'EXW',
        paymentTerms: 'Net 30',
        subtotal: 'USD 500.00',
        totalAmount: 'USD 500.00',
        vat: { ...UNRESOLVED_QUOTATION_VAT },
        lines: [
          {
            id: 'line-1',
            requestedText: 'Widget A',
            productName: 'Widget',
            quantity: 5,
            uom: 'pcs',
            costPrice: 'USD 80.00',
            unitPrice: 'USD 100.00',
            lineTotal: 'USD 500.00',
            marginBand: 'healthy',
          },
        ],
      },
    ],
    linkedSalesOrder: null,
    timeline: [],
  };
}

function aSentQuotation(): QuotationRecord {
  const record = aQuotation({ status: 'sent' });
  record.revisions[0]!.status = 'sent';
  record.revisions[0]!.sentAt = '2026-08-10T10:00:00.000Z';
  return record;
}

/** Revision 1 went to the customer; revision 2 is the working draft. */
function aRevisedQuotation(
  overrides: Partial<QuotationRecord['quotation']> = {},
  sentVat: QuotationRecord['revisions'][number]['vat'] = exportVat,
  draftVat: QuotationRecord['revisions'][number]['vat'] = {
    ...UNRESOLVED_QUOTATION_VAT,
  },
): QuotationRecord {
  const record = aQuotation({
    status: 'partially_revised',
    currentRevisionNo: 2,
    ...overrides,
  });
  const base = record.revisions[0]!;
  record.revisions = [
    {
      ...structuredClone(base),
      revisionId: `${ID}-r2`,
      revisionNo: 2,
      vat: draftVat,
    },
    {
      ...structuredClone(base),
      status: 'sent',
      sentAt: '2026-08-10T10:00:00.000Z',
      vat: sentVat,
    },
  ];
  return record;
}

function withoutPinnedVat(record: QuotationRecord): QuotationRecord {
  for (const revision of record.revisions) delete revision.vat;
  return record;
}

function awardedPricingBasis() {
  return {
    source: 'proc_demand_award' as const,
    capturedAt: '2026-07-14T10:00:00.000Z',
    quotationCurrency: 'USD',
    quotationUnitCost: '80',
    plannedUnitPrice: '100',
    quotedQuantity: '5',
    uom: 'pcs',
    productName: 'Widget',
    appliedRule: {
      ruleId: 'rule-original',
      ruleName: 'Original rule',
      scopeType: 'global' as const,
      ruleType: 'markup_pct' as const,
      ruleValue: '25',
      computedMarkupPct: 25,
    },
    appliedMarkupPct: 25,
    plannedMarginPct: 20,
    plannedMarginAmount: 'USD 100.00',
    awards: [
      {
        awardId: 'award-1',
        demandGroupId: 'group-1',
        demandItemId: 'demand-item-1',
        offerId: 'offer-1',
        offerNo: 'OFF-001',
        offerLineId: 'offer-line-1',
        supplierCompanyId: 'supplier-1',
        supplierName: 'Supplier One',
        supplierReference: null,
        awardedQuantity: '5',
        nativeCurrency: 'USD',
        nativeUnitCost: '80',
        baseCurrency: 'USD',
        baseUnitCost: '80',
        quotationCurrency: 'USD',
        quotationUnitCost: '80',
        nativeToBaseFxRate: '1.00000000',
        nativeToBaseFxSource: 'identity' as const,
        nativeToBaseFxCapturedAt: '2026-07-14T09:00:00.000Z',
        baseToQuotationFxRate: '1.00000000',
        baseToQuotationFxSource: 'identity' as const,
        baseToQuotationFxCapturedAt: '2026-07-14T10:00:00.000Z',
        supplierValidUntil: '2099-08-31T23:59:59.000Z',
      },
    ],
  };
}

function anAwardedQuotation(
  overrides: Partial<QuotationRecord['quotation']> = {},
): QuotationRecord {
  const record = aQuotation(overrides);
  record.revisions[0]!.lines[0]!.pricingBasisSnapshot = awardedPricingBasis();
  return record;
}

/** The saved row a quotation record is reloaded from. */
function savedRow(record: QuotationRecord) {
  return {
    id: record.quotation.id,
    tenantId: TENANT,
    quotationNo: record.quotation.quotationNo,
    status: record.quotation.status,
    currentRevisionNo: record.quotation.currentRevisionNo,
    requesterCompanyName: record.quotation.requesterCompanyName,
    requesterCompanyId: record.quotation.requesterCompanyId ?? null,
    responsibleUserName: record.quotation.responsibleUser,
    currencyCode: record.quotation.currencyCode,
    totalAmount: record.quotation.totalAmount,
    validUntil: record.quotation.validUntil,
    linkedRfqNo: record.quotation.linkedRfqNo,
    linkedRfqId: record.quotation.linkedRfqId,
    notes: record.quotation.notes,
    approvalRequired: record.quotation.approvalRequired,
    approvalState: record.quotation.approvalState,
    approvalContextJson: record.quotation.approval ?? null,
    customerMessage: record.quotation.customerMessage,
    revisionsJson: structuredClone(record.revisions) as unknown,
    participantsVersion: record.participantsVersion ?? 0,
    linkedSalesOrderJson: record.linkedSalesOrder as unknown,
    timelineJson: record.timeline,
    documentStatusLegal: 'draft',
    documentIssuedAt: null,
    documentSentAt: null,
    documentAcceptedAt: null,
    documentAcceptedBy: null,
    documentAcceptanceMethod: null,
    vatRuleId: record.quotation.vatRuleId ?? null,
    acceptedRevisionJson: null,
    createdAt: new Date('2026-07-14T08:00:00.000Z'),
    updatedAt: new Date('2026-07-14T08:00:00.000Z'),
  };
}

function anAward(overrides: Record<string, unknown> = {}) {
  return {
    id: 'award-1',
    demandGroupId: 'group-1',
    demandItemId: 'demand-item-1',
    offerId: 'offer-1',
    offerLineId: 'offer-line-1',
    quantity: 10,
    unitPrice: 80,
    currency: 'USD',
    unitPriceBase: 80,
    baseCurrency: 'USD',
    validUntil: new Date('2099-08-31T23:59:59.000Z') as Date | null,
    supplierName: 'Awarded Supplier',
    createdAt: new Date('2026-07-14T09:00:00.000Z'),
    demandItem: {
      id: 'demand-item-1',
      sourceType: 'rfq_line',
      sourceId: 'line-1',
    },
    offer: {
      offerNo: 'OFF-001',
      supplierCompanyName: 'Awarded Supplier',
      supplierReference: 'SUP-REF-42',
      supplierInquiry: { supplierCompanyId: 'supplier-1' },
    },
    ...overrides,
  };
}

function aPrice(sellingPrice: number, marginPct = 20, belowMinMargin = false) {
  return {
    sellingPrice,
    markupPct: 25,
    marginPct,
    belowMinMargin,
    appliedRule: null,
  };
}

const rfqWorkspace = {
  rfq: {
    id: 'rfq-1',
    rfqNo: 'RFQ-001',
    status: 'open',
    requesterCompanyName: 'TestCo',
    responsibleUser: 'agent',
  },
  lines: [
    {
      id: 'line-1',
      requestedText: 'Widget A',
      productName: 'Widget',
      quantity: 10,
      uom: 'pcs',
    },
  ],
};
const secondRfqLine = {
  id: 'line-2',
  requestedText: 'Widget B',
  productName: null,
  quantity: 2,
  uom: 'pcs',
};

describe('QuotationsService', () => {
  let service: QuotationsService;
  let prisma: any;
  let audit: { recordEvent: jest.Mock };
  let alerts: { createAlert: jest.Mock };
  let pricing: { getMinimumMarginPct: () => number; getMarginForPrice: jest.Mock; getPricingForLine: jest.Mock };
  let rfqs: Record<string, jest.Mock>;
  let currencies: { getRateForDate: jest.Mock; convertCross: jest.Mock };
  let vat: { list: jest.Mock; getDefaultForCountry: jest.Mock };
  /** The tenant's VAT rule and customer tables, read through tenant filters. */
  let vatRules: Array<typeof countryRule>;
  let companies: Array<Record<string, unknown>>;

  const matchesWhere = (row: Record<string, unknown>, where: object) =>
    Object.entries(where).every(([field, value]) => row[field] === value);

  beforeEach(() => {
    vatRules = [];
    companies = [];
    prisma = {
      connectionEnabled: false,
      supplierMarginFloor: { findMany: jest.fn().mockResolvedValue([]) },
      procDemandGroup: { findFirst: jest.fn().mockResolvedValue(null) },
      catalogProduct: { findFirst: jest.fn().mockResolvedValue(null) },
      tenant: { findUnique: jest.fn().mockResolvedValue({ country: 'IL' }) },
      crmCompany: {
        findFirst: jest.fn(
          async ({ where }: any) =>
            companies.find((company) => matchesWhere(company, where)) ?? null,
        ),
      },
      vatRule: {
        findFirst: jest.fn(
          async ({ where }: any) =>
            vatRules.find((rule) => matchesWhere(rule, where)) ?? null,
        ),
        findMany: jest.fn(async ({ where }: any) =>
          vatRules.filter((rule) => matchesWhere(rule, where)),
        ),
      },
      salesQuotation: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(undefined),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn((callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          $executeRaw: jest.fn().mockResolvedValue(1),
          $queryRaw: jest.fn().mockResolvedValue([]),
          salesRfq: {
            findFirst: jest.fn().mockResolvedValue({ participantsVersion: 0 }),
          },
          salesQuotation: prisma.salesQuotation,
          vatRule: prisma.vatRule,
          tenant: prisma.tenant,
          crmCompany: prisma.crmCompany,
        }),
      ),
    };
    audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
    alerts = {
      createAlert: jest.fn().mockResolvedValue(undefined),
    };
    pricing = {
      getMarginForPrice: jest.fn((cost: number, price: number) => ({
        marginPct: ((price - cost) / price) * 100,
        belowMinMargin: ((price - cost) / price) * 100 < 10,
      })),
      getMinimumMarginPct: () => 10,
      getPricingForLine: jest.fn().mockResolvedValue(aPrice(100)),
    };
    rfqs = {
      withRfqWriteLock: jest.fn((_id, operation: () => Promise<unknown>) =>
        operation(),
      ),
      getRfqWorkspace: jest.fn().mockResolvedValue(rfqWorkspace),
      registerQuotation: jest.fn().mockResolvedValue(undefined),
      persistQuotationLinkTx: jest.fn().mockResolvedValue(undefined),
      applyQuotationLinkToCache: jest.fn().mockResolvedValue(undefined),
    };
    currencies = {
      getRateForDate: jest.fn().mockReturnValue('3.680000'),
      convertCross: jest.fn(async (amount: number) => amount),
    };
    vat = {
      list: jest.fn().mockResolvedValue([]),
      getDefaultForCountry: jest.fn().mockResolvedValue(null),
    };
    service = new QuotationsService(
      rfqs as never,
      prisma,
      {} as never,
      audit as never,
      pricing as never,
      alerts as never,
      { getTenantId: () => TENANT } as never,
      {
        createHandoff: jest.fn().mockResolvedValue(null),
      } as never,
      currencies as never,
      vat as never,
    );
  });

  // ── Harness: everything below reaches the service through public methods ────

  /** Puts saved quotations in the tenant's cache the way a reload does. */
  async function load(...records: QuotationRecord[]): Promise<void> {
    prisma.connectionEnabled = true;
    prisma.salesQuotation.findMany.mockResolvedValueOnce(records.map(savedRow));
    await service.reloadFromDb();
    prisma.connectionEnabled = false;
  }

  /** A copy: the workspace shares objects with the live cached record. */
  async function view(id = ID) {
    return structuredClone(await service.getQuotationWorkspace(id, actor));
  }

  /**
   * One saved row behind a transaction double. Writes apply only when the where
   * clause matches the row, so the concurrency and tenant guards do their work.
   */
  function connectSavedRow(record: QuotationRecord) {
    const row: any = savedRow(record);
    prisma.connectionEnabled = true;
    prisma.salesQuotation.findMany.mockImplementation(async () => [
      structuredClone(row),
    ]);
    prisma.salesQuotation.findFirst = jest.fn(async ({ where }: any) =>
      matchesWhere(row, where) ? structuredClone(row) : null,
    );
    prisma.salesQuotation.findUnique.mockImplementation(
      async ({ where }: any) =>
        where.id === row.id
          ? { id: row.id, revisionsJson: structuredClone(row.revisionsJson) }
          : null,
    );
    prisma.salesQuotation.updateMany.mockImplementation(
      async ({ where, data }: any) => {
        const matched =
          where.id === row.id &&
          where.tenantId === row.tenantId &&
          where.participantsVersion === row.participantsVersion &&
          isDeepStrictEqual(where.revisionsJson.equals, row.revisionsJson);
        if (!matched) return { count: 0 };
        Object.assign(row, structuredClone(data));
        return { count: 1 };
      },
    );
    return row;
  }

  function vatCommand(
    workspace: Awaited<ReturnType<typeof view>>,
    vatRuleId: string | null,
  ) {
    return {
      revisionId: workspace.currentRevision.revisionId,
      revisionNo: workspace.currentRevision.revisionNo,
      baseSnapshotHash: workspace.currentRevisionSnapshotHash,
      vatRuleId,
    };
  }

  /** The command to set a saved quotation's VAT rule, from the record itself. */
  function vatCommandFor(record: QuotationRecord, vatRuleId: string | null) {
    const revision = record.revisions.find(
      (candidate) =>
        candidate.revisionNo === record.quotation.currentRevisionNo,
    )!;
    return {
      revisionId: revision.revisionId,
      revisionNo: revision.revisionNo,
      baseSnapshotHash: quotationRevisionSnapshotHash(revision),
      vatRuleId,
    };
  }

  async function rowsCommand(rows: unknown[], id = ID) {
    const current = await view(id);
    return {
      revisionId: current.currentRevision.revisionId,
      revisionNo: current.currentRevision.revisionNo,
      baseSnapshotHash: current.currentRevisionSnapshotHash,
      rows,
    } as never;
  }

  async function saveRows(rows: unknown[]) {
    return service.updateRevisionRows(ID, await rowsCommand(rows), actor);
  }

  const productRow = (overrides: Record<string, unknown> = {}) => ({
    type: 'product',
    lineId: 'line-1',
    requestedText: 'Widget A',
    quantity: 5,
    ...overrides,
  });

  const approvalRequest = (reason?: string) => {
    const revision = aQuotation().revisions[0]!;
    return {
      revisionId: revision.revisionId,
      revisionNo: revision.revisionNo,
      revisionSnapshotHash: quotationRevisionSnapshotHash(revision),
      ...(reason ? { reason } : {}),
    };
  };
  const decision = { revisionId: `${ID}-r1`, revisionNo: 1 };

  const loadQuotationNeedingApproval = () =>
    load(aQuotation({ approvalRequired: true, approvalState: 'required' }));

  /** A saved award group for the RFQ, found only under its tenant and RFQ id. */
  function awardsSaved(
    awards: unknown[] = [anAward()],
    group: Record<string, unknown> = {},
  ) {
    prisma.connectionEnabled = true;
    prisma.procDemandGroup.findFirst.mockImplementation(
      async ({ where }: any) =>
        where.tenantId === TENANT && where.sourceRfqId === 'rfq-1'
          ? {
              id: 'group-1',
              tenantId: TENANT,
              baseCurrency: 'USD',
              createdAt: new Date('2026-07-14T08:00:00.000Z'),
              excludedRfqLinesJson: null,
              demandAwards: awards,
              ...group,
            }
          : null,
    );
  }

  function rfqAsks(lines: unknown[], rfq: Record<string, unknown> = {}) {
    rfqs.getRfqWorkspace.mockResolvedValue({
      rfq: { ...rfqWorkspace.rfq, ...rfq },
      lines,
    });
  }

  // ── Reading ─────────────────────────────────────────────────────────────────

  describe('reading quotations', () => {
    it('shows the sample quotations when no database is configured', async () => {
      expect((await service.listQuotations()).length).toBeGreaterThan(0);
    });

    it('lists only the quotations in the asked status', async () => {
      await load(
        aQuotation({ id: 'qt-draft', quotationNo: 'QT-DRAFT' }),
        aQuotation({
          id: 'qt-accepted',
          quotationNo: 'QT-ACCEPTED',
          status: 'accepted',
        }),
      );

      const list = await service.listQuotations(
        undefined,
        undefined,
        'accepted',
      );

      expect(list.map((quotation) => quotation.id)).toEqual(['qt-accepted']);
    });

    it('answers 404 for an unknown quotation', async () => {
      await expect(service.getQuotationWorkspace('no-such-id')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('returns the current revision of a saved quotation', async () => {
      await load(aQuotation());

      const workspace = await view();

      expect(workspace.quotation.id).toBe(ID);
      expect(workspace.currentRevision.revisionNo).toBe(1);
    });

    it('reports the last revision actually sent, unchanged, not a newer draft', async () => {
      const record = aRevisedQuotation();
      const sent = record.revisions[1]!;
      delete sent.lines[0]!.rfqLineId;
      record.revisions[0]!.lines[0]!.unitPrice = 'USD 120.00';
      record.revisions[0]!.lines[0]!.lineTotal = 'USD 600.00';
      const sentHash = quotationRevisionSnapshotHash(sent);
      await load(record);

      const workspace = await view();

      expect(workspace.currentRevision).toMatchObject({
        revisionNo: 2,
        status: 'draft',
      });
      expect(workspace.lastSentRevision).toMatchObject({
        revisionId: `${ID}-r1`,
        revisionNo: 1,
        sentAt: '2026-08-10T10:00:00.000Z',
        currencyCode: 'USD',
        totalAmount: 'USD 500.00',
        lines: [{ lineTotal: 'USD 500.00' }],
      });
      // No invented rfqLineId or layout rows on history: either would change the
      // hash that approval and delivery are bound to.
      expect(workspace.lastSentRevision!.lines[0]).not.toHaveProperty(
        'rfqLineId',
      );
      expect(workspace.lastSentRevision).not.toHaveProperty('layoutRows');
      expect(quotationRevisionSnapshotHash(workspace.lastSentRevision!)).toBe(
        sentHash,
      );
    });

    it('does not call a never-sent draft sent because of the top-level status', async () => {
      await load(aQuotation({ status: 'sent' }));

      expect((await view()).lastSentRevision).toBeNull();
    });
  });

  // ── VAT ─────────────────────────────────────────────────────────────────────

  describe('choosing a VAT rule for a draft', () => {
    it('pins an active tenant rule, updates the tax totals and audits the choice', async () => {
      await load(aQuotation());
      vat.list.mockResolvedValue([countryRule]);

      const workspace = await service.updateVatRule(
        ID,
        vatCommand(await view(), COUNTRY_RULE_ID),
        actor,
      );

      expect(workspace.quotation.vatRuleId).toBe(COUNTRY_RULE_ID);
      expect(workspace.currentRevision.vat).toMatchObject({
        basis: 'rule_override',
        ruleId: COUNTRY_RULE_ID,
        label: 'VAT 18%',
        ratePct: 18,
      });
      expect(workspace.pricingPreview.vatAmount).toBe('USD 90.00');
      expect(workspace.pricingPreview.grandTotal).toBe('USD 590.00');
      expect(vat.list).toHaveBeenCalledWith(TENANT);
      expect(audit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'quotation.vat_rule_updated',
          entityId: ID,
          detail: expect.objectContaining({
            revisionNo: 1,
            vatRuleId: COUNTRY_RULE_ID,
            ratePct: 18,
          }),
        }),
      );
    });

    it.each([
      ['unknown or foreign', '3dd90d75-771f-443b-8174-9e3a70048cb1', true],
      ['inactive', COUNTRY_RULE_ID, false],
    ])(
      'gives the same refusal for an %s rule and changes nothing',
      async (_label, ruleId, isActive) => {
        await load(aQuotation());
        vat.list.mockResolvedValue([{ ...countryRule, isActive }]);
        const before = await view();

        await expect(
          service.updateVatRule(ID, vatCommand(before, ruleId), actor),
        ).rejects.toMatchObject({
          response: {
            code: 'VAT_RULE_NOT_AVAILABLE',
            message: 'Selected VAT rule is not available for this organization',
          },
        });

        expect(await view()).toEqual(before);
        expect(audit.recordEvent).not.toHaveBeenCalled();
      },
    );

    it.each(['sent', 'approved', 'pending_approval'] as const)(
      'refuses to change a %s revision, leaving its snapshot and hash intact',
      async (status) => {
        const record = aQuotation({ status });
        record.revisions[0]!.status = status;
        record.revisions[0]!.sentAt =
          status === 'sent' ? '2026-08-10T10:00:00.000Z' : null;
        record.revisions[0]!.vat = exportVat;
        await load(record);
        vat.list.mockResolvedValue([countryRule]);
        const before = await view();

        await expect(
          service.updateVatRule(ID, vatCommand(before, COUNTRY_RULE_ID), actor),
        ).rejects.toMatchObject({
          response: { code: 'QUOTATION_REVISION_NOT_EDITABLE' },
        });

        expect(await view()).toEqual(before);
        expect(audit.recordEvent).not.toHaveBeenCalled();
      },
    );

    it.each([
      [
        'a revision marked sent under a draft quotation',
        {},
        { status: 'sent', sentAt: '2026-08-10T10:00:00.000Z' },
      ],
      [
        'a draft revision that has a sent time',
        {},
        { sentAt: '2026-08-10T10:00:00.000Z' },
      ],
      ['a quotation in a released status', { status: 'accepted' }, {}],
      ['a requested approval state', { approvalState: 'requested' }, {}],
      ['an approved approval state', { approvalState: 'approved' }, {}],
      ['a requested approval', { approval: { state: 'requested' } }, {}],
      ['an approved approval', { approval: { state: 'approved' } }, {}],
    ])('refuses a VAT change on %s', async (_label, quotation, revision) => {
      const record = aQuotation(quotation as never);
      Object.assign(record.revisions[0]!, revision);
      await load(record);
      vat.list.mockResolvedValue([countryRule]);
      const before = await view();

      await expect(
        service.updateVatRule(ID, vatCommand(before, COUNTRY_RULE_ID), actor),
      ).rejects.toMatchObject({
        response: { code: 'QUOTATION_REVISION_NOT_EDITABLE' },
      });

      expect(await view()).toEqual(before);
    });

    it.each([
      ['revision id', { revisionId: `${ID}-r9` }],
      ['revision number', { revisionNo: 9 }],
      ['content hash', { baseSnapshotHash: '0'.repeat(64) }],
    ])('refuses a VAT change based on a stale %s', async (_label, stale) => {
      await load(aQuotation());
      vat.list.mockResolvedValue([countryRule]);
      const before = await view();

      await expect(
        service.updateVatRule(
          ID,
          { ...vatCommand(before, COUNTRY_RULE_ID), ...stale },
          actor,
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'STALE_QUOTATION_REVISION' }),
      });

      expect(await view()).toEqual(before);
    });

    it('changes only the new draft once a sent revision exists', async () => {
      const record = aRevisedQuotation();
      const sentHash = quotationRevisionSnapshotHash(record.revisions[1]!);
      await load(record);
      vat.list.mockResolvedValue([countryRule]);

      const workspace = await service.updateVatRule(
        ID,
        vatCommand(await view(), COUNTRY_RULE_ID),
        actor,
      );

      expect(workspace.currentRevision).toMatchObject({
        revisionNo: 2,
        status: 'draft',
        vat: { basis: 'rule_override', ruleId: COUNTRY_RULE_ID },
      });
      expect(workspace.quotation.status).toBe('partially_revised');
      expect(workspace.lastSentRevision!.vat).toEqual(exportVat);
      expect(quotationRevisionSnapshotHash(workspace.lastSentRevision!)).toBe(
        sentHash,
      );
    });

    it('clearing an override with no customer position leaves VAT undetermined, not zero-rated', async () => {
      const record = aQuotation({ vatRuleId: COUNTRY_RULE_ID });
      record.revisions[0]!.vat = pinnedVat(18, COUNTRY_RULE_ID);
      await load(record);

      const workspace = await service.updateVatRule(
        ID,
        vatCommand(await view(), null),
        actor,
      );

      expect(workspace.quotation.vatRuleId).toBeNull();
      expect(workspace.currentRevision.vat).toMatchObject({
        basis: 'undetermined',
        ruleId: null,
        ratePct: 0,
      });
      expect(workspace.pricingPreview.grandTotal).toBe(
        workspace.pricingPreview.subtotal,
      );
    });
  });

  describe('selectable VAT rules', () => {
    it('offers only the active rules of this tenant from the database', async () => {
      prisma.connectionEnabled = true;
      vatRules = [
        countryRule,
        { ...customerRule, isActive: false },
        { ...customerRule, id: 'foreign', tenantId: 'other' },
      ];

      await expect(service.listSelectableVatRules()).resolves.toEqual([
        countryRule,
      ]);
    });

    it('offers no inactive or unsaved built-in rule when no database is configured', async () => {
      vat.list.mockResolvedValue([
        countryRule,
        { ...customerRule, isActive: false },
        { ...countryRule, id: 'default-il-standard' },
      ]);

      await expect(service.listSelectableVatRules()).resolves.toEqual([
        countryRule,
      ]);
    });
  });

  describe('working out the VAT position of a saved quotation', () => {
    const customer = (vatRuleId: string | null, tenantId = TENANT) => ({
      id: 'customer-1',
      tenantId,
      countryCode: 'IL',
      vatRuleId,
    });
    const unpinned = (overrides = {}) =>
      withoutPinnedVat(
        aQuotation({ requesterCompanyId: 'customer-1', ...overrides }),
      );

    async function positionOnRead(record: QuotationRecord) {
      await load(record);
      prisma.connectionEnabled = true;
      return (await view()).currentRevision.vat;
    }

    it('uses the customer rule ahead of the country default', async () => {
      vatRules = [countryRule, customerRule];
      vat.list.mockResolvedValue([countryRule]);
      companies = [customer(CUSTOMER_RULE_ID)];

      expect(await positionOnRead(unpinned())).toMatchObject({
        basis: 'counterparty_rule',
        ruleId: CUSTOMER_RULE_ID,
        label: customerRule.label,
        ratePct: 5,
      });
    });

    it('applies the country default rule to a domestic customer with no rule of their own', async () => {
      vat.list.mockResolvedValue([
        { ...countryRule, id: 'not-default', isDefault: false },
        countryRule,
      ]);
      companies = [customer(null)];

      expect(await positionOnRead(unpinned())).toMatchObject({
        basis: 'domestic',
        ruleId: COUNTRY_RULE_ID,
        ratePct: 18,
      });
    });

    it('does not read a customer of another tenant', async () => {
      vatRules = [customerRule];
      vat.list.mockResolvedValue([countryRule]);
      companies = [customer(CUSTOMER_RULE_ID, 'other-tenant')];

      expect(await positionOnRead(unpinned())).toMatchObject({
        basis: 'undetermined',
        ratePct: 0,
      });
    });

    it('keeps an explicit quotation override ahead of the customer rule', async () => {
      vatRules = [countryRule, customerRule];
      companies = [customer(CUSTOMER_RULE_ID)];

      expect(
        await positionOnRead(unpinned({ vatRuleId: COUNTRY_RULE_ID })),
      ).toMatchObject({
        basis: 'rule_override',
        ruleId: COUNTRY_RULE_ID,
        ratePct: 18,
      });
    });

    it.each([
      ['missing', []],
      ['inactive', [{ ...customerRule, isActive: false }]],
      ['of another tenant', [{ ...customerRule, tenantId: 'other-tenant' }]],
    ])(
      'does not fall back to the country rule when the customer rule is %s',
      async (_label, rules) => {
        vatRules = [countryRule, ...rules];
        vat.list.mockResolvedValue([countryRule]);
        companies = [customer(CUSTOMER_RULE_ID)];

        expect(await positionOnRead(unpinned())).toMatchObject({
          basis: 'undetermined',
          ruleId: null,
          ratePct: 0,
        });
      },
    );

    it('does not replace a saved override whose rule has gone away with another rate', async () => {
      vat.list.mockResolvedValue([countryRule]);
      companies = [customer(null)];

      expect(
        await positionOnRead(unpinned({ vatRuleId: CUSTOMER_RULE_ID })),
      ).toMatchObject({ basis: 'undetermined', ruleId: null, ratePct: 0 });
    });

    it.each(['override', 'customer'])(
      'reports undetermined rather than a guess when the %s lookup fails',
      async (lookup) => {
        companies = [customer(null)];
        const record = unpinned(
          lookup === 'override' ? { vatRuleId: COUNTRY_RULE_ID } : {},
        );
        await load(record);
        prisma.connectionEnabled = true;
        prisma.vatRule.findFirst.mockRejectedValue(new Error('db down'));
        prisma.crmCompany.findFirst.mockRejectedValue(new Error('db down'));

        expect((await view()).currentRevision.vat).toMatchObject({
          basis: 'undetermined',
          ratePct: 0,
        });
      },
    );

    it('a failed rate lookup for a foreign customer is undetermined, not a zero-rated export', async () => {
      companies = [{ ...customer(null), countryCode: 'DE' }];
      vat.list.mockRejectedValue(new Error('db down'));

      expect(await positionOnRead(unpinned())).toMatchObject({
        basis: 'undetermined',
        ruleId: null,
        ratePct: 0,
      });
    });

    it('reading does not write the position into the snapshot an approval is bound to', async () => {
      companies = [customer(null)];
      vat.list.mockResolvedValue([countryRule]);
      const record = unpinned();
      const hash = quotationRevisionSnapshotHash(record.revisions[0]!);
      await load(record);
      prisma.connectionEnabled = true;

      const firstRead = await view();
      const secondRead = await view();

      expect(firstRead.currentRevision.vat).toBeDefined();
      expect(firstRead.currentRevisionSnapshotHash).toBe(hash);
      expect(secondRead.currentRevisionSnapshotHash).toBe(hash);
    });
  });

  describe('saving a VAT rule to the database', () => {
    it('saves the override and the draft snapshot together, and both survive a reload', async () => {
      const record = aQuotation();
      const row = connectSavedRow(record);
      vatRules = [countryRule];

      const workspace = await service.updateVatRule(
        ID,
        vatCommandFor(record, COUNTRY_RULE_ID),
        actor,
      );

      expect(row.vatRuleId).toBe(COUNTRY_RULE_ID);
      expect(row.revisionsJson[0].vat).toMatchObject({
        basis: 'rule_override',
        ruleId: COUNTRY_RULE_ID,
        ratePct: 18,
      });
      expect(workspace.quotation.vatRuleId).toBe(COUNTRY_RULE_ID);
      expect(workspace.pricingPreview.vatAmount).toBe('USD 90.00');

      await service.reloadFromDb();
      const reloaded = await view();
      expect(reloaded.quotation.vatRuleId).toBe(COUNTRY_RULE_ID);
      expect(reloaded.currentRevision.vat).toMatchObject({
        basis: 'rule_override',
        ruleId: COUNTRY_RULE_ID,
        ratePct: 18,
      });
    });

    it.each([
      ['inactive', { ...countryRule, isActive: false }],
      ['of another tenant', { ...countryRule, tenantId: 'other-tenant' }],
    ])('refuses a rule that is %s and saves nothing', async (_label, rule) => {
      const record = aQuotation();
      const row = connectSavedRow(record);
      const before = structuredClone(row);
      vatRules = [rule];

      await expect(
        service.updateVatRule(
          ID,
          vatCommandFor(record, COUNTRY_RULE_ID),
          actor,
        ),
      ).rejects.toMatchObject({
        response: { code: 'VAT_RULE_NOT_AVAILABLE' },
      });

      expect(row).toEqual(before);
    });

    it('clearing an override restores the customer rule without touching a sent revision', async () => {
      const record = aRevisedQuotation(
        { requesterCompanyId: 'customer-1', vatRuleId: COUNTRY_RULE_ID },
        pinnedVat(18, COUNTRY_RULE_ID),
        pinnedVat(18, COUNTRY_RULE_ID),
      );
      const sentBefore = structuredClone(record.revisions[1]);
      const row = connectSavedRow(record);
      vatRules = [countryRule, customerRule];
      companies = [
        {
          id: 'customer-1',
          tenantId: TENANT,
          countryCode: 'IL',
          vatRuleId: CUSTOMER_RULE_ID,
        },
      ];

      await service.updateVatRule(ID, vatCommandFor(record, null), actor);

      expect(row.vatRuleId).toBeNull();
      expect(row.revisionsJson[0].vat).toMatchObject({
        basis: 'counterparty_rule',
        ruleId: CUSTOMER_RULE_ID,
        ratePct: 5,
      });
      expect(row.revisionsJson[1]).toEqual(sentBefore);
    });

    it('clearing an override reads the country rate inside the transaction for a domestic customer', async () => {
      const record = aQuotation({
        requesterCompanyId: 'customer-1',
        vatRuleId: COUNTRY_RULE_ID,
      });
      record.revisions[0]!.vat = pinnedVat(99, COUNTRY_RULE_ID);
      const row = connectSavedRow(record);
      vatRules = [
        countryRule,
        { ...countryRule, id: 'foreign', tenantId: 'x' },
      ];
      companies = [
        {
          id: 'customer-1',
          tenantId: TENANT,
          countryCode: 'il',
          vatRuleId: null,
        },
      ];

      await service.updateVatRule(ID, vatCommandFor(record, null), actor);

      expect(row.revisionsJson[0].vat).toMatchObject({
        basis: 'domestic',
        ruleId: COUNTRY_RULE_ID,
        ratePct: 18,
      });
    });

    it.each([
      [
        'its revisions',
        (row: any) => {
          row.revisionsJson = [{ ...row.revisionsJson[0], subtotal: 'moved' }];
        },
      ],
      [
        'its participants',
        (row: any) => {
          row.participantsVersion += 1;
        },
      ],
    ])(
      'refuses the write when another writer changed %s after it was read',
      async (_label, change) => {
        const record = aQuotation();
        const row = connectSavedRow(record);
        vatRules = [countryRule];
        const read = prisma.salesQuotation.findUnique.getMockImplementation();
        prisma.salesQuotation.findUnique.mockImplementationOnce(
          async (args: any) => {
            const seen = await read(args);
            change(row);
            return seen;
          },
        );

        await expect(
          service.updateVatRule(
            ID,
            vatCommandFor(record, COUNTRY_RULE_ID),
            actor,
          ),
        ).rejects.toBeInstanceOf(ConflictException);
      },
    );

    it('refuses to overwrite a revision that is already released in the database', async () => {
      await load(aQuotation());
      connectSavedRow(aSentQuotation());

      await expect(service.recalculatePricing(ID, actor)).rejects.toThrow(
        'Released quotation revisions are immutable',
      );
    });
  });

  // ── Approval ────────────────────────────────────────────────────────────────

  describe('requesting approval', () => {
    const request = approvalRequest(
      'Margin exception requires commercial review',
    );

    it('moves the quotation to pending and captures requester, exact revision, policy and reason', async () => {
      await loadQuotationNeedingApproval();

      const workspace = await service.requestApproval(
        ID,
        request,
        actor,
        'request-key',
      );

      expect(workspace.quotation.status).toBe('pending_approval');
      expect(workspace.quotation.approvalState).toBe('requested');
      expect(workspace.currentRevision.status).toBe('pending_approval');
      expect(workspace.quotation.approval).toMatchObject({
        revisionId: request.revisionId,
        revisionNo: request.revisionNo,
        state: 'requested',
        requestedBy: {
          userId: actor.id,
          login: actor.login,
          displayName: actor.displayName,
        },
        reasonSnapshot: expect.stringContaining('Margin'),
        policySnapshot: expect.objectContaining({ approvalRequired: true }),
      });
    });

    it('can be requested on a quotation that did not need approval', async () => {
      await load(aQuotation());

      const workspace = await service.requestApproval(
        ID,
        approvalRequest(),
        actor,
        'request-key',
      );

      expect(workspace.quotation.status).toBe('pending_approval');
      expect(workspace.quotation.approvalState).toBe('requested');
    });

    it('rejects a stale snapshot of the same revision without change or audit', async () => {
      await loadQuotationNeedingApproval();
      const before = await view();

      await expect(
        service.requestApproval(
          ID,
          { ...request, revisionSnapshotHash: '0'.repeat(64) },
          actor,
          'stale-snapshot',
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'QUOTATION_APPROVAL_STALE_SNAPSHOT',
        }),
      });

      expect(await view()).toEqual(before);
      expect(audit.recordEvent).not.toHaveBeenCalled();
    });

    it.each([
      ['oversized', 'x'.repeat(1001)],
      ['control character', 'invalid\nreason'],
      ['HTML', '<strong>override</strong>'],
    ])('rejects a %s reason without change or audit', async (label, reason) => {
      await loadQuotationNeedingApproval();
      const before = await view();

      await expect(
        service.requestApproval(
          ID,
          { ...request, reason },
          actor,
          `invalid-reason-${label}`,
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'QUOTATION_APPROVAL_REASON_INVALID',
        }),
      });

      expect(await view()).toEqual(before);
      expect(audit.recordEvent).not.toHaveBeenCalled();
    });

    it('rejects unknown fields instead of hashing hidden caller data', async () => {
      await loadQuotationNeedingApproval();

      await expect(
        service.requestApproval(
          ID,
          { ...request, callerOverride: true } as never,
          actor,
          'unknown-field',
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'QUOTATION_APPROVAL_REQUEST_INVALID',
        }),
      });

      expect(audit.recordEvent).not.toHaveBeenCalled();
    });

    it('leaves the quotation as it was when the audit write fails', async () => {
      await loadQuotationNeedingApproval();
      audit.recordEvent.mockRejectedValueOnce(new Error('audit unavailable'));

      await expect(
        service.requestApproval(ID, request, actor, 'audit-failure'),
      ).rejects.toThrow('audit unavailable');

      const { quotation } = await view();
      expect(quotation.approvalState).toBe('required');
      expect(quotation.status).toBe('draft');
      expect(quotation.approval).toBeNull();
    });

    it('leaves the quotation as it was when the database transaction fails', async () => {
      await loadQuotationNeedingApproval();
      prisma.connectionEnabled = true;
      prisma.$transaction.mockRejectedValueOnce(
        new Error('quotation persistence unavailable'),
      );

      await expect(
        service.requestApproval(ID, request, actor, 'persistence-failure'),
      ).rejects.toThrow('quotation persistence unavailable');

      const { quotation } = await view();
      expect(quotation.approvalState).toBe('required');
      expect(quotation.status).toBe('draft');
      expect(quotation.approval).toBeNull();
    });

    it('lets only one of two different keys win, with one audit', async () => {
      await loadQuotationNeedingApproval();

      const outcomes = await Promise.allSettled([
        service.requestApproval(ID, request, actor, 'concurrent-a'),
        service.requestApproval(ID, request, actor, 'concurrent-b'),
      ]);

      expect(
        outcomes.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        outcomes.filter((result) => result.status === 'rejected'),
      ).toHaveLength(1);
      expect(audit.recordEvent).toHaveBeenCalledTimes(1);
    });
  });

  describe('deciding an approval', () => {
    const request = approvalRequest('Margin needs review');

    async function pendingApproval() {
      await loadQuotationNeedingApproval();
      await service.requestApproval(ID, request, actor, 'pending-request');
    }

    it('approving moves quotation and revision to approved', async () => {
      await pendingApproval();

      const workspace = await service.approveQuotation(
        ID,
        decision,
        approver,
        'approve-key',
      );

      expect(workspace.quotation.status).toBe('approved');
      expect(workspace.quotation.approvalState).toBe('approved');
      expect(workspace.currentRevision.status).toBe('approved');
    });

    it('lets any independent role holding quotation.approve decide', async () => {
      await pendingApproval();

      const workspace = await service.approveQuotation(
        ID,
        decision,
        {
          ...actor,
          id: 'user-3',
          roles: ['custom_approver'],
          permissions: [...actor.permissions, 'quotation.approve'],
        },
        'approve-custom-role',
      );

      expect(workspace.quotation.approvalState).toBe('approved');
      expect(workspace.quotation.approval?.decidedBy).toMatchObject({
        userId: 'user-3',
      });
    });

    it('refuses a role without quotation.approve', async () => {
      await pendingApproval();

      await expect(
        service.approveQuotation(
          ID,
          decision,
          { ...actor, id: 'user-3', roles: ['custom_approver'] },
          'approve-no-permission',
        ),
      ).rejects.toThrow(/authority/i);

      expect((await view()).quotation.approvalState).toBe('requested');
    });

    it('refuses the requester deciding their own request', async () => {
      await pendingApproval();

      await expect(
        service.approveQuotation(
          ID,
          decision,
          { ...approver, id: actor.id },
          'approve-self',
        ),
      ).rejects.toThrow(/own/i);

      expect((await view()).quotation.approvalState).toBe('requested');
    });

    it('refuses a decision on a stale revision', async () => {
      await pendingApproval();

      await expect(
        service.approveQuotation(
          ID,
          { revisionId: `${ID}-r0`, revisionNo: 1 },
          approver,
          'approve-stale',
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'QUOTATION_APPROVAL_STALE_REVISION',
        }),
      });
    });

    it('rejecting returns to draft and keeps the decision reason', async () => {
      await pendingApproval();

      const workspace = await service.rejectQuotationApproval(
        ID,
        { ...decision, reason: 'Margin needs correction' },
        approver,
        'reject-key',
      );

      expect(workspace.quotation.approval).toMatchObject({
        state: 'rejected',
        decidedBy: { userId: approver.id },
        decisionReason: 'Margin needs correction',
      });
      expect(workspace.quotation.status).toBe('draft');
    });

    it('rejecting requires a reason', async () => {
      await pendingApproval();

      await expect(
        service.rejectQuotationApproval(ID, decision, approver, 'no-reason'),
      ).rejects.toThrow(/reason is required/);

      expect((await view()).quotation.approvalState).toBe('requested');
    });

    it('refuses an unsafe decision reason and keeps the request pending', async () => {
      await pendingApproval();
      audit.recordEvent.mockClear();

      await expect(
        service.rejectQuotationApproval(
          ID,
          { ...decision, reason: '<script>not allowed</script>' },
          approver,
          'unsafe-reason',
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'QUOTATION_APPROVAL_REASON_INVALID',
        }),
      });

      expect((await view()).quotation.approvalState).toBe('requested');
      expect(audit.recordEvent).not.toHaveBeenCalled();
    });
  });

  describe('repeating an approval action with the same key', () => {
    const request = approvalRequest('Margin needs review');

    it('a repeated request gives the first answer with no second audit, even after the quotation moved on', async () => {
      await loadQuotationNeedingApproval();
      const original = await service.requestApproval(
        ID,
        request,
        actor,
        'stable-request',
      );

      const immediate = await service.requestApproval(
        ID,
        request,
        actor,
        'stable-request',
      );
      expect(immediate).toEqual(original);
      expect(audit.recordEvent).toHaveBeenCalledTimes(1);

      await service.approveQuotation(ID, decision, approver, 'later-approve');
      const replay = await service.requestApproval(
        ID,
        request,
        actor,
        'stable-request',
      );

      expect(replay).toEqual(original);
      expect(replay.quotation.approvalState).toBe('requested');
      expect((await view()).quotation.approvalState).toBe('approved');
    });

    it('a repeated approval gives the first answer after a later revision exists', async () => {
      await loadQuotationNeedingApproval();
      await service.requestApproval(ID, request, actor, 'request');
      const original = await service.approveQuotation(
        ID,
        decision,
        approver,
        'stable-approve',
      );
      await service.createRevision(ID, actor);

      const replay = await service.approveQuotation(
        ID,
        decision,
        approver,
        'stable-approve',
      );

      expect(replay).toEqual(original);
      expect(replay.quotation.currentRevisionNo).toBe(1);
      expect((await view()).quotation.currentRevisionNo).toBe(2);
    });

    it('a repeated rejection gives the first answer after a later re-request', async () => {
      await loadQuotationNeedingApproval();
      await service.requestApproval(ID, request, actor, 'request');
      const reject = { ...decision, reason: 'Correct the margin' };
      const original = await service.rejectQuotationApproval(
        ID,
        reject,
        approver,
        'stable-reject',
      );
      await service.requestApproval(ID, request, actor, 'later-request');

      const replay = await service.rejectQuotationApproval(
        ID,
        reject,
        approver,
        'stable-reject',
      );

      expect(replay).toEqual(original);
      expect(replay.quotation.approvalState).toBe('rejected');
      expect((await view()).quotation.approvalState).toBe('requested');
    });

    it('refuses the same key with a different request', async () => {
      await loadQuotationNeedingApproval();
      await service.requestApproval(ID, request, actor, 'stable-request');

      await expect(
        service.requestApproval(
          ID,
          approvalRequest('Different reason'),
          actor,
          'stable-request',
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'IDEMPOTENCY_CONFLICT' }),
      });
    });
  });

  // ── Revisions ───────────────────────────────────────────────────────────────

  describe('creating a revision', () => {
    it('adds the next-numbered draft and keeps the link to the RFQ line', async () => {
      const record = aSentQuotation();
      record.revisions[0]!.lines[0]!.rfqLineId = 'rfq-line-1';
      await load(record);

      const workspace = await service.createRevision(ID, actor);

      expect(workspace.quotation.currentRevisionNo).toBe(2);
      expect(workspace.revisions).toHaveLength(2);
      expect(workspace.currentRevision.status).toBe('draft');
      expect(workspace.currentRevision.lines[0]!.rfqLineId).toBe('rfq-line-1');
    });

    it('copies the awarded pricing basis and ignores a later pricing rule', async () => {
      const record = anAwardedQuotation({ status: 'sent' });
      record.revisions[0]!.status = 'sent';
      await load(record);
      pricing.getPricingForLine.mockResolvedValue(aPrice(160, 50));

      const workspace = await service.createRevision(ID, actor);

      expect(workspace.currentRevision.lines[0]!.pricingBasisSnapshot).toEqual(
        awardedPricingBasis(),
      );
      expect(workspace.currentRevision.lines[0]).toMatchObject({
        costPrice: 'USD 80.00',
        unitPrice: 'USD 100.00',
        lineTotal: 'USD 500.00',
      });
    });

    it('adds nothing to the cache or the RFQ when the write fails', async () => {
      const record = anAwardedQuotation({ status: 'sent' });
      record.revisions[0]!.status = 'sent';
      await load(record);
      const before = await view();
      prisma.connectionEnabled = true;
      prisma.salesQuotation.updateMany.mockRejectedValueOnce(
        new Error('quotation write failed'),
      );
      prisma.salesQuotation.findUnique.mockResolvedValue({
        id: ID,
        revisionsJson: [],
      });

      await expect(service.createRevision(ID, actor)).rejects.toThrow(
        'quotation write failed',
      );

      expect(await view()).toEqual(before);
      expect(rfqs.registerQuotation).not.toHaveBeenCalled();
    });

    it('keeps the presentation order and the structural row ids', async () => {
      const record = aSentQuotation();
      record.revisions[0]!.layoutRows = [
        { id: 'section-r1', type: 'section', text: 'Primary equipment' },
        { type: 'product', lineId: 'line-1' },
        { id: 'note-r1', type: 'note', text: 'Packed separately' },
      ];
      await load(record);

      const workspace = await service.createRevision(ID, actor);

      expect(workspace.currentRevision.layoutRows).toEqual([
        { id: 'section-r1', type: 'section', text: 'Primary equipment' },
        { type: 'product', lineId: 'line-1' },
        { id: 'note-r1', type: 'note', text: 'Packed separately' },
      ]);
    });
  });

  // ── Rows ────────────────────────────────────────────────────────────────────

  describe('editing rows: prices', () => {
    it('stores an explicit price and reason, recomputes totals and margin, and demands approval below cost', async () => {
      await load(aQuotation());

      const result = await saveRows([
        productRow({
          uom: 'pcs',
          priceOverride: { unitPrice: 70.12, reason: 'Revised supplier sheet' },
        }),
      ]);

      expect(result.currentRevision.lines[0]).toMatchObject({
        unitPrice: 'USD 70.12',
        lineTotal: 'USD 350.60',
        costPrice: 'USD 80.00',
        overridePrice: 'USD 70.12',
        overrideReason: 'Revised supplier sheet',
        overrideBy: actor.displayName,
        marginBand: 'thin',
        floorBreached: true,
      });
      expect(result.quotation.approvalRequired).toBe(true);
    });

    it('an explicit price survives a pricing recalculation', async () => {
      await load(aQuotation());
      await saveRows([
        productRow({
          priceOverride: { unitPrice: 70.12, reason: 'Revised supplier sheet' },
        }),
      ]);

      const recalculated = await service.recalculatePricing(ID, actor);

      expect(recalculated.currentRevision.lines[0]).toMatchObject({
        unitPrice: 'USD 70.12',
        overrideReason: 'Revised supplier sheet',
      });
    });

    it.each([0, -1, NaN, Infinity, 1.001, 1_000_000_001, '12.50'])(
      'rejects the override price %s without changing the line',
      async (unitPrice) => {
        await load(aQuotation());
        const before = await view();

        await expect(
          saveRows([
            productRow({ priceOverride: { unitPrice, reason: 'Correction' } }),
          ]),
        ).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'QUOTATION_LINE_PRICE_INVALID',
          }),
        });

        expect(await view()).toEqual(before);
      },
    );

    it('an override needs a reason', async () => {
      await load(aQuotation());
      const before = await view();

      await expect(
        saveRows([
          productRow({ priceOverride: { unitPrice: 90, reason: ' ' } }),
        ]),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'QUOTATION_ROW_TEXT_INVALID',
        }),
      });

      expect(await view()).toEqual(before);
    });

    it('awarded pricing cannot be overridden', async () => {
      await load(anAwardedQuotation());
      const before = await view();

      await expect(
        saveRows([
          productRow({
            priceOverride: { unitPrice: 90, reason: 'Correction' },
          }),
        ]),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'QUOTATION_AWARDED_LINES_LOCKED',
        }),
      });

      expect(await view()).toEqual(before);
    });

    it('accepts an explicit sale price on a new catalog row, ignoring the estimator', async () => {
      await load(aQuotation());
      prisma.catalogProduct.findFirst.mockResolvedValue({
        id: PRODUCT_ID,
        defaultName: 'Chosen catalog product',
        baseUomCode: 'pcs',
        costPrice: { toString: () => '80' },
        costCurrencyCode: 'USD',
      });
      pricing.getPricingForLine.mockResolvedValue(aPrice(999));

      const workspace = await saveRows([
        productRow({ uom: 'pcs' }),
        {
          type: 'product',
          productId: PRODUCT_ID,
          requestedText: 'Exact catalog sale',
          quantity: 2.5,
          uom: 'pcs',
          customerPrice: {
            unitPrice: 70.12,
            reason: 'Explicit selling decision',
          },
        },
      ]);

      expect(workspace.currentRevision.lines[1]).toMatchObject({
        productId: PRODUCT_ID,
        unitPrice: 'USD 70.12',
        lineTotal: 'USD 175.30',
        overrideReason: 'Explicit selling decision',
        floorBreached: true,
      });
      expect(workspace.quotation.approvalRequired).toBe(true);
    });

    it('refuses an explicit sale price on an existing line', async () => {
      await load(aQuotation());

      await expect(
        saveRows([
          productRow({
            customerPrice: { unitPrice: 70, reason: 'Not a new line' },
          }),
        ]),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'QUOTATION_NEW_CATALOG_PRICE_REQUIRED',
        }),
      });
    });

    it('prices a catalog product from its own cost, converted by the server, and alerts on low margin only', async () => {
      const record = aQuotation();
      record.revisions[0]!.lines[0]!.rfqLineId = 'rfq-line-1';
      await load(record);
      prisma.catalogProduct.findFirst.mockImplementation(
        async ({ where }: any) =>
          where.id === PRODUCT_ID &&
          where.tenantId === TENANT &&
          where.isActive === true
            ? {
                id: PRODUCT_ID,
                defaultName: 'XLSX matched machine',
                baseUomCode: 'unit',
                costPrice: { toString: () => '72.50' },
                costCurrencyCode: 'EUR',
              }
            : null,
      );
      currencies.convertCross.mockImplementation(
        async (amount: number, from: string, to: string) =>
          amount === 72.5 && from === 'EUR' && to === 'USD' ? 80 : NaN,
      );

      const workspace = await saveRows([
        productRow({
          productId: PRODUCT_ID,
          requestedText: 'Imported machine',
          quantity: 2,
          uom: 'pcs',
        }),
      ]);

      expect(workspace.currentRevision.lines[0]).toMatchObject({
        productId: PRODUCT_ID,
        productName: 'XLSX matched machine',
        uom: 'unit',
        costPrice: 'USD 80.00',
        unitPrice: 'USD 100.00',
        lineTotal: 'USD 200.00',
        pricingBasisSource: 'catalog_product',
        rfqLineId: 'rfq-line-1',
      });
      expect(alerts.createAlert).not.toHaveBeenCalled();
    });

    it.each([
      [
        'wrong-tenant or inactive product',
        null,
        'QUOTATION_PRODUCT_NOT_AVAILABLE',
      ],
      [
        'product without a cost',
        {
          id: PRODUCT_ID,
          defaultName: 'No cost',
          baseUomCode: 'pcs',
          costPrice: null,
          costCurrencyCode: null,
        },
        'QUOTATION_PRODUCT_COST_REQUIRED',
      ],
    ])('saves nothing for a %s', async (_label, product, code) => {
      await load(aQuotation());
      const before = await view();
      prisma.catalogProduct.findFirst.mockResolvedValue(product);

      await expect(
        saveRows([
          {
            type: 'product',
            productId: PRODUCT_ID,
            requestedText: 'Imported machine',
            quantity: 1,
          },
        ]),
      ).rejects.toMatchObject({ response: expect.objectContaining({ code }) });

      expect(await view()).toEqual(before);
    });
  });

  describe('editing rows: layout', () => {
    it('a revision saved before layouts existed reads as one product row per line, without writing them', async () => {
      const record = aQuotation();
      const hash = quotationRevisionSnapshotHash(record.revisions[0]!);
      await load(record);

      const workspace = await view();

      expect(workspace.currentRevision.layoutRows).toEqual([
        { type: 'product', lineId: 'line-1' },
      ]);
      expect(workspace.currentRevisionSnapshotHash).toBe(hash);
    });

    it('keeps the exact mixed order, audits the counts, and structural rows do not affect totals', async () => {
      const record = aQuotation();
      record.revisions[0]!.lines.push({
        id: 'line-2',
        requestedText: 'Widget B',
        productName: 'Widget B',
        quantity: 2,
        uom: 'pcs',
        costPrice: 'USD 40.00',
        unitPrice: 'USD 50.00',
        lineTotal: 'USD 100.00',
        marginBand: 'healthy',
      });
      await load(record);

      const workspace = await saveRows([
        { type: 'section', text: 'Main equipment' },
        productRow({
          lineId: 'line-2',
          requestedText: 'Widget B',
          quantity: 2,
        }),
        { type: 'note', text: 'Ship this group together' },
        productRow(),
      ]);

      expect(workspace.currentRevision.layoutRows).toEqual([
        {
          id: expect.any(String),
          type: 'section',
          text: 'Main equipment',
        },
        { type: 'product', lineId: 'line-2' },
        {
          id: expect.any(String),
          type: 'note',
          text: 'Ship this group together',
        },
        { type: 'product', lineId: 'line-1' },
      ]);
      expect(workspace.currentRevision.lines.map((line) => line.id)).toEqual([
        'line-2',
        'line-1',
      ]);
      expect(workspace.currentRevision.subtotal).toBe('USD 600.00');
      expect(workspace.currentRevision.totalAmount).toBe('USD 600.00');
      expect(audit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'quotation.lines_updated',
          detail: expect.objectContaining({
            productCount: 2,
            sectionCount: 1,
            noteCount: 1,
          }),
        }),
      );
    });

    it('a product row with no line id replaces the old line and gets a non-zero server estimate', async () => {
      await load(aQuotation());

      const workspace = await saveRows([
        { type: 'section', text: 'Replacement product' },
        {
          type: 'product',
          requestedText: 'New product',
          quantity: 3,
          uom: 'pcs',
        },
      ]);

      const line = workspace.currentRevision.lines[0]!;
      expect(workspace.currentRevision.lines).toHaveLength(1);
      expect(line.id).not.toBe('line-1');
      expect(workspace.currentRevision.layoutRows![1]).toEqual({
        type: 'product',
        lineId: line.id,
      });
      expect(line.unitPrice).toBe('USD 100.00');
      expect(line.pricingBasisSource).toBe('server_estimate');
    });

    it('editing a line keeps its source RFQ line and reprices its total', async () => {
      const record = aQuotation();
      record.revisions[0]!.lines[0]!.rfqLineId = 'rfq-line-1';
      await load(record);

      const workspace = await saveRows([
        productRow({
          requestedText: 'Widget A revised',
          quantity: 6,
          uom: 'pcs',
        }),
      ]);

      expect(workspace.currentRevision.lines[0]).toMatchObject({
        rfqLineId: 'rfq-line-1',
        requestedText: 'Widget A revised',
        quantity: 6,
        lineTotal: 'USD 600.00',
      });
    });

    it.each([
      ['a duplicate product reference', [productRow(), productRow()]],
      ['a line from another revision', [productRow({ lineId: 'line-other' })]],
      ['an empty section', [{ type: 'section', text: '   ' }, productRow()]],
      [
        'a foreign structural id',
        [{ type: 'section', id: 'foreign', text: 'Foreign' }, productRow()],
      ],
      ['a negative quantity', [productRow({ quantity: -1 })]],
      [
        'a malformed catalog product id',
        [productRow({ lineId: undefined, productId: 'not-a-uuid' })],
      ],
    ])('rejects %s and saves nothing', async (_label, rows) => {
      await load(aQuotation());
      const before = await view();

      await expect(saveRows(rows)).rejects.toBeInstanceOf(BadRequestException);

      expect(await view()).toEqual(before);
    });

    it('rejects a structural id used twice', async () => {
      const record = aQuotation();
      record.revisions[0]!.layoutRows = [
        { id: 'section-1', type: 'section', text: 'Original' },
        { type: 'product', lineId: 'line-1' },
      ];
      await load(record);
      const before = await view();

      await expect(
        saveRows([
          { id: 'section-1', type: 'section', text: 'First' },
          { id: 'section-1', type: 'note', text: 'Second' },
          productRow(),
        ]),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(await view()).toEqual(before);
    });

    it('accepts exactly 1000 rows and rejects 1001', async () => {
      const notes = (count: number) =>
        Array.from({ length: count }, (_, index) => ({
          type: 'note',
          text: `Note ${index + 1}`,
        }));
      await load(aQuotation());

      await expect(
        saveRows([...notes(1000), productRow()]),
      ).rejects.toBeInstanceOf(BadRequestException);

      const workspace = await saveRows([...notes(999), productRow()]);
      expect(workspace.currentRevision.layoutRows).toHaveLength(1000);
    });

    it('rejects unknown fields on the command', async () => {
      await load(aQuotation());
      const command = await rowsCommand([productRow()]);

      await expect(
        service.updateRevisionRows(
          ID,
          { ...(command as object), callerPrice: 'USD 0.01' } as never,
          actor,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('editing rows: concurrent and repeated saves', () => {
    it('refuses a command based on a stale revision hash', async () => {
      await load(aQuotation());
      const command = await rowsCommand([productRow()]);

      await expect(
        service.updateRevisionRows(
          ID,
          { ...(command as object), baseSnapshotHash: '0'.repeat(64) } as never,
          actor,
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'STALE_QUOTATION_REVISION' }),
      });
    });

    it('of two saves on one base revision, one wins and the other is told it is stale', async () => {
      await load(aQuotation());
      const base = (await rowsCommand([])) as object;
      const save = (text: string) =>
        service.updateRevisionRows(
          ID,
          {
            ...base,
            rows: [{ type: 'section', text }, productRow()],
          } as never,
          actor,
        );

      const outcomes = await Promise.allSettled([
        save('First'),
        save('Second'),
      ]);

      expect(
        outcomes.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      const rejection = outcomes.find(
        (result) => result.status === 'rejected',
      ) as PromiseRejectedResult;
      expect(rejection.reason).toBeInstanceOf(ConflictException);
      expect(rejection.reason.getResponse()).toMatchObject({
        code: 'STALE_QUOTATION_REVISION',
      });
    });

    const editedRow = productRow({ quantity: 6 });

    function saveWithKey(idempotency: IdempotencyService, command: unknown) {
      return idempotency.run(
        {
          tenantId: TENANT,
          userId: actor.id,
          key: 'rows-key',
          method: 'PATCH',
          path: `/quotations/${ID}/rows`,
          requestBody: command,
        },
        () => service.updateRevisionRows(ID, command as never, actor),
      );
    }
    const anIdempotencyService = () =>
      new IdempotencyService({ connectionEnabled: false } as PrismaService);

    it.each([
      [
        'STALE_QUOTATION_REVISION',
        (command: any) => ({ ...command, baseSnapshotHash: '0'.repeat(64) }),
      ],
      [
        'QUOTATION_ROWS_COMMAND_INVALID',
        ({ rows: _rows, ...command }: any) => command,
      ],
      ['QUOTATION_ROWS_INVALID', (command: any) => ({ ...command, rows: [] })],
      [
        'QUOTATION_ROW_INVALID',
        (command: any) => ({ ...command, rows: [null] }),
      ],
      [
        'QUOTATION_LINE_STALE',
        (command: any) => ({
          ...command,
          rows: [{ ...editedRow, lineId: 'foreign-line' }],
        }),
      ],
      [
        'QUOTATION_LINE_DUPLICATE',
        (command: any) => ({ ...command, rows: [editedRow, editedRow] }),
      ],
      [
        'QUOTATION_PRODUCT_ROW_REQUIRED',
        (command: any) => ({
          ...command,
          rows: [{ type: 'note', text: 'Only a note' }],
        }),
      ],
    ])(
      '%s releases the key, so the corrected save with the same key commits',
      async (code, spoil) => {
        await load(aQuotation());
        const before = await view();
        const idempotency = anIdempotencyService();
        const command = await rowsCommand([editedRow]);

        await expect(
          saveWithKey(idempotency, spoil(command)),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code }),
        });
        expect(await view()).toEqual(before);

        const corrected = await saveWithKey(idempotency, command);
        expect(corrected.replayed).toBe(false);
        expect(corrected.response.currentRevision.lines[0]).toMatchObject({
          id: 'line-1',
          quantity: 6,
        });
      },
    );

    it('a revision no longer editable releases the key, so a retry gets the same real answer', async () => {
      const record = aQuotation();
      record.revisions[0]!.status = 'superseded' as never;
      await load(record);
      const idempotency = anIdempotencyService();
      const command = await rowsCommand([editedRow]);

      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(saveWithKey(idempotency, command)).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'QUOTATION_REVISION_NOT_EDITABLE',
          }),
        });
      }
    });

    it('keeps the key reserved after a failure whose outcome is unknown', async () => {
      await load(aQuotation());
      const idempotency = anIdempotencyService();
      const command = await rowsCommand([editedRow]);
      prisma.connectionEnabled = true;
      prisma.$transaction.mockRejectedValueOnce(
        new Error('write outcome unknown'),
      );

      await expect(saveWithKey(idempotency, command)).rejects.toThrow(
        'write outcome unknown',
      );
      await expect(saveWithKey(idempotency, command)).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'IDEMPOTENCY_KEY_IN_PROGRESS',
        }),
      });
    });

    it.each([
      [
        'a participants change without a database',
        () => service.updateParticipants(ID, {} as never, actor),
        409,
      ],
      [
        'a stale approval request',
        () =>
          service.requestApproval(
            ID,
            { ...approvalRequest('Below floor'), revisionId: `${ID}-r9` },
            actor,
            'approval-key',
          ),
        409,
      ],
      [
        'an approval request with a blank key',
        () => service.requestApproval(ID, approvalRequest(), actor, ' '),
        400,
      ],
    ])('%s releases the key', async (_label, attempt, status) => {
      await load(aQuotation());
      const idempotency = anIdempotencyService();
      const context = {
        tenantId: TENANT,
        userId: actor.id,
        key: 'decision-key',
        method: 'POST',
        path: `/quotations/${ID}`,
        requestBody: {},
      };

      for (let count = 0; count < 2; count++) {
        await expect(idempotency.run(context, attempt)).rejects.toMatchObject({
          status,
        });
      }
    });
  });

  describe('editing rows on awarded pricing', () => {
    it('refuses a quantity change and leaves the award basis alone', async () => {
      await load(anAwardedQuotation());
      const before = await view();

      await expect(
        saveRows([
          productRow({
            requestedText: 'Edited description',
            quantity: 6,
            uom: 'pcs',
          }),
        ]),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(await view()).toEqual(before);
    });

    it('refuses adding a line beside an awarded one', async () => {
      await load(anAwardedQuotation());

      await expect(
        saveRows([
          productRow(),
          { type: 'product', requestedText: 'Extra', quantity: 1 },
        ]),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'QUOTATION_AWARDED_LINES_LOCKED',
        }),
      });
    });

    it('allows changing only the description of an awarded line', async () => {
      await load(anAwardedQuotation());

      const workspace = await saveRows([
        productRow({ requestedText: 'Better description' }),
      ]);

      expect(workspace.currentRevision.lines[0]).toMatchObject({
        requestedText: 'Better description',
        unitPrice: 'USD 100.00',
        pricingBasisSnapshot: { plannedUnitPrice: '100' },
      });
    });
  });

  // ── Pricing and approval flag ───────────────────────────────────────────────

  describe('recalculating prices', () => {
    it('a thin margin demands approval and raises an alert', async () => {
      await load(aQuotation());
      pricing.getPricingForLine.mockResolvedValueOnce(aPrice(86, 8, true));

      const workspace = await service.recalculatePricing(ID, actor);

      expect(workspace.quotation.approvalRequired).toBe(true);
      expect(workspace.pricingPreview.approvalReason).toContain('thin margin');
      expect(alerts.createAlert).toHaveBeenCalledTimes(1);
    });

    it('healthy margins under the amount threshold need no approval and no alert', async () => {
      await load(aQuotation());

      const workspace = await service.recalculatePricing(ID, actor);

      expect(workspace.quotation.approvalRequired).toBe(false);
      expect(workspace.quotation.approvalState).toBe('not required');
      expect(alerts.createAlert).not.toHaveBeenCalled();
    });

    it.each([
      [199.98, false],
      [200, true],
    ])(
      'a total of 5 x %s against the 1000 threshold: approval required %s',
      async (sellingPrice, approvalRequired) => {
        await load(aQuotation());
        pricing.getPricingForLine.mockResolvedValueOnce(aPrice(sellingPrice));

        const workspace = await service.recalculatePricing(ID, actor);

        expect(workspace.quotation.approvalRequired).toBe(approvalRequired);
      },
    );

    it('changes nothing and alerts nobody when the write fails', async () => {
      await load(anAwardedQuotation());
      const before = await view();
      prisma.connectionEnabled = true;
      prisma.salesQuotation.findUnique.mockResolvedValue({
        id: ID,
        revisionsJson: [],
      });
      prisma.salesQuotation.updateMany.mockRejectedValueOnce(
        new Error('quotation write failed'),
      );

      await expect(service.recalculatePricing(ID, actor)).rejects.toThrow(
        'quotation write failed',
      );

      expect(await view()).toEqual(before);
      expect(alerts.createAlert).not.toHaveBeenCalled();
    });
  });

  // ── Creating from an RFQ ────────────────────────────────────────────────────

  describe('creating a quotation from an RFQ', () => {
    it('refuses to invent prices when the RFQ has no awarded supplier basis', async () => {
      prisma.connectionEnabled = true;

      await expect(service.createFromRfq('rfq-1', actor)).rejects.toMatchObject(
        {
          response: expect.objectContaining({
            code: 'QUOTATION_PRICING_BASIS_REQUIRED',
          }),
        },
      );

      expect(await service.listQuotations()).toHaveLength(0);
      expect(rfqs.applyQuotationLinkToCache).not.toHaveBeenCalled();
    });

    it('creates a draft linked to the RFQ, with its customer and source line ids', async () => {
      awardsSaved();

      const workspace = await service.createFromRfq('rfq-1', actor);

      expect(workspace.quotation.status).toBe('draft');
      expect(workspace.quotation.linkedRfqId).toBe('rfq-1');
      expect(workspace.quotation.requesterCompanyName).toBe('TestCo');
      expect(workspace.currentRevision.revisionNo).toBe(1);
      expect(workspace.currentRevision.lines).toHaveLength(1);
      expect(workspace.currentRevision.lines[0]!.rfqLineId).toBe('line-1');
      expect(workspace.lastSentRevision).toBeNull();
      expect(rfqs.applyQuotationLinkToCache).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['falls back to EXW Haifa without an RFQ incoterm', {}, 'EXW Haifa'],
      [
        'carries the RFQ incoterm and named place',
        { incotermCode: 'FCA', incotermPlace: 'Haifa Port, Israel' },
        'FCA Haifa Port, Israel',
      ],
    ])('%s', async (_label, rfq, incoterm) => {
      awardsSaved();
      rfqAsks(rfqWorkspace.lines, rfq);

      const workspace = await service.createFromRfq('rfq-1', actor);

      expect(workspace.currentRevision.incoterm).toBe(incoterm);
    });

    it('returns the existing quotation when one already links to the RFQ', async () => {
      await load(aQuotation({ linkedRfqId: 'rfq-1' }));

      const workspace = await service.createFromRfq('rfq-1', actor);

      expect(workspace.quotation.id).toBe(ID);
      expect(await service.listQuotations()).toHaveLength(1);
    });

    it('two conversions at once give one quotation', async () => {
      awardsSaved();

      const [first, second] = await Promise.all([
        service.createFromRfq('rfq-1', actor),
        service.createFromRfq('rfq-1', actor),
      ]);

      expect(first.quotation.id).toBe(second.quotation.id);
      expect(await service.listQuotations()).toHaveLength(1);
    });

    it('leaves no orphan quotation when the RFQ link write fails in the same transaction', async () => {
      awardsSaved();
      rfqs.persistQuotationLinkTx.mockRejectedValueOnce(
        new Error('rfq link write failed'),
      );

      await expect(service.createFromRfq('rfq-1', actor)).rejects.toThrow(
        'rfq link write failed',
      );

      expect(await service.listQuotations()).toHaveLength(0);
      expect(rfqs.applyQuotationLinkToCache).not.toHaveBeenCalled();
    });
  });

  describe('demand the buyer excluded from sourcing', () => {
    const twoLines = [...rfqWorkspace.lines, secondRfqLine];

    it('stays visible on the quotation but out of priced lines and totals', async () => {
      const excluded = {
        rfqLineId: 'line-2',
        requestedText: 'Widget B',
        reason: 'Not available for this offer',
      };
      awardsSaved([anAward()], { excludedRfqLinesJson: [excluded] });
      rfqAsks(twoLines);

      const workspace = await service.createFromRfq('rfq-1', actor);

      expect(
        workspace.currentRevision.lines.map((line) => line.rfqLineId),
      ).toEqual(['line-1']);
      expect(workspace.currentRevision.notOfferedLines).toEqual([excluded]);
      expect(workspace.currentRevision.totalAmount).toBe('USD 1000.00');
      expect(workspace.currentRevisionSnapshotHash).toBeTruthy();
    });

    it.each([
      [
        'names a line with a different text',
        {
          rfqLineId: 'line-2',
          requestedText: 'Wrong item',
          reason: 'No offer',
        },
      ],
      [
        'also marks an awarded line',
        { rfqLineId: 'line-1', requestedText: 'Widget A', reason: 'No offer' },
      ],
    ])('rejects a snapshot that %s', async (_label, entry) => {
      awardsSaved([anAward()], { excludedRfqLinesJson: [entry] });
      rfqAsks(twoLines);

      await expect(service.createFromRfq('rfq-1', actor)).rejects.toThrow(
        'Sourcing exclusion does not match RFQ lines and awards',
      );

      expect(await service.listQuotations()).toHaveLength(0);
    });
  });

  describe('pricing from the supplier award', () => {
    it('uses the awarded cost in the group base currency and snapshots its provenance', async () => {
      awardsSaved([anAward({ unitPriceBase: 72, baseCurrency: 'EUR' })], {
        baseCurrency: 'EUR',
      });
      pricing.getPricingForLine.mockResolvedValueOnce({
        sellingPrice: 90,
        markupPct: 25,
        marginPct: 20,
        belowMinMargin: false,
        appliedRule: {
          ruleId: 'rule-client-1',
          ruleName: 'Client markup',
          scopeType: 'client',
          ruleType: 'markup_pct',
          ruleValue: '25',
          computedMarkupPct: 25,
        },
      });

      const workspace = await service.createFromRfq('rfq-1', actor);

      const line = workspace.currentRevision.lines[0]!;
      expect(workspace.quotation.currencyCode).toBe('EUR');
      expect(workspace.quotation.validUntil).toBe('2099-08-31T23:59:59.000Z');
      expect(line.costPrice).toBe('EUR 72.00');
      expect(line.unitPrice).toBe('EUR 90.00');
      expect(line.lineTotal).toBe('EUR 900.00');
      expect(line.pricingBasisSnapshot).toMatchObject({
        source: 'proc_demand_award',
        quotationCurrency: 'EUR',
        quotationUnitCost: '72',
        appliedMarkupPct: 25,
        plannedMarginPct: 20,
        plannedMarginAmount: 'EUR 180.00',
        appliedRule: { ruleId: 'rule-client-1', ruleValue: '25' },
        awards: [
          {
            awardId: 'award-1',
            supplierCompanyId: 'supplier-1',
            supplierName: 'Awarded Supplier',
            supplierReference: 'SUP-REF-42',
            offerId: 'offer-1',
            offerNo: 'OFF-001',
            offerLineId: 'offer-line-1',
            nativeCurrency: 'USD',
            nativeUnitCost: '80',
            baseCurrency: 'EUR',
            baseUnitCost: '72',
            quotationCurrency: 'EUR',
            quotationUnitCost: '72',
            nativeToBaseFxRate: '0.90000000',
            nativeToBaseFxSource: 'proc_demand_award.unitPriceBase',
            nativeToBaseFxCapturedAt: '2026-07-14T09:00:00.000Z',
            baseToQuotationFxRate: '1.00000000',
            baseToQuotationFxSource: 'identity',
            supplierValidUntil: '2099-08-31T23:59:59.000Z',
          },
        ],
      });
    });

    it('preserves the recorded supplier grid in quotation revisions and withholds it from a terms-only reader', async () => {
      const schedule = { mode: 'graduated' as const, tiers: [{ fromQuantity: '1', unitPrice: '12.5' }, { fromQuantity: '10', unitPrice: '11' }] };
      const basis = supplierTierBasis(schedule, '10', 'USD', 'USD', '1');
      awardsSaved([anAward({ unitPrice: basis.effectiveUnitPrice, unitPriceBase: basis.effectiveUnitPrice, tierPricingBasis: basis })]);
      const { quotation } = await service.createFromRfq('rfq-1', actor);
      const limited = await service.getQuotationWorkspace(quotation.id, { ...actor, permissions: ['pricing.supplier_terms.read'] });
      expect(limited.currentRevision.lines[0]?.pricingBasisSnapshot?.awards[0]?.tierPricingBasis).toBeNull();
      const saved = await service.getQuotationWorkspace(quotation.id);
      const accepted = await service.getRevisionSupplierTiers(quotation.id, saved.currentRevision.revisionId, { ...actor, permissions: [...actor.permissions, 'quotation.read'] });
      expect(accepted[0]?.awards[0]?.tierPricingBasis).toEqual(basis);
      await expect(service.getRevisionSupplierTiers(quotation.id, saved.currentRevision.revisionId, { ...actor, permissions: ['quotation.read', 'pricing.supplier_terms.read'] })).rejects.toMatchObject({ status: 403 });
      expect(saved.currentRevision.lines[0]?.pricingBasisSnapshot?.awards[0]?.tierPricingBasis).toEqual(basis);
      expect(saved.currentRevision.lines[0]?.pricingBasisSnapshot?.quotationUnitCost).toBe('12.35');
    });

    it('hides award cost and margin from a caller without pricing permissions, and not from internal callers', async () => {
      awardsSaved();
      const { quotation } = await service.createFromRfq('rfq-1', actor);

      const restricted = await service.getQuotationWorkspace(quotation.id, {
        ...actor,
        permissions: [],
      });
      const internal = await service.getQuotationWorkspace(quotation.id);

      const hidden = restricted.currentRevision.lines[0]!.pricingBasisSnapshot!;
      expect(hidden.quotationUnitCost).toBeNull();
      expect(hidden.awards).toBeNull();
      expect(hidden.plannedMarginPct).toBeNull();
      const visible = internal.currentRevision.lines[0]!.pricingBasisSnapshot!;
      expect(visible.quotationUnitCost).toBe('80');
      expect(visible.awards[0]!.supplierName).toBe('Awarded Supplier');
    });

    it('weights the cost of two awards, rounds to six places, and keeps the earliest validity instant', async () => {
      rfqAsks([{ ...rfqWorkspace.lines[0]!, quantity: 1 }]);
      awardsSaved([
        anAward({
          id: 'award-a',
          quantity: 0.333333,
          unitPrice: 1.234567,
          unitPriceBase: 1.234567,
          validUntil: new Date('2099-08-31T00:30:00+03:00'),
        }),
        anAward({
          id: 'award-b',
          quantity: 0.666667,
          unitPrice: 7.654321,
          unitPriceBase: 7.654321,
          validUntil: new Date('2099-08-30T23:45:00.000Z'),
        }),
      ]);
      pricing.getPricingForLine.mockResolvedValueOnce(aPrice(8, 31));

      const workspace = await service.createFromRfq('rfq-1', actor);

      expect(pricing.getPricingForLine.mock.calls[0]![0]).toBe(5.514405);
      expect(
        workspace.currentRevision.lines[0]!.pricingBasisSnapshot!
          .quotationUnitCost,
      ).toBe('5.514405');
      expect(workspace.quotation.validUntil).toBe('2099-08-30T21:30:00.000Z');
      expect(workspace.currentRevision.validUntil).toBe(
        '2099-08-30T21:30:00.000Z',
      );
    });

    it('rounds an exact tie in the weighted cost half up', async () => {
      rfqAsks([{ ...rfqWorkspace.lines[0]!, quantity: 1 }]);
      awardsSaved([
        anAward({ id: 'a', quantity: 0.5, unitPrice: 1, unitPriceBase: 1 }),
        anAward({
          id: 'b',
          quantity: 0.5,
          unitPrice: 1.000001,
          unitPriceBase: 1.000001,
        }),
      ]);
      pricing.getPricingForLine.mockResolvedValueOnce(aPrice(2, 50));

      const workspace = await service.createFromRfq('rfq-1', actor);

      // 0.5 x 1.000000 + 0.5 x 1.000001 = 1.0000005: half up gives 1.000001,
      // truncation and half even give 1.000000.
      expect(pricing.getPricingForLine.mock.calls[0]![0]).toBe(1.000001);
      expect(
        workspace.currentRevision.lines[0]!.pricingBasisSnapshot!
          .quotationUnitCost,
      ).toBe('1.000001');
    });

    it.each([
      [
        'no supplier validity',
        { validUntil: null },
        'Supplier validity is missing for awarded offer line offer-line-1',
      ],
      [
        'expired supplier validity',
        { validUntil: new Date('2020-01-01T00:00:00.000Z') },
        'Supplier pricing basis expired for awarded offer line offer-line-1',
      ],
      [
        'less quantity than the RFQ asks',
        { quantity: 5 },
        'Awarded pricing basis is incomplete for RFQ line line-1: awarded 5 of 10',
      ],
      [
        'no base cost',
        { unitPriceBase: null },
        'Awarded offer line offer-line-1 has no safe cost snapshot',
      ],
      [
        'a base currency unlike the quotation',
        { baseCurrency: 'EUR' },
        'has EUR base currency but quotation basis is USD',
      ],
      [
        'no supplier behind the offer',
        {
          offer: {
            offerNo: 'OFF-001',
            supplierCompanyName: 'Unknown',
            supplierReference: null,
            supplierInquiry: null,
          },
        },
        'Supplier provenance is missing for awarded offer offer-1',
      ],
    ])(
      'refuses an award with %s instead of inventing a safe price',
      async (_label, award, message) => {
        awardsSaved([anAward(award)]);

        await expect(service.createFromRfq('rfq-1', actor)).rejects.toThrow(
          message,
        );

        expect(await service.listQuotations()).toHaveLength(0);
      },
    );

    it('refuses an RFQ line that no award covers', async () => {
      awardsSaved();
      rfqAsks([...rfqWorkspace.lines, secondRfqLine]);

      await expect(service.createFromRfq('rfq-1', actor)).rejects.toThrow(
        'Awarded pricing basis is missing for RFQ line line-2',
      );
    });

    it('keeps the awarded cost, rule, markup and margin when prices are recalculated', async () => {
      const originalRule = {
        ruleId: 'rule-original',
        ruleName: 'Original rule',
        scopeType: 'global',
        ruleType: 'markup_pct',
        ruleValue: '25',
        computedMarkupPct: 25,
      };
      awardsSaved();
      pricing.getPricingForLine.mockResolvedValueOnce({
        ...aPrice(100),
        appliedRule: originalRule,
      });
      const created = await service.createFromRfq('rfq-1', actor);
      pricing.getPricingForLine.mockResolvedValue({
        ...aPrice(160, 50),
        appliedRule: {
          ...originalRule,
          ruleId: 'rule-later',
          ruleValue: '100',
        },
      });

      const recalculated = await service.recalculatePricing(
        created.quotation.id,
        actor,
      );

      expect(recalculated.currentRevision.lines[0]).toMatchObject({
        costPrice: 'USD 80.00',
        unitPrice: 'USD 100.00',
        lineTotal: 'USD 1000.00',
        pricingBasisSnapshot: {
          appliedMarkupPct: 25,
          plannedMarginPct: 20,
          plannedMarginAmount: 'USD 200.00',
          appliedRule: { ruleId: 'rule-original' },
        },
      });
    });
  });

  // ── Sales order link ────────────────────────────────────────────────────────

  describe('linking a sales order', () => {
    const order = { id: 'so-1', orderNo: 'SO-1', status: 'draft' };

    it('marks the quotation accepted and keeps the order', async () => {
      await load(aSentQuotation());

      const workspace = await service.registerSalesOrder(ID, order);

      expect(workspace.quotation.status).toBe('accepted');
      expect(workspace.linkedSalesOrder?.id).toBe('so-1');
    });

    it('saves the link in the caller transaction and records a portal acceptance', async () => {
      const record = aSentQuotation();
      const row = connectSavedRow(record);

      await service.persistSalesOrderLinkTx(
        { salesQuotation: prisma.salesQuotation } as never,
        ID,
        order,
        '2026-09-01T10:00:00.000Z',
        {
          acceptedAt: '2026-09-01T10:00:00.000Z',
          acceptedBy: 'buyer@example.test',
          acceptanceMethod: 'portal_click',
        },
      );

      expect(row.status).toBe('accepted');
      expect(row.linkedSalesOrderJson).toEqual(order);
      expect(row.documentStatusLegal).toBe('accepted');
      expect(row.documentAcceptedBy).toBe('buyer@example.test');
      expect(row.timelineJson[0].label).toContain('SO-1');
    });

    it('rolls the conversion back when the quotation write touches no row', async () => {
      connectSavedRow(aSentQuotation());
      prisma.salesQuotation.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        service.persistSalesOrderLinkTx(
          { salesQuotation: prisma.salesQuotation } as never,
          ID,
          order,
          new Date().toISOString(),
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.salesQuotation.create).not.toHaveBeenCalled();
    });

    it('answers not found for a quotation outside the tenant', async () => {
      connectSavedRow(aSentQuotation());

      await expect(
        service.persistSalesOrderLinkTx(
          { salesQuotation: prisma.salesQuotation } as never,
          'foreign',
          order,
          new Date().toISOString(),
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  // ── Validity ────────────────────────────────────────────────────────────────

  describe('changing validity', () => {
    it('updates the quotation and the current revision, and audits it', async () => {
      await load(aQuotation({ validUntil: '2025-01-01' }));

      const workspace = await service.updateValidUntil(ID, '2027-12-31', actor);

      expect(workspace.quotation.validUntil).toBe('2027-12-31');
      expect(workspace.currentRevision.validUntil).toBe('2027-12-31');
      expect(audit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'quotation.validity_updated' }),
      );
    });

    it('rejects an invalid date', async () => {
      await load(aQuotation());

      await expect(
        service.updateValidUntil(ID, 'not-a-date', actor),
      ).rejects.toThrow(BadRequestException);
    });

    it('refuses an accepted quotation', async () => {
      await load(aQuotation({ status: 'accepted' }));

      await expect(
        service.updateValidUntil(ID, '2027-12-31', actor),
      ).rejects.toThrow(BadRequestException);
    });

    it('refuses a sent revision instead of reporting a change that is never saved', async () => {
      await load(aSentQuotation());

      await expect(
        service.updateValidUntil(ID, '2027-12-31', actor),
      ).rejects.toThrow(ConflictException);
      expect((await view()).quotation.validUntil).not.toBe('2027-12-31');
      expect(audit.recordEvent).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: 'quotation.validity_updated' }),
      );
    });

    it('changes the working draft of a quotation whose earlier revision was sent', async () => {
      await load(aRevisedQuotation());

      const workspace = await service.updateValidUntil(ID, '2027-12-31', actor);

      expect(workspace.currentRevision.validUntil).toBe('2027-12-31');
    });
  });

  // ── Manual create ───────────────────────────────────────────────────────────

  describe('creating a quotation by hand', () => {
    const request = {
      requesterCompanyName: 'TestCo',
      currencyCode: 'USD',
      lines: [{ requestedText: 'Widget', quantity: 2, uom: 'pcs' }],
    };

    beforeEach(() => load());

    it('uses the entered price and quotation currency', async () => {
      const workspace = await service.createQuotation(
        {
          requesterCompanyName: 'TestCo',
          currencyCode: 'EUR',
          lines: [
            {
              requestedText: 'Drill',
              productName: 'Drill',
              quantity: 10,
              uom: 'pcs',
              unitPrice: 50,
            },
          ],
        },
        actor,
      );

      const line = workspace.currentRevision.lines[0]!;
      expect(line.unitPrice).toBe('EUR 50.00');
      expect(line.lineTotal).toBe('EUR 500.00');
    });

    it('asks the pricing engine when no price is entered', async () => {
      const workspace = await service.createQuotation(request, actor);

      const line = workspace.currentRevision.lines[0]!;
      expect(line.unitPrice).toBe('USD 100.00');
      expect(line.lineTotal).toBe('USD 200.00');
    });

    it('defaults validity to a future date, so the quotation can still become an order', async () => {
      const workspace = await service.createQuotation(request, actor);

      expect(
        new Date(workspace.quotation.validUntil).getTime(),
      ).toBeGreaterThan(Date.now());
      expect(workspace.currentRevision.validUntil).toBe(
        workspace.quotation.validUntil,
      );
    });
  });
});

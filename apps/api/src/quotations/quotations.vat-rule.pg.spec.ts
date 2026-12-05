import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { PrismaService } from '../database/prisma.service';
import { VatService } from '../vat/vat.service';
import { quotationRevisionSnapshotHash } from './quotation-revision-snapshot';
import { QuotationsController } from './quotations.controller';
import { QuotationsService } from './quotations.service';
import type {
  QuotationApprovalContext,
  QuotationRevision,
  QuotationWorkspace,
  UpdateQuotationRowsCommand,
  UpdateQuotationVatRuleCommand,
} from './quotations.types';

jest.setTimeout(120_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
// A missing dedicated database is an explicit skip, never persistence proof.
const describePostgres = testPostgresUrl ? describe : describe.skip;

describePostgres('quotation VAT rule PostgreSQL contract (FEAT-141 U1)', () => {
  const tenantId = randomUUID();
  const foreignTenantId = randomUUID();
  const customerRuleId = randomUUID();
  const manualRuleId = randomUUID();
  const countryRuleId = randomUUID();
  const inactiveRuleId = randomUUID();
  const foreignRuleId = randomUUID();
  const missingRuleId = randomUUID();
  const ruleIds = [
    customerRuleId, manualRuleId, countryRuleId, inactiveRuleId, foreignRuleId,
  ];
  const companyIds: string[] = [];
  const quotationIds: string[] = [];
  const clients: PrismaService[] = [];
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'quotation.vat.pg@example.test',
    displayName: 'Quotation VAT PG',
    roles: ['sales_manager'],
    permissions: ['quotation.read', 'quotation.manage', 'pricing.view_sensitive'],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  let prisma: PrismaService;
  let customerId: string;
  let connected = false;

  async function connectClient(): Promise<PrismaService> {
    const client = new PrismaService(tenantContext as never);
    clients.push(client);
    if (!(await client.connectIfConfigured())) {
      throw new Error('Dedicated PostgreSQL connection was not established');
    }
    return client;
  }

  function createService(client = prisma): QuotationsService {
    return new QuotationsService(
      { registerQuotation: jest.fn() } as never,
      client,
      { getQuotationWorkspace: jest.fn() } as never,
      { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
      {
        getMinimumMarginPct: () => 10,
        getPricingForLine: jest.fn().mockResolvedValue({
          costPrice: 700,
          sellingPrice: 995,
          markupPct: 42.142857,
          marginPct: 29.648241,
          belowMinMargin: false,
          appliedRule: null,
        }),
      } as never,
      { createAlert: jest.fn(), resolveByEntity: jest.fn() } as never,
      tenantContext as never,
      { createHandoff: jest.fn(), cancelPendingForEntity: jest.fn() } as never,
      { getRateForDate: jest.fn().mockResolvedValue('1.000000') } as never,
      new VatService(client, tenantContext as never),
    );
  }

  function revision(id: string): QuotationRevision {
    const lineId = `${id}-line-1`;
    return {
      revisionId: `${id}-r1`,
      revisionNo: 1,
      status: 'draft',
      createdAt: '2026-10-02T08:00:00.000Z',
      sentAt: null,
      currencyCode: 'USD',
      exchangeRateAtQuote: '1.000000',
      validUntil: '2099-12-31T23:59:59.000Z',
      incoterm: 'EXW',
      paymentTerms: 'Net 30',
      subtotal: 'USD 995.00',
      totalAmount: 'USD 995.00',
      lines: [{
        id: lineId,
        requestedText: 'Disposable VAT product',
        productName: 'Disposable VAT product',
        quantity: 1,
        uom: 'pcs',
        costPrice: 'USD 700.00',
        unitPrice: 'USD 995.00',
        lineTotal: 'USD 995.00',
        marginBand: 'healthy',
        marginPct: 29.648241,
        pricingBasisSource: 'server_estimate',
      }],
      layoutRows: [{ type: 'product', lineId }],
    };
  }

  function manualSnapshot(ruleId = manualRuleId, ratePct = 18) {
    return {
      basis: 'rule_override' as const,
      ruleId,
      label: `VAT ${ratePct}%`,
      ratePct,
      resolvedAt: '2026-10-02T08:00:00.000Z',
    };
  }

  function approvalContext(
    current: QuotationRevision,
    state: 'requested' | 'approved',
  ): QuotationApprovalContext {
    return {
      revisionId: current.revisionId,
      revisionNo: current.revisionNo,
      revisionSnapshotHash: quotationRevisionSnapshotHash(current),
      state,
      requestedBy: { userId: actor.id, login: actor.login, displayName: actor.displayName },
      requestedAt: '2026-10-02T08:05:00.000Z',
      reasonSnapshot: 'Disposable VAT approval fixture',
      policySnapshot: {
        approvalRequired: true,
        approvalReason: 'Disposable VAT approval fixture',
        currencyCode: 'USD',
        totalAmount: current.totalAmount,
        watchLinesCount: 0,
        thinLinesCount: 0,
      },
    };
  }

  async function insertCompany(vatRuleId: string | null): Promise<string> {
    const id = randomUUID();
    companyIds.push(id);
    await prisma.crmCompany.create({ data: {
      id, tenantId, legalName: `VAT PG ${id}`, displayName: `VAT PG ${id}`,
      countryCode: 'IL', vatRuleId,
    } });
    return id;
  }

  async function insertQuotation(options: {
    companyId?: string;
    vatRuleId?: string | null;
    current?: QuotationRevision;
    approvalState?: 'requested' | 'approved';
  } = {}): Promise<string> {
    const id = randomUUID();
    quotationIds.push(id);
    const current = options.current ?? revision(id);
    const approval = options.approvalState
      ? approvalContext(current, options.approvalState)
      : undefined;
    await prisma.salesQuotation.create({ data: {
      id, tenantId, quotationNo: `QT-VAT-PG-${id}`,
      status: current.status,
      currentRevisionNo: current.revisionNo,
      requesterCompanyId: options.companyId ?? customerId,
      requesterCompanyName: 'Disposable VAT Customer',
      responsibleUserName: actor.displayName,
      currencyCode: 'USD', totalAmount: current.totalAmount,
      validUntil: current.validUntil,
      vatRuleId: options.vatRuleId ?? null,
      approvalRequired: Boolean(approval),
      approvalState: options.approvalState ?? 'not required',
      ...(approval ? { approvalContextJson: { ...approval } } : {}),
      revisionsJson: [current], timelineJson: [],
    } });
    return id;
  }

  function vatCommand(
    workspace: QuotationWorkspace,
    vatRuleId: string | null,
  ): UpdateQuotationVatRuleCommand {
    return {
      revisionId: workspace.currentRevision.revisionId,
      revisionNo: workspace.currentRevision.revisionNo,
      baseSnapshotHash: workspace.currentRevisionSnapshotHash,
      vatRuleId,
    };
  }

  async function durableRow(id: string, client = prisma) {
    return client.salesQuotation.findFirstOrThrow({ where: { id, tenantId } });
  }

  function revisions(row: { revisionsJson: unknown }): QuotationRevision[] {
    return row.revisionsJson as QuotationRevision[];
  }

  async function freshWorkspace(id: string): Promise<QuotationWorkspace> {
    const freshClient = await connectClient();
    return createService(freshClient).getQuotationWorkspace(id, actor);
  }

  function conflictResult(results: PromiseSettledResult<QuotationWorkspace>[]): number {
    const winner = results.findIndex((result) => result.status === 'fulfilled');
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const loser = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(loser?.reason).toMatchObject({
      status: 409,
      response: { code: 'STALE_QUOTATION_REVISION' },
    });
    return winner;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = await connectClient();
    connected = true;
    await prisma.tenant.createMany({ data: [
      { id: tenantId, name: 'Quotation VAT PG', slug: `vat-pg-${tenantId}`, country: 'IL', trialEndsAt: new Date('2030-01-01T00:00:00.000Z'), isTestTenant: true },
      { id: foreignTenantId, name: 'Quotation VAT Foreign PG', slug: `vat-pg-${foreignTenantId}`, country: 'IL', trialEndsAt: new Date('2030-01-01T00:00:00.000Z'), isTestTenant: true },
    ] });
    // The tenant INSERT trigger creates these even though this suite never
    // calls email services. Confirm the cleanup assertion has real rows to remove.
    expect(await prisma.emailSecurityState.count({
      where: { tenantId: { in: [tenantId, foreignTenantId] } },
    })).toBe(2);
    await prisma.vatRule.createMany({ data: [
      { id: customerRuleId, tenantId, countryCode: 'IL', ruleType: 'reduced', rate: 0.05, label: 'Customer VAT 5%', isDefault: false },
      { id: manualRuleId, tenantId, countryCode: 'IL', ruleType: 'standard', rate: 0.18, label: 'VAT 18%', isDefault: false },
      { id: countryRuleId, tenantId, countryCode: 'IL', ruleType: 'standard', rate: 0.17, label: 'Country VAT 17%', isDefault: true },
      { id: inactiveRuleId, tenantId, countryCode: 'IL', ruleType: 'standard', rate: 0.18, label: 'Inactive VAT 18%', isActive: false },
      { id: foreignRuleId, tenantId: foreignTenantId, countryCode: 'IL', ruleType: 'standard', rate: 0.18, label: 'Foreign VAT 18%' },
    ] });
    customerId = await insertCompany(customerRuleId);
  });

  afterAll(async () => {
    try {
      if (connected) {
        // Only fixture-owned IDs are removed, even on a partially failed setup.
        await prisma.salesQuotation.deleteMany({ where: { id: { in: quotationIds }, tenantId } });
        await prisma.crmCompany.deleteMany({ where: { id: { in: companyIds }, tenantId } });
        await prisma.vatRule.deleteMany({ where: { id: { in: ruleIds }, tenantId: { in: [tenantId, foreignTenantId] } } });
        // No FK/cascade exists from email_security_state to tenants.
        await prisma.emailSecurityState.deleteMany({ where: { tenantId: { in: [tenantId, foreignTenantId] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, foreignTenantId] }, isTestTenant: true } });
        expect(await prisma.salesQuotation.count({ where: { id: { in: quotationIds } } })).toBe(0);
        expect(await prisma.crmCompany.count({ where: { id: { in: companyIds } } })).toBe(0);
        expect(await prisma.vatRule.count({ where: { id: { in: ruleIds } } })).toBe(0);
        expect(await prisma.emailSecurityState.count({ where: { tenantId: { in: [tenantId, foreignTenantId] } } })).toBe(0);
        expect(await prisma.tenant.count({ where: { id: { in: [tenantId, foreignTenantId] } } })).toBe(0);
      }
    } finally {
      await Promise.all(clients.map((client) => client.$disconnect()));
      if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = originalDatabaseUrl;
      if (originalDatabaseAutoConnect === undefined) delete process.env.DATABASE_AUTO_CONNECT;
      else process.env.DATABASE_AUTO_CONNECT = originalDatabaseAutoConnect;
    }
  });

  it('persists the manual 18% UUID/snapshot and AE1 totals across a fresh client/service reload', async () => {
    const id = await insertQuotation();
    const service = createService();
    const initial = await service.getQuotationWorkspace(id, actor);
    expect(initial.currentRevision.vat).toMatchObject({ basis: 'counterparty_rule', ruleId: customerRuleId, ratePct: 5 });
    const selected = await service.updateVatRule(id, vatCommand(initial, manualRuleId), actor);
    expect(selected.pricingPreview).toMatchObject({ subtotal: 'USD 995.00', vatAmount: 'USD 179.10', grandTotal: 'USD 1174.10' });
    const row = await durableRow(id);
    expect(row.vatRuleId).toBe(manualRuleId);
    expect(revisions(row)[0].vat).toMatchObject({ basis: 'rule_override', ruleId: manualRuleId, ratePct: 18 });
    expect(revisions(row)[0].subtotal).toBe('USD 995.00');
    const reloaded = await freshWorkspace(id);
    expect(reloaded.quotation.vatRuleId).toBe(manualRuleId);
    expect(reloaded.currentRevision.vat).toEqual(selected.currentRevision.vat);
    expect(reloaded.currentRevisionSnapshotHash).toBe(selected.currentRevisionSnapshotHash);
    expect(reloaded.pricingPreview).toEqual(selected.pricingPreview);
  });

  it('creates a new draft and resets to customer 5% instead of country 17% without changing sent history', async () => {
    const sent = revision(randomUUID());
    sent.status = 'sent';
    sent.sentAt = '2026-10-02T08:10:00.000Z';
    sent.vat = manualSnapshot();
    const id = await insertQuotation({ current: sent, vatRuleId: manualRuleId });
    const before = await durableRow(id);
    const history = revisions(before)[0];
    const historyHash = quotationRevisionSnapshotHash(history);
    const service = createService();
    const draft = await service.createRevision(id, actor);
    expect(draft.currentRevision).toMatchObject({ revisionNo: 2, status: 'draft' });
    const reset = await service.updateVatRule(id, vatCommand(draft, null), actor);
    expect(reset.pricingPreview).toMatchObject({ subtotal: 'USD 995.00', vatAmount: 'USD 49.75', grandTotal: 'USD 1044.75' });
    const row = await durableRow(id);
    expect(row.vatRuleId).toBeNull();
    expect(revisions(row)[0].vat).toMatchObject({ basis: 'counterparty_rule', ruleId: customerRuleId, ratePct: 5 });
    expect(revisions(row)[1]).toEqual(history);
    expect(quotationRevisionSnapshotHash(revisions(row)[1])).toBe(historyHash);
    const reloaded = await freshWorkspace(id);
    expect(reloaded.quotation.vatRuleId).toBeNull();
    expect(reloaded.pricingPreview).toEqual(reset.pricingPreview);
  });

  it.each([
    ['missing', missingRuleId], ['inactive', inactiveRuleId], ['foreign', foreignRuleId],
  ])('keeps a %s configured customer rule undetermined despite a country default', async (_label, ruleId) => {
    const companyId = await insertCompany(ruleId);
    const id = await insertQuotation({ companyId, vatRuleId: manualRuleId });
    const service = createService();
    const initial = await service.getQuotationWorkspace(id, actor);
    const result = await service.updateVatRule(id, vatCommand(initial, null), actor);
    expect(result.currentRevision.vat).toMatchObject({ basis: 'undetermined', ruleId: null, ratePct: 0 });
    const row = await durableRow(id);
    expect(row.vatRuleId).toBeNull();
    expect(revisions(row)[0].vat).toEqual(result.currentRevision.vat);
    expect((await freshWorkspace(id)).currentRevision.vat).toEqual(result.currentRevision.vat);
  });

  it.each([
    ['missing', missingRuleId], ['inactive', inactiveRuleId], ['foreign', foreignRuleId],
  ])('keeps a legacy draft with a %s saved quotation override undetermined without falling back or writing', async (_label, ruleId) => {
    // vatRuleId is a scalar UUID with no VatRule relation: all three states
    // can be represented through normal Prisma writes, without bypassing FKs.
    const id = await insertQuotation({ vatRuleId: ruleId });
    const before = await durableRow(id);
    const stored = revisions(before)[0];
    expect(stored).not.toHaveProperty('vat');
    const workspace = await freshWorkspace(id);
    expect(workspace.quotation.vatRuleId).toBe(ruleId);
    expect(workspace.currentRevision.vat).toMatchObject({
      basis: 'undetermined', ruleId: null, ratePct: 0,
    });
    expect(workspace.currentRevisionSnapshotHash).toBe(quotationRevisionSnapshotHash(stored));
    expect(workspace.pricingPreview.vat.basis).toBe('undetermined');
    expect(await durableRow(id)).toEqual(before);
  });

  it.each([
    ['missing', missingRuleId], ['inactive', inactiveRuleId], ['foreign', foreignRuleId],
  ])('rejects a %s manual UUID with the same opaque error and leaves the entire row/hash unchanged', async (_label, ruleId) => {
    const id = await insertQuotation();
    const service = createService();
    const initial = await service.getQuotationWorkspace(id, actor);
    const before = await durableRow(id);
    await expect(service.updateVatRule(id, vatCommand(initial, ruleId), actor)).rejects.toMatchObject({
      status: 400,
      response: { code: 'VAT_RULE_NOT_AVAILABLE', message: 'Selected VAT rule is not available for this organization' },
    });
    expect(await durableRow(id)).toEqual(before);
    expect((await freshWorkspace(id)).currentRevisionSnapshotHash).toBe(initial.currentRevisionSnapshotHash);
  });

  it('commits only one of two different VAT commands on the same base and durably preserves that winner', async () => {
    const id = await insertQuotation();
    const serviceA = createService();
    const serviceB = createService(await connectClient());
    const base = await serviceA.getQuotationWorkspace(id, actor);
    const ids = [manualRuleId, customerRuleId];
    const results = await Promise.allSettled([
      serviceA.updateVatRule(id, vatCommand(base, ids[0]), actor),
      serviceB.updateVatRule(id, vatCommand(base, ids[1]), actor),
    ]);
    const winner = conflictResult(results);
    const row = await durableRow(id);
    expect(row.vatRuleId).toBe(ids[winner]);
    expect(revisions(row)[0].vat).toMatchObject({ basis: 'rule_override', ruleId: ids[winner], ratePct: winner === 0 ? 18 : 5 });
    const fresh = await freshWorkspace(id);
    expect(fresh.currentRevisionSnapshotHash).not.toBe(base.currentRevisionSnapshotHash);
    expect(fresh.pricingPreview).toMatchObject({ subtotal: 'USD 995.00', vatAmount: winner === 0 ? 'USD 179.10' : 'USD 49.75', grandTotal: winner === 0 ? 'USD 1174.10' : 'USD 1044.75' });
    expect(fresh.currentRevisionSnapshotHash).toBe(quotationRevisionSnapshotHash(revisions(row)[0]));
  });

  it('serializes VAT and rows commands on the same base without losing winning lines or tax', async () => {
    const current = revision(randomUUID());
    current.vat = manualSnapshot(customerRuleId, 5);
    const id = await insertQuotation({ current, vatRuleId: customerRuleId });
    const service = createService();
    const otherService = createService(await connectClient());
    const base = await service.getQuotationWorkspace(id, actor);
    const rows: UpdateQuotationRowsCommand = {
      revisionId: base.currentRevision.revisionId,
      revisionNo: base.currentRevision.revisionNo,
      baseSnapshotHash: base.currentRevisionSnapshotHash,
      rows: [
        { type: 'section', text: 'Concurrent VAT equipment' },
        { type: 'product', lineId: current.lines[0].id, requestedText: current.lines[0].requestedText, quantity: 2, uom: 'pcs' },
      ],
    };
    const results = await Promise.allSettled([
      service.updateVatRule(id, vatCommand(base, manualRuleId), actor),
      otherService.updateRevisionRows(id, rows, actor),
    ]);
    const winner = conflictResult(results);
    const row = await durableRow(id);
    const durable = revisions(row)[0];
    const fresh = await freshWorkspace(id);
    expect(row.vatRuleId).toBe(winner === 0 ? manualRuleId : customerRuleId);
    expect(durable.lines[0].quantity).toBe(winner === 0 ? 1 : 2);
    expect(durable.vat).toMatchObject({ ruleId: winner === 0 ? manualRuleId : customerRuleId, ratePct: winner === 0 ? 18 : 5 });
    expect(durable.layoutRows).toHaveLength(winner === 0 ? 1 : 2);
    if (winner === 1) expect(durable.layoutRows?.[0]).toMatchObject({ type: 'section', text: 'Concurrent VAT equipment' });
    expect(fresh.pricingPreview).toMatchObject({ subtotal: winner === 0 ? 'USD 995.00' : 'USD 1990.00', vatAmount: winner === 0 ? 'USD 179.10' : 'USD 99.50', grandTotal: winner === 0 ? 'USD 1174.10' : 'USD 2089.50' });
    expect(fresh.currentRevisionSnapshotHash).toBe(quotationRevisionSnapshotHash(durable));
  });

  it.each(['sent', 'requested', 'approved'] as const)('refuses VAT changes on a %s revision without any row or approval hash write', async (state) => {
    const current = revision(randomUUID());
    current.vat = manualSnapshot();
    if (state === 'sent') {
      current.status = 'sent';
      current.sentAt = '2026-10-02T08:10:00.000Z';
    }
    const id = await insertQuotation({ current, vatRuleId: manualRuleId, ...(state !== 'sent' ? { approvalState: state } : {}) });
    const service = createService();
    const base = await service.getQuotationWorkspace(id, actor);
    const before = await durableRow(id);
    await expect(service.updateVatRule(id, vatCommand(base, customerRuleId), actor)).rejects.toMatchObject({
      status: 400, response: { code: 'QUOTATION_REVISION_NOT_EDITABLE' },
    });
    expect(await durableRow(id)).toEqual(before);
    const fresh = await freshWorkspace(id);
    expect(fresh.currentRevisionSnapshotHash).toBe(base.currentRevisionSnapshotHash);
    expect(fresh.quotation.approval).toEqual(base.quotation.approval);
  });

  it('editing a saved rule cannot rewrite a sent snapshot or its approval hash', async () => {
    const editedRuleId = randomUUID();
    ruleIds.push(editedRuleId);
    await prisma.vatRule.create({ data: { id: editedRuleId, tenantId, countryCode: 'IL', ruleType: 'standard', rate: 0.18, label: 'VAT 18%' } });
    const current = revision(randomUUID());
    current.status = 'sent';
    current.sentAt = '2026-10-02T08:10:00.000Z';
    current.vat = manualSnapshot(editedRuleId);
    const id = await insertQuotation({ current, vatRuleId: editedRuleId, approvalState: 'approved' });
    const before = await durableRow(id);
    const base = await freshWorkspace(id);
    await new VatService(prisma, tenantContext as never).upsert(tenantId, {
      id: editedRuleId, countryCode: 'IL', ruleType: 'standard', rate: 0.17, label: 'VAT changed to 17%',
    });
    expect(Number((await prisma.vatRule.findFirstOrThrow({ where: { id: editedRuleId, tenantId } })).rate)).toBe(0.17);
    const fresh = await freshWorkspace(id);
    expect(fresh.currentRevision.vat).toEqual(current.vat);
    expect(fresh.currentRevisionSnapshotHash).toBe(base.currentRevisionSnapshotHash);
    expect(fresh.quotation.approval).toEqual(base.quotation.approval);
    expect(fresh.pricingPreview).toMatchObject({ vatAmount: 'USD 179.10', grandTotal: 'USD 1174.10' });
    expect(await durableRow(id)).toEqual(before);
  });

  it.each([false, true])('workspace and legacy reads do not write JSON, VAT column, timestamps or approval hash (legacy=%s)', async (legacy) => {
    const current = revision(randomUUID());
    if (!legacy) current.vat = manualSnapshot();
    const id = await insertQuotation({ current, vatRuleId: legacy ? null : manualRuleId, approvalState: 'requested' });
    const before = await durableRow(id);
    const service = createService(await connectClient());
    const controller = new QuotationsController(service, new IdempotencyService(prisma), {} as never);
    for (let attempt = 0; attempt < 2; attempt++) {
      const workspace = await controller.getQuotationWorkspace(id, actor);
      const oldRoute = await controller.getQuotation(id, actor);
      expect(workspace.currentRevision.vat).toMatchObject({ basis: legacy ? 'counterparty_rule' : 'rule_override', ratePct: legacy ? 5 : 18 });
      // Legacy display-only resolvedAt is generated afresh on each GET.
      expect(oldRoute.currentRevision.vat).toMatchObject({
        basis: legacy ? 'counterparty_rule' : 'rule_override',
        ruleId: legacy ? customerRuleId : manualRuleId,
        ratePct: legacy ? 5 : 18,
      });
      expect(oldRoute.currentRevision.lines).toEqual(workspace.currentRevision.lines);
      expect(oldRoute.pricingPreview.vatAmount).toBe(workspace.pricingPreview.vatAmount);
      expect(oldRoute.pricingPreview.grandTotal).toBe(workspace.pricingPreview.grandTotal);
      expect(oldRoute.currentRevisionSnapshotHash).toBe(workspace.currentRevisionSnapshotHash);
      expect(workspace.currentRevisionSnapshotHash).toBe(quotationRevisionSnapshotHash(current));
      expect(workspace.quotation.approval?.revisionSnapshotHash).toBe(quotationRevisionSnapshotHash(current));
    }
    expect(await durableRow(id)).toEqual(before);
    const persisted = revisions(await durableRow(id))[0];
    if (legacy) expect(persisted).not.toHaveProperty('vat');
    else expect(persisted.vat).toEqual(current.vat);
  });
});

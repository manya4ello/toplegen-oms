import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuditService } from '../users/audit.service';
import { PricingService } from '../pricing/pricing.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { QuotationsService } from './quotations.service';
import { quotationRevisionSnapshotHash } from './quotation-revision-snapshot';
import type { ReviewedQuotationCommand, QuotationRevision } from './quotations.types';

jest.mock('../procurement/supplier-document-extraction.service', () => ({ SupplierDocumentExtractionService: class {} }));
jest.mock('../ai/ai-client.factory', () => ({ AiClientFactory: class {} }));
jest.mock('../inbox/inbox.service', () => ({ InboxService: class {} }));
const describePg = process.env.FEAT066_QUOTATION_REVIEWED_ACTIONS_PG_TESTS === 'true' ? describe : describe.skip;
jest.setTimeout(30_000);

describePg('U4 native reviewed quotation caller-TX PostgreSQL', () => {
  const tenantId = randomUUID(), tenant = new TenantContextService();
  const run = <T>(work: () => T) => tenant.run(tenantId, work);
  const actor: AuthUser = { id: randomUUID(), tenantId, login: `native-u4-${randomUUID()}`, displayName: 'U4 native author',
    roles: [], permissions: ['quotation.read', 'quotation.manage', 'rfq.read', 'companies.read', 'pricing.cost.read', 'pricing.margin.read'] };
  let prisma: PrismaService, service: QuotationsService, rfqs: RfqsService, audit: AuditService;
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true')
      throw new Error('U4 native PG requires explicit disposable DATABASE_URL=TEST_POSTGRES_URL');
    prisma = new PrismaService(tenant); await prisma.connectIfConfigured();
    await prisma.tenant.create({ data: { id: tenantId, slug: `u4-native-${tenantId}`, name: 'Synthetic U4 native', country: 'IL',
      trialEndsAt: new Date('2030-01-01'), isTestTenant: true } });
    await run(() => prisma.authUser.create({ data: { id: actor.id, tenantId, login: actor.login, displayName: actor.displayName, rolesJson: [] } }));
    audit = new AuditService(prisma, tenant, new RequestContextService());
    rfqs = new RfqsService({ invalidateCommittedThreadCache: jest.fn() } as never, prisma, audit, {} as never, tenant,
      new HandoffsService(prisma, tenant, audit), undefined, undefined);
    service = new QuotationsService(rfqs, prisma, {} as never, audit,
      new PricingService(prisma, audit, { get: () => '10' } as never, tenant), {} as never, tenant,
      new HandoffsService(prisma, tenant, audit), new CurrenciesService(prisma, audit, tenant), {} as never);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => { await prisma?.$disconnect(); });

  async function fixture() {
    return run(async () => {
      const company = await prisma.crmCompany.create({ data: { tenantId, legalName: 'U4 customer', displayName: 'U4 customer', countryCode: 'IL' } });
      const product = await prisma.catalogProduct.create({ data: { tenantId, defaultName: 'U4 selected SKU', baseUomCode: 'pcs', costPrice: 80,
        costCurrencyCode: 'EUR', isActive: true } });
      const command: ReviewedQuotationCommand = { kind: 'quotation.create', requesterCompanyId: company.id, responsibleUserId: actor.id,
        currencyCode: 'EUR', validUntil: '2030-12-31', incoterm: 'EXW', paymentTerms: 'Net 30', notes: 'Keep header', linkedRfqId: null,
        lines: [{ originalItemId: randomUUID(), productId: product.id, requestedText: 'Exact selected SKU', quantity: 2.5, uom: 'pcs',
          customerPrice: { unitPrice: 100.25, reason: 'Customer sale approved as input only' } }] };
      return { company, product, command };
    });
  }
  const preview = (command: ReviewedQuotationCommand) => run(() => prisma.$transaction(tx => service.prepareReviewedQuotationInTransaction(command, actor, tx)));
  const apply = async (command: ReviewedQuotationCommand) => {
    const prepared = await preview(command);
    return run(() => prisma.$transaction(tx => service.applyReviewedQuotationInTransaction(command, prepared, actor, tx, { syntheticU4: true })));
  };
  async function appendFixture(awarded = false) {
    const f = await fixture(), created = await apply(f.command), id = created.workspace.quotation.id;
    const current = structuredClone((await run(() => service.getQuotationWorkspace(id, actor))).currentRevision);
    expect(created.afterVersion).toBe(quotationRevisionSnapshotHash(current));
    current.layoutRows = [{ id: 'keep-section', type: 'section', text: 'Retain section' }, { type: 'product', lineId: current.lines[0].id },
      { id: 'keep-note', type: 'note', text: 'Retain note' }];
    if (awarded) current.lines[0].pricingBasisSnapshot = {
      source: 'proc_demand_award', capturedAt: '2026-10-12T00:00:00Z', quotationCurrency: 'EUR', quotationUnitCost: '80',
      plannedUnitPrice: '100.25', quotedQuantity: '2.5', uom: 'pcs', productName: current.lines[0].productName,
      appliedRule: null, appliedMarkupPct: 25.3125, plannedMarginPct: 20.1995, plannedMarginAmount: '50.63',
      awards: [{ awardId: randomUUID(), demandGroupId: randomUUID(), demandItemId: randomUUID(), offerId: randomUUID(), offerNo: 'U4-snapshot',
        offerLineId: randomUUID(), supplierCompanyId: randomUUID(), supplierName: 'Historical snapshot supplier', supplierReference: null,
        awardedQuantity: '2.5', nativeCurrency: 'EUR', nativeUnitCost: '80', baseCurrency: 'EUR', baseUnitCost: '80',
        quotationCurrency: 'EUR', quotationUnitCost: '80', nativeToBaseFxRate: '1', nativeToBaseFxSource: 'identity',
        nativeToBaseFxCapturedAt: '2026-10-12T00:00:00Z', baseToQuotationFxRate: '1', baseToQuotationFxSource: 'identity',
        baseToQuotationFxCapturedAt: '2026-10-12T00:00:00Z', supplierValidUntil: '2030-12-31' }],
    };
    await run(() => prisma.salesQuotation.update({ where: { id }, data: { revisionsJson: [current] as unknown as Prisma.InputJsonValue } }));
    const command: ReviewedQuotationCommand = { kind: 'quotation.add', requesterCompanyId: f.company.id, currencyCode: 'EUR',
      target: { id, revisionId: current.revisionId, revisionNo: 1, baseSnapshotHash: quotationRevisionSnapshotHash(current) },
      lines: [{ ...f.command.lines[0], originalItemId: randomUUID(), customerPrice: { unitPrice: 70.12, reason: 'New explicit selling price' } }] };
    return { ...f, id, current, command };
  }

  it('keeps append preview and saved timeline stable until a later native commit', async () => {
    const f = await appendFixture();
    const before = await run(() => prisma.salesQuotation.findFirstOrThrow({ where: { tenantId, id: f.id } }));
    const first = await preview(f.command);
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(await preview(f.command)).toEqual(first);
    const during = await run(() => prisma.salesQuotation.findFirstOrThrow({ where: { tenantId, id: f.id } }));
    expect(during.timelineJson).toEqual(before.timelineJson);
    const applied = await run(() => prisma.$transaction(tx => service.applyReviewedQuotationInTransaction(f.command, first, actor, tx, {})));
    const after = await run(() => service.getQuotationWorkspace(f.id, actor));
    expect(after.timeline[0]).toEqual(expect.objectContaining({ label: 'Reviewed inbox positions appended to draft', at: expect.any(String) }));
    expect(after.timeline.slice(1)).toEqual(before.timelineJson);
    expect(applied.afterVersion).toBe(quotationRevisionSnapshotHash(after.currentRevision));
  });

  it.each([false, true])('append preserves complete layout, existing IDs and awarded snapshot=%s, applying native approval only', async awarded => {
    const f = await appendFixture(awarded), result = await apply(f.command);
    expect(result.workspace.currentRevision.lines[0]).toEqual(f.current.lines[0]);
    expect(result.workspace.currentRevision.layoutRows!.slice(0, 3)).toEqual(f.current.layoutRows);
    expect(result.workspace.currentRevision.lines[1]).toMatchObject({ productId: f.product.id, unitPrice: 'EUR 70.12', lineTotal: 'EUR 175.30' });
    expect(result.workspace.quotation).toMatchObject({ status: 'draft', approvalRequired: true, approvalState: 'required', notes: 'Keep header' });
    expect(result.addedLineIds).toEqual([result.workspace.currentRevision.lines[1].id]);
    expect(result.beforeVersion).toBe(f.command.target!.baseSnapshotHash);
    expect(result.afterVersion).toBe(quotationRevisionSnapshotHash(result.workspace.currentRevision));
  });

  it.each(['revision', 'status', 'company', 'currency'] as const)('rejects stale/mismatched %s append without changing target', async change => {
    const f = await appendFixture();
    if (change === 'revision') f.command.target!.baseSnapshotHash = 'a'.repeat(64);
    if (change === 'status') await run(() => prisma.salesQuotation.update({ where: { id: f.id }, data: { status: 'sent' } }));
    if (change === 'company') f.command.requesterCompanyId = randomUUID();
    if (change === 'currency') f.command.currencyCode = 'USD';
    const saved = await run(() => prisma.salesQuotation.findUniqueOrThrow({ where: { id: f.id } }));
    await expect(apply(f.command)).rejects.toThrow();
    expect(await run(() => prisma.salesQuotation.findUniqueOrThrow({ where: { id: f.id } }))).toEqual(saved);
  });

  it('requires explicit selling semantics, precision and usable cost/FX; never substitutes an estimate', async () => {
    const f = await fixture();
    const count = await run(() => prisma.salesQuotation.count({ where: { tenantId } }));
    const estimator = jest.spyOn((service as any).pricingService as PricingService, 'getPricingForLine');
    for (const unitPrice of [0, -1, 1.001, 1000000001]) {
      f.command.lines[0].customerPrice.unitPrice = unitPrice;
      await expect(apply(f.command)).rejects.toThrow();
    }
    f.command.lines[0].customerPrice.unitPrice = 100.25;
    await run(() => prisma.catalogProduct.update({ where: { id: f.product.id }, data: { costCurrencyCode: 'ZZZ' } }));
    await expect(apply(f.command)).rejects.toMatchObject({ response: { code: 'QUOTATION_PRODUCT_FX_REQUIRED' } });
    expect(estimator).not.toHaveBeenCalled();
    expect(await run(() => prisma.salesQuotation.count({ where: { tenantId } }))).toBe(count);
  });

  it('native rounding is previewed and below-cost explicit sale remains a draft requiring approval', async () => {
    const f = await fixture(); f.command.lines[0].customerPrice.unitPrice = 0.29;
    const prepared = await preview(f.command), result = await apply(f.command);
    expect(result.workspace.currentRevision.lines[0].lineTotal).toBe(prepared.draft.revisions[0].lines[0].lineTotal);
    expect(result.workspace.quotation.approvalRequired).toBe(true);
    expect(result.workspace.quotation.status).toBe('draft');
  });

  it('keeps both RFQ links when an ordinary manual create races a reviewed create', async () => {
    const f = await fixture();
    const rfq = await run(() => prisma.salesRfq.create({ data: { tenantId, rfqNo: `U4-RACE-${randomUUID()}`,
      status: 'sourcing', requesterCompanyId: f.company.id, requesterCompanyName: f.company.displayName,
      responsibleUserName: actor.displayName, receivedAt: new Date(), linkedQuotationsJson: [], timelineJson: [] } }));
    const command: ReviewedQuotationCommand = { ...f.command, linkedRfqId: rfq.id };
    const prepared = await preview(command);
    const numbers = ['QT-U4-REVIEWED', 'QT-U4-MANUAL'];
    jest.spyOn(service as any, 'nextQuotationNo').mockImplementation(() => numbers.shift()!);
    let releaseReviewed!: () => void;
    const holdReviewed = new Promise<void>(resolve => { releaseReviewed = resolve; });
    let signalReviewed!: (value: { pid: number }) => void;
    let failReviewed!: (reason: unknown) => void;
    const reviewedApplied = new Promise<{ pid: number }>(
      (resolve, reject) => { signalReviewed = resolve; failReviewed = reject; });
    const reviewedTx = run(() => prisma.$transaction(async tx => {
      const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      const result = await service.applyReviewedQuotationInTransaction(command, prepared, actor, tx, {});
      signalReviewed({ pid });
      await holdReviewed;
      return result;
    }, { timeout: 15_000 }));
    void reviewedTx.catch(failReviewed);
    const { pid: reviewedPid } = await reviewedApplied;
    const ordinary = run(() => service.createQuotation({ requesterCompanyId: f.company.id,
      requesterCompanyName: f.company.displayName, linkedRfqId: rfq.id, currencyCode: 'EUR', totalAmount: 10 }, actor));
    void ordinary.catch(() => undefined);
    let ordinaryReachedRfqLock = false;
    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        const waiting = await run(() => prisma.$queryRaw<Array<{ pid: number }>>`SELECT pid FROM pg_stat_activity
          WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock'
            AND query ILIKE '%sales_rfqs%' AND ${reviewedPid}::int=ANY(pg_blocking_pids(pid))`);
        if (waiting.length) { ordinaryReachedRfqLock = true; break; }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    } finally { releaseReviewed(); }
    const [reviewed, manual] = await Promise.all([reviewedTx, ordinary]);
    expect(ordinaryReachedRfqLock).toBe(true);
    const saved = await run(() => prisma.salesRfq.findFirstOrThrow({ where: { tenantId, id: rfq.id } }));
    const links = saved.linkedQuotationsJson as Array<{ id: string }>;
    expect(links.map(link => link.id).sort()).toEqual([reviewed.workspace.quotation.id, manual.quotation.id].sort());
    expect(saved.timelineJson).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: `Quotation ${reviewed.workspace.quotation.quotationNo} linked` }),
      expect.objectContaining({ label: `Quotation ${manual.quotation.quotationNo} linked` }),
    ]));
  });

  it('parallel append against one exact revision commits once and stale loser cannot duplicate rows', async () => {
    const f = await appendFixture(), prepared = await preview(f.command);
    const outcomes = await Promise.allSettled([0, 1].map(() => run(() => prisma.$transaction(tx =>
      service.applyReviewedQuotationInTransaction(f.command, prepared, actor, tx, {})))));
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter(result => result.status === 'rejected')).toHaveLength(1);
    const saved = await run(() => prisma.salesQuotation.findUniqueOrThrow({ where: { id: f.id } }));
    expect((saved.revisionsJson as unknown as QuotationRevision[])[0].lines).toHaveLength(2);
  });
});

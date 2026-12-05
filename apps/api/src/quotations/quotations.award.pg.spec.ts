import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { QuotationDeliveryService } from './quotation-delivery.service';
import { QuotationsService } from './quotations.service';
import type { QuotationRevision } from './quotations.types';

jest.setTimeout(60_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres = testPostgresUrl ? describe : describe.skip;

describePostgres('awarded quotation PostgreSQL snapshot roundtrip', () => {
  const tenantId = `u15-award-quotation-pg-${randomUUID()}`;
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u15-award-quotation-pg@example.test',
    displayName: 'U15 Award Quotation PG User',
    roles: ['sales_manager'],
    permissions: [
      'quotation.manage', 'email.send',
      'pricing.cost.read',
      'pricing.margin.read',
      'pricing.supplier_terms.read',
    ],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const alerts = {
    createAlert: jest.fn().mockResolvedValue(undefined),
    resolveByEntity: jest.fn().mockResolvedValue(undefined),
  };
  const handoffs = {
    createHandoff: jest.fn().mockResolvedValue(null),
    cancelPendingForEntity: jest.fn().mockResolvedValue(0),
  };
  const pricing = {
    getMinimumMarginPct: () => 10,
    getPricingForLine: jest.fn(async (costPrice: number) => ({
      costPrice,
      sellingPrice: 100,
      markupPct: 25,
      marginPct: 20,
      belowMinMargin: false,
      appliedRule: {
        ruleId: 'pg-award-rule',
        ruleName: 'PG award rule',
        scopeType: 'global',
        ruleType: 'markup_pct',
        ruleValue: '25',
        computedMarkupPct: 25,
      },
    })),
  };
  const currencies = {
    getRateForDate: jest.fn().mockResolvedValue('1.000000'),
  };
  const salesOrders = { getQuotationWorkspace: jest.fn() };
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  const ids = {
    supplierCompanyId: randomUUID(),
    rfqId: randomUUID(),
    rfqLineId: randomUUID(),
    groupId: randomUUID(),
    itemId: randomUUID(),
    inquiryId: randomUUID(),
    offerId: randomUUID(),
    offerLineId: randomUUID(),
    operationId: randomUUID(),
    awardId: randomUUID(),
  };
  const supplierValidUntil = '2099-08-31T23:59:59.123Z';
  let prisma: PrismaService;
  let connected = false;

  function createRfqsService(): RfqsService {
    return new RfqsService(
      {} as never,
      prisma,
      audit as never,
      alerts as never,
      tenantContext as never,
      handoffs as never,
    );
  }

  function createQuotationsService(rfqsService: RfqsService): QuotationsService {
    return new QuotationsService(
      rfqsService,
      prisma,
      salesOrders as never,
      audit as never,
      pricing as never,
      alerts as never,
      tenantContext as never,
      handoffs as never,
      currencies as never,
    );
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    connected = true;

    await prisma.crmCompany.create({
      data: {
        id: ids.supplierCompanyId,
        tenantId,
        legalName: 'Disposable PG Supplier Ltd',
        displayName: 'Disposable PG Supplier',
      },
    });
    await prisma.salesRfq.create({
      data: {
        id: ids.rfqId,
        tenantId,
        rfqNo: `RFQ-PG-${ids.rfqId}`,
        requesterCompanyName: 'Disposable PG Customer',
        responsibleUserName: actor.displayName,
        status: 'open',
        receivedAt: new Date('2026-07-14T08:00:00.000Z'),
        linkedQuotationsJson: [],
        timelineJson: [],
        lines: {
          create: {
            id: ids.rfqLineId,
            lineNo: 1,
            requestedText: 'Award-backed PG line',
            productName: 'Award-backed product',
            quantity: 5,
            uomCode: 'pcs',
          },
        },
      },
    });
    await prisma.procDemandGroup.create({
      data: {
        id: ids.groupId,
        tenantId,
        label: 'Disposable awarded quotation group',
        status: 'awarded',
        baseCurrency: 'USD',
        sourceRfqId: ids.rfqId,
        sourceRfqNoSnapshot: `RFQ-PG-${ids.rfqId}`,
        sourceRequesterCompanyNameSnapshot: 'Disposable PG Customer',
        items: {
          create: {
            id: ids.itemId,
            description: 'Award-backed PG line',
            needQty: 5,
            awardedQty: 5,
            uom: 'pcs',
            sourceType: 'rfq_line',
            sourceId: ids.rfqLineId,
          },
        },
      },
    });
    await prisma.procSupplierInquiry.create({
      data: {
        id: ids.inquiryId,
        tenantId,
        inquiryNo: `INQ-PG-${ids.inquiryId}`,
        status: 'received',
        supplierCompanyName: 'Disposable PG Supplier',
        linkedOrderNo: '',
        responsibleUser: actor.displayName,
        requestedAt: new Date('2026-07-14T08:15:00.000Z'),
        linesCount: 1,
        supplierCompanyId: ids.supplierCompanyId,
        sourceRfqId: ids.rfqId,
        demandGroupId: ids.groupId,
      },
    });
    await prisma.procSupplierOffer.create({
      data: {
        id: ids.offerId,
        tenantId,
        offerNo: `OFF-PG-${ids.offerId}`,
        inquiryId: ids.inquiryId,
        supplierCompanyName: 'Disposable PG Supplier',
        status: 'reviewed',
        totalAmount: 'USD 400.00',
        currencyCode: 'USD',
        leadTimeDays: 5,
        validUntil: new Date(supplierValidUntil),
        linkedOrderNo: '',
        supplierInquiryId: ids.inquiryId,
        supplierReference: 'PG-SUP-REF',
        offerLines: {
          create: {
            id: ids.offerLineId,
            demandItemId: ids.itemId,
            description: 'Award-backed PG line',
            unitPrice: 80,
            currency: 'USD',
            unitPriceBase: 80,
            quotedQty: 5,
            uom: 'pcs',
            validUntil: new Date(supplierValidUntil),
          },
        },
      },
    });
    await prisma.procDemandAwardOperation.create({
      data: {
        id: ids.operationId,
        tenantId,
        demandGroupId: ids.groupId,
        actorUserId: actor.id,
        operationKeyHash: `operation-${ids.operationId}`,
        requestHash: `request-${ids.operationId}`,
        responseJson: { disposable: true },
      },
    });
    await prisma.procDemandAward.create({
      data: {
        id: ids.awardId,
        tenantId,
        operationId: ids.operationId,
        demandGroupId: ids.groupId,
        demandItemId: ids.itemId,
        offerId: ids.offerId,
        offerLineId: ids.offerLineId,
        quantity: 5,
        unitPrice: 80,
        currency: 'USD',
        unitPriceBase: 80,
        baseCurrency: 'USD',
        validUntil: new Date(supplierValidUntil),
        supplierName: 'Disposable PG Supplier',
        createdByUserId: actor.id,
      },
    });
  });

  afterAll(async () => {
    if (connected) {
      await prisma.supplierMarginFloor.deleteMany({ where: { tenantId } });
      await prisma.salesQuotation.deleteMany({ where: { tenantId } });
      await prisma.procDemandAward.deleteMany({ where: { tenantId } });
      await prisma.procDemandAwardOperation.deleteMany({ where: { tenantId } });
      await prisma.procSupplierOfferLine.deleteMany({
        where: { id: ids.offerLineId },
      });
      await prisma.procSupplierOffer.deleteMany({ where: { tenantId } });
      await prisma.procSupplierInquiry.deleteMany({ where: { tenantId } });
      await prisma.procDemandGroupItem.deleteMany({
        where: { demandGroupId: ids.groupId },
      });
      await prisma.procDemandGroup.deleteMany({ where: { tenantId } });
      await prisma.salesRfq.deleteMany({ where: { tenantId } });
      await prisma.crmCompany.deleteMany({ where: { id: ids.supplierCompanyId } });
      await prisma.$disconnect();
      connected = false;
    }
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalDatabaseAutoConnect === undefined) {
      delete process.env.DATABASE_AUTO_CONNECT;
    } else {
      process.env.DATABASE_AUTO_CONNECT = originalDatabaseAutoConnect;
    }
  });

  it('survives edit, recalculate, revision creation, and a fresh service bucket reload', async () => {
    const service = createQuotationsService(createRfqsService());
    const created = await service.createFromRfq(ids.rfqId, actor);
    const line = created.currentRevision.lines[0]!;
    expect(line.marginPct).toBe(20);
    expect(created.quotation.approvalRequired).toBe(false);
    // The draft predates a change to the supplier's policy.
    await prisma.supplierMarginFloor.create({ data: { tenantId, supplierCompanyId: ids.supplierCompanyId, minMarginPct: 25 } });
    const workspace = await service.getQuotationWorkspace(created.quotation.id, actor);
    expect(workspace.pricingPreview.approvalRequired).toBe(true);
    expect(workspace.currentRevisionSnapshotHash).toBe(created.currentRevisionSnapshotHash);
    const email = { listIdentities: jest.fn().mockResolvedValue([]), resolveIdentity: jest.fn().mockResolvedValue({}),
      submit: jest.fn() };
    const delivery = new QuotationDeliveryService(prisma, tenantContext as never, email as never, audit as never,
      createRfqsService(), service, {} as never);
    const context = await delivery.getContext(created.quotation.id, actor);
    expect(context.quotation.currentRevision).toMatchObject({ approvalRequired: true, approvalValid: false });
    await expect(delivery.createDelivery(created.quotation.id, {
      revisionId: created.currentRevision.revisionId, revisionNo: created.currentRevision.revisionNo,
      generatedDocumentId: randomUUID(), recipientCandidateId: 'contact:' + randomUUID(), senderIdentityId: 'test-sender',
      language: 'en', subject: 'Quotation', bodyText: 'Quotation attached',
    }, actor, randomUUID())).rejects.toMatchObject({ response: { code: 'CURRENT_REVISION_APPROVAL_REQUIRED' } });
    expect(await prisma.salesQuotationDelivery.count({ where: { quotationId: created.quotation.id } })).toBe(0);

    await service.updateRevisionRows(
      created.quotation.id,
      {
        revisionId: created.currentRevision.revisionId,
        revisionNo: created.currentRevision.revisionNo,
        baseSnapshotHash: created.currentRevisionSnapshotHash,
        rows: [
          {
            type: 'product',
            lineId: line.id,
            ...(line.productId ? { productId: line.productId } : {}),
            requestedText: 'Edited award-backed PG description',
            quantity: line.quantity,
            uom: line.uom,
          },
        ],
      },
      actor,
    );
    const repriced = await service.recalculatePricing(created.quotation.id, actor);
    expect(repriced.currentRevision.lines[0]?.floorBreached).toBe(true);
    expect(repriced.quotation.approvalRequired).toBe(true);
    expect(alerts.createAlert).toHaveBeenCalledWith(expect.objectContaining({ category: 'low_margin_warning', detail: expect.stringContaining('25%') }));
    await service.createRevision(created.quotation.id, actor);

    const durable = await prisma.salesQuotation.findFirstOrThrow({
      where: { id: created.quotation.id, tenantId },
      select: { revisionsJson: true, validUntil: true },
    });
    const durableRevisions = durable.revisionsJson as unknown as QuotationRevision[];
    expect(durableRevisions).toHaveLength(2);
    expect(durableRevisions[0]!.lines[0]).toMatchObject({
      requestedText: 'Edited award-backed PG description',
      pricingBasisSnapshot: {
        source: 'proc_demand_award',
        awards: [{ awardId: ids.awardId }],
      },
    });
    expect(durable.validUntil).toBe(supplierValidUntil);

    const reloaded = await createQuotationsService(
      createRfqsService(),
    ).getQuotationWorkspace(created.quotation.id, actor);
    expect(reloaded.quotation.currentRevisionNo).toBe(2);
    expect(reloaded.revisions).toHaveLength(2);
    expect(reloaded.quotation.validUntil).toBe(supplierValidUntil);
    expect(reloaded.currentRevision.validUntil).toBe(supplierValidUntil);
    expect(reloaded.currentRevision.lines[0]).toMatchObject({
      requestedText: 'Edited award-backed PG description',
      pricingBasisSnapshot: {
        source: 'proc_demand_award',
        quotationUnitCost: '80',
        awards: [
          {
            awardId: ids.awardId,
            supplierCompanyId: ids.supplierCompanyId,
            supplierValidUntil,
          },
        ],
      },
    });
  });
});

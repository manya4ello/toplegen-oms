import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { configurationRevision, mirrorDays } from '../integrations/sync/document-mirror-evidence';
import { newClientLedgerReport } from '../integrations/icount/icount-client-ledger';
import { Workbook } from 'exceljs';
import http from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import type { PermissionCode } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { RequestContextService } from '../common/request-context.service';
import { TenantContextService } from '../common/tenant-context.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { DatabaseModule } from '../database/database.module';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { MeetingClassificationService } from './meeting-classification.service';
import { MeetingFunnelService } from './meeting-funnel.service';
import { MeetingReportController } from './meeting-report.controller';
import { MeetingReportService } from './meeting-report.service';
import { MeetingShipmentsService } from './meeting-shipments.service';
import { TradeAnalyticsService } from './trade-analytics.service';

const database = process.env.TEST_POSTGRES_URL;
const describePg = database ? describe : describe.skip;

@Global()
@Module({ providers: [TenantContextService, RequestContextService], exports: [TenantContextService, RequestContextService] })
class MeetingTestContextModule {}

jest.setTimeout(60_000);
describePg('meeting report PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const foreignId = randomUUID();
  const directorId = randomUUID();
  const all: PermissionCode[] = ['dashboard.read', 'companies.read', 'shipment.read', 'sales_order.read', 'purchase_order.read', 'pricing.cost.read', 'rfq.read', 'quotation.read', 'balances.read'];
  const anchor = { period: 'week', anchor: '2026-12-02' };
  const previousEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_AUTO_CONNECT: process.env.DATABASE_AUTO_CONNECT,
    TENANT_GUARD_GLOBAL: process.env.TENANT_GUARD_GLOBAL,
    AUTH_SESSION_SECRET: process.env.AUTH_SESSION_SECRET,
  };
  let db: PrismaService;
  let context: TenantContextService;
  let app: INestApplication;
  let token: string;
  let costDenied: string;
  let noTrade: string;
  let noDashboard: string;
  let serviceToken: string;

  async function principal(id: string, permissions: PermissionCode[], principalType: 'human' | 'service' = 'human') {
    const secret = 'tpl_pat_' + randomUUID().replaceAll('-', '');
    const code = principalType === 'service' ? 'service_agent' : `meeting_${id}`;
    if (principalType === 'human') {
      await db.authRole.create({ data: { code, tenantId, displayName: 'Synthetic meeting permissions',
        description: 'Disposable report permissions', isSystem: false, permissionsJson: permissions } });
    }
    await db.authUser.create({ data: { id, tenantId, login: `report-${id}@example.test`, displayName: 'Synthetic meeting staff',
      rolesJson: [code], permissionsJson: permissions, principalType } });
    await db.apiToken.create({ data: { tenantId, userId: id, name: 'Synthetic meeting report',
      tokenHash: createHash('sha256').update(secret).digest('hex'), prefix: secret.slice(0, 16), expiresAt: new Date(Date.now() + 3_600_000) } });
    return secret;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = database;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    process.env.TENANT_GUARD_GLOBAL = 'true';
    process.env.AUTH_SESSION_SECRET = randomBytes(32).toString('hex');
    const testing = await Test.createTestingModule({
      imports: [MeetingTestContextModule, DatabaseModule],
      controllers: [MeetingReportController],
      providers: [AuthGuard, PermissionsGuard, AuditService, CurrenciesService, TradeAnalyticsService,
        MeetingReportService, MeetingClassificationService, MeetingFunnelService, MeetingShipmentsService, {
          provide: AuthService, inject: [PrismaService, AuditService, TenantContextService],
          useFactory: (prisma: PrismaService, audit: AuditService, tenant: TenantContextService) =>
            new AuthService(prisma, audit, {} as never, tenant, {} as never, {} as never, undefined,
              new DeploymentProfileService({ NODE_ENV: 'test', DEPLOYMENT_PROFILE: 'legacy_saas' })),
        }],
    }).compile();
    db = testing.get(PrismaService);
    context = testing.get(TenantContextService);
    const requestContext = testing.get(RequestContextService);
    await db.connectIfConfigured();
    for (const id of [tenantId, foreignId]) {
      await db.tenant.create({ data: { id, name: 'Synthetic meeting report tenant', slug: `meeting-${id}`, defaultCurrency: 'ILS',
        trialEndsAt: new Date('2030-01-01'), isTestTenant: true } });
    }
    token = await principal(directorId, all);
    costDenied = await principal(randomUUID(), all.filter(code => code !== 'pricing.cost.read'));
    noTrade = await principal(randomUUID(), all.filter(code => code !== 'purchase_order.read'));
    noDashboard = await principal(randomUUID(), []);
    serviceToken = await principal(randomUUID(), all, 'service');
    const makeCompany = (organization: string, name: string, countryCode: string | null) => db.crmCompany.create({
      data: { tenantId: organization, legalName: name, displayName: name, countryCode },
    });
    const [buyer, supplier, unclassified, uat] = await Promise.all([
      makeCompany(tenantId, 'Workshop Buyer', 'IL'), makeCompany(tenantId, 'Steel Supplier', 'DE'),
      makeCompany(tenantId, 'Workshop Unknown Country', null), makeCompany(tenantId, 'Workshop [UAT]', null),
      makeCompany(foreignId, 'Workshop Foreign Secret', null),
    ]);
    for (const [organization, fromCurrency, rateDate, rate, source] of [
      ['default', 'USD', '2026-11-27', '3.6', 'bank_of_israel'],
      [foreignId, 'USD', '2026-11-29', '88', 'manual'],
      ['default', 'USD', '2026-12-07', '67', 'bank_of_israel'],
    ] as const) {
      await db.exchangeRate.createMany({ data: [{ tenantId: organization, fromCurrency, toCurrency: 'ILS', rate, rateDate: new Date(rateDate), source }], skipDuplicates: true });
    }
    const orderLine = randomUUID();
    const order = await db.salesOrder.create({ data: {
      tenantId, orderNo: 'SO-MEETING-1', status: 'confirmed', companyId: buyer.id, customerCompanyName: buyer.displayName,
      responsibleUserId: directorId, responsibleUserName: 'Synthetic director', currencyCode: 'USD', totalAmount: '500.00',
      promisedDate: '', linkedQuotationNo: '', linkedRfqNo: '', paymentTerms: '', incoterm: '', balanceSummary: '', nextAction: '',
      linesJson: [], fulfillmentJson: {}, linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [], confirmedAt: new Date('2026-11-20'),
      pricesLockedAt: new Date('2026-11-20'), lockedPricesJson: [{ id: orderLine, unitPrice: 'USD 10.00' }],
    } });
    const uatOrder = await db.salesOrder.create({ data: {
      tenantId, orderNo: 'SO-MEETING-2', status: 'confirmed', customerCompanyName: 'UAT Workshop Buyer',
      responsibleUserId: directorId, responsibleUserName: 'Synthetic director', currencyCode: 'USD', totalAmount: '500.00',
      promisedDate: '', linkedQuotationNo: '', linkedRfqNo: '', paymentTerms: '', incoterm: '', balanceSummary: '', nextAction: '',
      linesJson: [], fulfillmentJson: {}, linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [],
      confirmedAt: new Date('2026-11-20'),
    } });
    const shipmentDefaults = { routeLabel: '', logisticsOwner: '', trackingRef: 'SHARED-522', mode: '', carrierName: '', fromLocation: '',
      toLocation: '', customsState: '', completionSummary: '', nextAction: '', milestonesJson: [], loadsJson: [], receiptsJson: [], summaryJson: {}, timelineJson: [] };
    const shipment = await db.logShipment.create({ data: { ...shipmentDefaults, tenantId, shipmentNo: 'SH-MEETING-1', status: 'dispatched',
      direction: 'outgoing', sourceSalesOrderId: order.id } });
    await db.logShipment.create({ data: { ...shipmentDefaults, tenantId, shipmentNo: 'SH-MEETING-UNALLOCATED', status: 'delivered', direction: 'outgoing' } });
    const uatShipment = await db.logShipment.create({ data: { ...shipmentDefaults, tenantId, shipmentNo: 'SH-MEETING-2', status: 'dispatched',
      direction: 'outgoing', sourceSalesOrderId: uatOrder.id } });
    await db.logShipment.create({ data: { ...shipmentDefaults, tenantId, shipmentNo: 'SH-MEETING-3', status: 'delivered',
      direction: 'outgoing', sourceSalesOrderId: uatOrder.id } });
    const uatOperation = await db.logShipmentOperation.create({ data: { tenantId, shipmentId: uatShipment.id, kind: 'customer_dispatch',
      actorUserId: directorId, operationKeyHash: randomUUID(), requestHash: randomUUID(), responseJson: {} } });
    await db.logShipmentEvent.create({ data: { tenantId, shipmentId: uatShipment.id, operationId: uatOperation.id, eventType: 'customer_dispatch',
      quantity: 1, location: '', note: '', evidenceJson: {}, actorUserId: directorId, actorName: 'Synthetic director', occurredAt: new Date('2026-12-02T09:00:00Z') } });
    const line = await db.logShipmentLine.create({ data: { tenantId, shipmentId: shipment.id,
      sourceSalesOrderLineId: orderLine, description: 'Steel', quantity: 15, uom: 'pcs', sourceEvidenceJson: {} } });
    const unpriced = await db.logShipmentLine.create({ data: { tenantId, shipmentId: shipment.id,
      sourceSalesOrderLineId: randomUUID(), description: 'Unverified price', quantity: 5, uom: 'pcs', sourceEvidenceJson: {} } });
    for (const [eventType, occurredAt, quantity, shipmentLineId] of [
      ['customer_dispatch', new Date('2026-11-28T22:30:00Z'), 2, line.id],
      ['customer_dispatch', new Date('2026-12-01T09:00:00Z'), 3, line.id],
      ['customer_dispatch', new Date('2026-12-02T09:00:00Z'), 1, unpriced.id],
      ['customer_delivery', new Date('2026-12-02T09:00:00Z'), 8, line.id],
      ['customer_dispatch', new Date('2026-11-28T18:00:00Z'), 1, line.id],
    ] as const) {
      const operation = await db.logShipmentOperation.create({ data: { tenantId, shipmentId: shipment.id, kind: eventType,
        actorUserId: directorId, operationKeyHash: randomUUID(), requestHash: randomUUID(), responseJson: {} } });
      await db.logShipmentEvent.create({ data: { tenantId, shipmentId: shipment.id, shipmentLineId, operationId: operation.id, eventType,
        quantity, location: '', note: '', evidenceJson: {}, actorUserId: directorId, actorName: 'Synthetic director', occurredAt } });
    }
    const purchases = [
      { recordNo: 'TRD-MEETING-LEGACY', purchaseDate: new Date('2026-11-29'), purchaseCurrencyCode: 'USD', purchaseTotalAmount: '25', purchaseReference: 'SHARED-PO-44',
        customerCompanyId: buyer.id, customerCompanyName: buyer.displayName, mode: 'historical_completed', trackingStage: 'delivered', trackingRef: shipment.trackingRef },
      { recordNo: 'TRD-MEETING-UNDATED', purchaseReference: 'UNDATED-28', purchaseCurrencyCode: 'ILS', purchaseTotalAmount: '40' },
      { recordNo: 'TRD-MEETING-UAT', purchaseDate: new Date('2026-12-01'), purchaseCurrencyCode: 'ILS', purchaseTotalAmount: '777', customerCompanyId: uat.id },
      { recordNo: 'TRD-MEETING-GAP', purchaseDate: new Date('2026-12-01'), purchaseCurrencyCode: 'CAD', purchaseTotalAmount: '13', customerCompanyId: unclassified.id },
      { recordNo: 'TRD-MEETING-CURRENCY', purchaseDate: new Date('2026-12-02'), purchaseCurrencyCode: '', purchaseTotalAmount: '19' },
      { recordNo: 'TRD-MEETING-2', purchaseDate: new Date('2026-12-01'), purchaseCurrencyCode: 'ILS', purchaseTotalAmount: '1',
        customerCompanyName: 'UAT Workshop Buyer', trackingStage: 'delivered' },
      { recordNo: 'TRD-MEETING-FOREIGN', tenantId: foreignId, purchaseDate: new Date('2026-12-02'), purchaseCurrencyCode: 'ILS', purchaseTotalAmount: '999' },
    ];
    for (const purchase of purchases) {
      await db.procDirectTradeRecord.create({ data: { tenantId, supplierCompanyId: supplier.id,
        supplierCompanyName: supplier.displayName, createdByUserId: directorId, createdByName: 'Synthetic director', linesJson: [], ...purchase } });
    }
    const original = { fileName: 'purchase-order.pdf', mimeType: 'application/pdf', fileSize: 123, contentHash: 'e'.repeat(64) };
    const sourceForm = { sourceReference: 'SHARED-PO-44', normalizedReference: 'shared-po-44', supplierCompanyId: supplier.id, sourceIssuedAt: '2026-11-29' };
    const lease = randomUUID();
    const expiresAt = new Date(Date.now() + 60_000);
    await db.$transaction(async tx => {
      const preview = await tx.externalIntakePreview.create({ data: { tenantId, kind: 'supplier_po', actorUserId: directorId,
        inputJson: sourceForm, filesJson: [original], reconciliationJson: {}, previewHash: 'd'.repeat(64), expiresAt } });
      await tx.externalIntakeOperation.create({ data: { tenantId, kind: 'supplier_po', actorUserId: directorId, previewId: preview.id,
        operationKeyHash: 'a'.repeat(64), requestHash: 'b'.repeat(64) } });
      await tx.externalIntakePreview.update({ where: { id: preview.id }, data: { status: 'applying',
        leaseToken: lease, leaseUntil: expiresAt, leaseGeneration: 1 } });
      await tx.$queryRaw`SELECT set_config('toplegen.external_intake_lease_token', ${lease}, true), set_config('toplegen.external_intake_lease_generation', '1', true)`;
      await tx.procPurchaseOrder.create({ data: {
        tenantId, poNo: 'PO-MEETING-LEGACY', status: 'historical_executed', origin: 'external_history', supplierCompanyId: supplier.id, supplierCompanyName: supplier.displayName,
        currencyCode: 'USD', externalSourceIssuedAt: sourceForm.sourceIssuedAt, externalSourceReference: sourceForm.sourceReference,
        externalSourceReferenceNormalized: sourceForm.normalizedReference, externalSourceHash: original.contentHash,
        externalSourceJson: { input: sourceForm, files: [{ ...original, storageIdentity: 'c'.repeat(64) }], createdByPreviewId: preview.id },
        historicalFactsJson: sourceForm,
        totalAmount: '25', responsibleUser: 'Synthetic director', linkedOrderNo: '', etaDate: '', paymentTerms: '', incoterm: '', nextAction: '',
        linesJson: [], linkedSalesOrderJson: Prisma.JsonNull, sourceOfferJson: Prisma.JsonNull, linkedShipmentsJson: [], timelineJson: [],
      } });
    });
    app = testing.createNestApplication();
    app.use((_req: unknown, _res: unknown, next: () => void) =>
      requestContext.run({ requestId: randomUUID() }, () => context.run(tenantId, next)));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  const request = () => http(app.getHttpServer());
  const read = (path: string, query: Record<string, string> = anchor, pat = token) =>
    request().get(path).query(query).auth(pat, { type: 'bearer' });

  it('allocates dispatches by their Jerusalem day and actual partial quantities, keeping legacy candidates out of totals', async () => {
    const scoped = await context.run(tenantId, async () => db.crmCompany.findMany({ select: { tenantId: true } }));
    expect(scoped.length).toBeGreaterThan(0);
    expect(new Set(scoped.map(company => company.tenantId))).toEqual(new Set([tenantId]));
    expect(db.lastGuardInjection).toMatchObject({ tenantId, model: 'CrmCompany', operation: 'findMany' });
    const native = await read('/reports/meeting').expect(200).expect('Cache-Control', 'private, no-store');
    const publicResponse = await read('/api/v1/analytics/meeting').expect(200);
    expect(publicResponse.body).toEqual(native.body);
    expect(native.body).toMatchObject({
      timeZone: 'Asia/Jerusalem',
      current: { from: '2026-11-29', to: '2026-12-05', shipments: { documentCount: 1, rowCount: 3, ilsAmount: '180',
        currencies: [{ currency: 'USD', amount: '50' }], coverage: { missingAmount: 1 },
        groups: [expect.objectContaining({ name: 'Workshop Buyer', territory: 'israel', countryCode: 'IL' })] } },
      previous: { from: '2026-11-22', to: '2026-11-28', shipments: { documentCount: 1, rowCount: 1, ilsAmount: '36' } },
      unallocated: { shipments: { documentCount: 2, ilsAmount: null, coverage: { missingDate: 2 } } },
      coverageSources: { legacyDirectTradeShipments: 'unverified_dispatch_date' },
    });
    const detail = await read('/api/v1/analytics/meeting/rows', { ...anchor, section: 'shipments' }).expect(200);
    expect(detail.body.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ date: '2026-11-29', dateBasis: 'customer_dispatch_event', amount: '20', ilsAmount: '72', rate: '3.6',
        rateDate: '2026-11-27', rateBasis: 'prior_day', rateSource: 'bank_of_israel' }),
    ]));
    const untimed = await read('/reports/meeting/rows', { ...anchor, section: 'shipments', comparison: 'unallocated', issue: 'missing_date' }).expect(200);
    expect(untimed.body.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ number: 'TRD-MEETING-LEGACY', date: null, reasons: ['legacy_dispatch_date_unverified'] }),
      expect.objectContaining({ number: 'SH-MEETING-UNALLOCATED', date: null, reasons: ['native_dispatch_event_missing'] }),
    ]));
  });

  it('tracks currency and rate gaps separately, classifies suppliers, and excludes foreign and UAT records', async () => {
    const base = await read('/reports/meeting').expect(200);
    expect(base.body).toMatchObject({
      current: { purchases: { documentCount: 3, ilsAmount: '90', coverage: { missingCurrency: 1, missingRate: 1 },
        groups: [expect.objectContaining({ name: 'Steel Supplier', countryCode: 'DE', territory: 'abroad' })] } },
      unallocated: { purchases: { documentCount: 1, ilsAmount: null, coverage: { missingDate: 1 } } },
      companiesWithoutCountry: { total: 1, rows: [expect.objectContaining({ name: 'Workshop Unknown Country' })] },
      invoices: { status: 'source_disconnected' }, receipts: { status: 'source_disconnected' },
    });
    const withUat = await read('/reports/meeting', { ...anchor, includeUat: 'true' }).expect(200);
    expect(withUat.body.current.purchases).toMatchObject({ documentCount: 5, ilsAmount: '868' });
    expect(withUat.body.current.shipments).toMatchObject({ documentCount: 2, rowCount: 4 });
    expect(withUat.body.unallocated.shipments).toMatchObject({ documentCount: 4 });
    const purchaseRows = await read('/reports/meeting/rows', { ...anchor, section: 'purchases' }).expect(200);
    expect(purchaseRows.body.rows).toEqual(expect.arrayContaining([expect.objectContaining({ number: 'PO-MEETING-LEGACY', dateBasis: 'source_issued_at' })]));
    expect(purchaseRows.body.rows.map((row: { number: string }) => row.number)).not.toContain('TRD-MEETING-LEGACY');
    expect(withUat.body.companiesWithoutCountry.total).toBe(2);
    const rows = await read('/reports/meeting/rows', { ...anchor, section: 'purchases', issue: 'missing_currency', limit: '1' }).expect(200);
    expect(rows.body).toMatchObject({ total: 1, rows: [{ number: 'TRD-MEETING-CURRENCY', currency: null, amount: '19', issues: ['missing_currency'] }] });
    await db.integrationConfig.create({ data: { tenantId, provider: 'icount', credentialsJson: 'synthetic-no-network' } });
    try {
      const configured = await read('/reports/meeting').expect(200);
      expect(configured.body.invoices).toEqual({ status: 'source_unverified' });
      expect(configured.body.receipts).toEqual({ status: 'source_unverified' });
    } finally {
      await db.integrationConfig.delete({ where: { tenantId_provider: { tenantId, provider: 'icount' } } });
    }
  });

  it('enforces human and section permissions consistently for native, public drilldowns and the binary workbook', async () => {
    await request().get('/api/v1/analytics/meeting').query(anchor).expect(401);
    await read('/api/v1/analytics/meeting', anchor, noDashboard).expect(403);
    await read('/reports/meeting/excel', anchor, serviceToken).expect(403);
    const low = await read('/api/v1/analytics/meeting', anchor, costDenied).expect(200);
    expect(low.body.current.purchases).toEqual({ status: 'permission_required' });
    expect(low.body.current.shipments.status).toBe('available');
    const lowRows = await read('/reports/meeting/rows', { ...anchor, section: 'purchases' }, costDenied).expect(200);
    expect(lowRows.body).toMatchObject({ status: 'permission_required', total: 0, rows: [] });
    for (const pat of [token, costDenied]) {
      const file = await read('/api/v1/analytics/meeting/excel', anchor, pat)
        .buffer(true).parse((res, callback) => {
          const chunks: Buffer[] = [];
          res.on('data', chunk => chunks.push(Buffer.from(chunk)));
          res.on('end', () => callback(null, Buffer.concat(chunks)));
          res.on('error', callback);
        }).expect(200).expect('Content-Type', /spreadsheetml/).expect('Content-Disposition', /meeting-week-2026-12-02.xlsx/);
      const workbook = new Workbook();
      await workbook.xlsx.load(file.body);
      const allCells: string[] = [];
      workbook.eachSheet(sheet => sheet.eachRow(row => row.eachCell(cell => allCells.push(cell.text))));
      expect(allCells).toContain('SH-MEETING-1');
      expect(allCells).toContain('TRD-MEETING-LEGACY'); // shared only as unallocated shipment evidence
      expect(allCells).not.toContain('TRD-MEETING-FOREIGN');
      expect(allCells).not.toContain('TRD-MEETING-UAT');
      if (pat === token) expect(allCells).toContain('TRD-MEETING-CURRENCY');
      else expect(allCells).not.toContain('TRD-MEETING-CURRENCY');
    }
  });

  it('keeps a real dispatch once when explicitly linked to a trade that also carries tracking', async () => {
    const trade = await db.procDirectTradeRecord.findUniqueOrThrow({ where: { tenantId_recordNo: { tenantId, recordNo: 'TRD-MEETING-LEGACY' } } });
    const shipment = await db.logShipment.findUniqueOrThrow({ where: { tenantId_shipmentNo: { tenantId, shipmentNo: 'SH-MEETING-1' } } });
    const link = { tenantId, tradeId: trade.id, shipmentId: shipment.id };
    await db.directTradeShipmentLink.create({ data: link });
    try {
      const report = await read('/reports/meeting').expect(200);
      expect(report.body.current.shipments).toMatchObject({ documentCount: 1, rowCount: 3, ilsAmount: '180' });
      const gaps = await read('/reports/meeting/rows', { ...anchor, section: 'shipments', comparison: 'unallocated' }).expect(200);
      expect(gaps.body.rows.map((r: { number: string }) => r.number)).not.toContain(trade.recordNo);
    } finally {
      await db.directTradeShipmentLink.delete({ where: { tenantId_tradeId_shipmentId: link } });
    }
  });

  it('reconciles issued invoices and credits, separates receipt facts and counts a linked trade payment once', async () => {
    const trade = await db.procDirectTradeRecord.findUniqueOrThrow({ where: { tenantId_recordNo: { tenantId, recordNo: 'TRD-MEETING-LEGACY' } } });
    const config = await db.integrationConfig.create({ data: { tenantId, provider: 'icount', credentialsJson: 'synthetic-mirror' } });
    const fromDate = '2026-11-01', throughDate = '2026-12-05', testDay = new Date('2026-12-01');
    const docs = await Promise.all(([
      ['tax_invoice', '100', '100'], ['credit_note', '101', '15'], ['receipt', '102', '25'],
      ['tax_invoice_receipt', '103', '40'], ['tax_invoice', '104', '999'], ['receipt', '105', '33'],
    ] as const).map(([docType, docNo, totalAmount]) => db.fiscalDocument.create({ data: { tenantId, provider: 'icount', docType,
      docNo, externalId: docNo, currencyCode: 'ILS', totalAmount, issuedAt: testDay, companyId: trade.customerCompanyId,
      status: docNo === '104' ? 'cancelled' : 'issued', rawJson: { sourceData: { currency_code: 'ILS', is_cancelled: docNo === '104', is_cancellation: docNo === '105' } } } })));
    const receipt = docs[2]!;
    const entry = await db.finBalanceEntry.create({ data: { tenantId, kind: 'receivable', companyId: trade.customerCompanyId!,
      companyName: 'Workshop Buyer', referenceType: 'invoice', referenceNo: randomUUID(), currencyCode: 'ILS', originalAmount: 25, amount: '25', openAmount: 0, dueDate: '2026-12-01', status: 'settled', note: '' } });
    const event = await db.finBalanceEvent.create({ data: { tenantId, balanceEntryId: entry.id, sourceFiscalDocumentId: receipt.id,
      eventType: 'settled', sourceType: 'fiscal_document', sourceId: receipt.id, currencyCode: 'ILS', signedAmount: -25, openAmountAfter: 0,
      actorUserId: directorId, actorName: 'Synthetic finance', occurredAt: testDay } });
    const pay = (amount: string, direction: string, balanceEventId?: string) => db.procDirectTradePayment.create({ data: {
      tenantId, recordId: trade.id, direction, amount, currencyCode: 'ILS', paymentDate: testDay,
      payer: 'Example Buyer', payee: 'Example Seller', bank: 'Private bank', reference: 'Private reference', createdBy: directorId,
      operationHash: randomUUID(), requestHash: randomUUID(), balanceEventId } });
    const linkedPayment = await pay('25', 'incoming', event.id);
    const unlinkedPayment = await pay('10', 'incoming');
    await pay('75', 'outgoing');
    const ledger = { ...newClientLedgerReport(fromDate, throughDate), phase: 'verified', outcome: 'matched', clientSetStable: true,
      retrievedThrough: new Date().toISOString(), sourceClientCount: 0, notAttemptedCount: 0 };
    const reportJson = { version: 1, scope: 'imported_document_mirror', outcome: 'matched', nativeLedgerCompared: false,
      configurationRevision: configurationRevision(config.id, config.credentialsJson), fromDate, throughDate,
      sourceCount: docs.length, localCount: docs.length, missingCount: 0, unexpectedCount: 0, documentMismatchCount: 0, unknownFinancialCount: 0,
      mirrorDays: mirrorDays(docs), clientLedger: ledger };
    await db.externalSyncLog.create({ data: { tenantId, provider: 'icount', entityType: 'documents', status: 'done', finishedAt: new Date(),
      reportJson: reportJson as unknown as Prisma.InputJsonValue } });
    try {
      const report = await read('/reports/meeting').expect(200);
      expect(report.body.current).toMatchObject({
        invoices: { status: 'available', documentCount: 3, ilsAmount: '125', groups: [{ territory: 'israel', ilsAmount: '125' }] },
        receipts: { status: 'available', documentCount: 2, ilsAmount: '65' },
        receiptReconciliation: { status: 'available', linked: { ilsAmount: '25' }, additional: { ilsAmount: '40' }, combined: null, overlapStatus: 'unresolved' },
        tradeReceipts: { status: 'available', documentCount: 2, ilsAmount: '35' },
      });
      const native = await read('/reports/meeting/rows', { ...anchor, section: 'tradeReceipts' }).expect(200);
      expect(native.body).toMatchObject({ total: 2 });
      expect(JSON.stringify(native.body)).not.toMatch(/Private bank|Private reference/);
      const limited = await read('/reports/meeting', anchor, noTrade).expect(200);
      expect(limited.body.current.tradeReceipts.status).toBe('permission_required');
      expect(limited.body.current.receipts.ilsAmount).toBe('65');
      // Fiscal issue date stays in this window even when both bank payments belong to the prior window.
      await db.procDirectTradePayment.updateMany({ where: { tenantId, id: { in: [linkedPayment.id, unlinkedPayment.id] } },
        data: { paymentDate: new Date('2026-11-27') } });
      const split = await read('/reports/meeting').expect(200);
      expect(split.body.current).toMatchObject({ receipts: { ilsAmount: '65' }, tradeReceipts: { rowCount: 0 },
        receiptReconciliation: { linked: { ilsAmount: '25' }, additional: { ilsAmount: '40' }, combined: { ilsAmount: '40' }, overlapStatus: 'reconciled' } });
      expect(split.body.previous.receiptReconciliation).toMatchObject({ combined: { ilsAmount: '35' }, overlapStatus: 'reconciled' });
      const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      const start = today.slice(0, 4) + '-01-01';
      const cutoff = start;
      const partialLedger = { ...ledger, requestedPeriod: { startDate: start, endDate: cutoff } };
      const partialLog = await db.externalSyncLog.create({ data: { tenantId, provider: 'icount', entityType: 'documents', status: 'done', finishedAt: new Date(),
        reportJson: { ...reportJson, fromDate: start, throughDate: cutoff, mirrorDays: {}, sourceCount: 0, localCount: 0,
          clientLedger: partialLedger } as unknown as Prisma.InputJsonValue } });
      try {
        const current = await read('/reports/meeting', { anchor: today, period: 'year' }).expect(200);
        expect(current.body.current.invoices).toMatchObject({ status: 'partial', coveredThrough: cutoff, documentCount: 0 });
        const partialRows = await read('/reports/meeting/rows', { anchor: today, period: 'year', section: 'invoices' }).expect(200);
        expect(partialRows.body).toMatchObject({ status: 'partial', coveredThrough: cutoff, total: 0 });
        expect(current.body.previous.invoices.status).toBe('source_unverified');
      } finally {
        await db.externalSyncLog.delete({ where: { id: partialLog.id } });
      }
      await db.fiscalDocument.update({ where: { id: receipt.id, tenantId }, data: { totalAmount: 30 } });
      const stale = await read('/reports/meeting/rows', { ...anchor, section: 'receipts' }).expect(200);
      expect(stale.body).toMatchObject({ status: 'source_unverified', total: 0, rows: [] });
      await db.fiscalDocument.update({ where: { id: receipt.id, tenantId }, data: { totalAmount: 25 } });
      await db.integrationConfig.update({ where: { id: config.id }, data: { credentialsJson: 'synthetic-rotated' } });
      const rotated = await read('/reports/meeting').expect(200);
      expect(rotated.body.current.invoices).toEqual({ status: 'source_unverified' });
    } finally {
      await db.integrationConfig.delete({ where: { id: config.id } });
    }
  });

  it.each([
    ['month', '2026-12-02', '2026-12-01', '2026-12-31', '2026-11-01', '2026-11-30'],
    ['quarter', '2026-12-02', '2026-10-01', '2026-12-31', '2026-07-01', '2026-09-30'],
    ['year', '2026-12-02', '2026-01-01', '2026-12-31', '2025-01-01', '2025-12-31'],
    ['year', '1999-12-02', '1999-01-01', '1999-12-31', '1998-01-01', '1998-12-31'],
  ])('selects complete %s and immediately preceding matching calendar span', async (period, date, from, to, priorFrom, priorTo) => {
    const response = await read('/reports/meeting', { period, anchor: date }).expect(200);
    expect(response.body).toMatchObject({ current: { from, to }, previous: { from: priorFrom, to: priorTo } });
  });

  it('uses the retained outbound dispatch journal once and withholds mutable historical prices after repricing', async () => {
    const source = await db.salesOrder.findUniqueOrThrow({ where: { tenantId_orderNo: { tenantId, orderNo: 'SO-MEETING-1' } } });
    const line = (source.lockedPricesJson as { id: string }[])[0]!;
    const log = { id: 'dispatch-1796202000000', eventType: 'dispatch', quantity: 2, recordedAt: '2026-12-02T09:00:00.000Z', uom: 'pcs', loadId: 'load-legacy-1' };
    const setup = { tenantId, origin: 'sourced', direction: 'legacy', status: 'in_transit', routeLabel: '', logisticsOwner: '',
      trackingRef: 'SHARED-522', mode: '', carrierName: '', fromLocation: '', toLocation: '', customsState: '', completionSummary: '',
      nextAction: '', milestonesJson: [], loadsJson: [{ id: log.loadId, linkedSalesOrderLineId: line.id }],
      linkedSalesOrderNo: source.orderNo, linkedSalesOrderJson: { id: source.id }, receiptsJson: [log, log], summaryJson: {}, timelineJson: [] };
    const historical = await db.logShipment.create({ data: { ...setup, shipmentNo: 'SH-MEETING-LEGACY-SALE' } });
    const canonicalLine = await db.logShipmentLine.create({ data: { tenantId, shipmentId: historical.id, sourceSalesOrderLineId: line.id,
      description: 'Historical normalized load', quantity: 4, uom: 'pcs', sourceEvidenceJson: {} } });
    const movement = await db.logShipmentOperation.create({ data: { tenantId, shipmentId: historical.id, kind: 'customer_dispatch',
      actorUserId: directorId, operationKeyHash: randomUUID(), requestHash: randomUUID(), responseJson: {} } });
    const newer = new Date('2026-12-03T09:00:00Z');
    const normalized = await db.logShipmentEvent.create({ data: { tenantId, shipmentId: historical.id, shipmentLineId: canonicalLine.id,
      operationId: movement.id, eventType: 'customer_dispatch', quantity: 4, location: '', note: '', evidenceJson: {},
      actorUserId: directorId, actorName: 'Synthetic director', occurredAt: newer } });
    const mirror = { ...log, id: normalized.id, recordedAt: newer.toISOString(), quantity: 4 };
    const uncertain = { ...mirror, id: 'dispatch-' + newer.getTime() };
    await db.logShipment.update({ where: { id: historical.id }, data: { receiptsJson: [log, log, mirror, uncertain] } });
    await db.logShipment.create({ data: { ...setup, shipmentNo: 'SH-MEETING-LEGACY-INBOUND', linkedPurchaseOrderNo: 'PO-INBOUND' } });
    await db.logShipment.create({ data: { ...setup, shipmentNo: 'SH-MEETING-LEGACY-CONFLICT', receiptsJson: [log, { ...log, quantity: 4 }] } });
    await db.logShipment.update({ where: { tenantId_shipmentNo: { tenantId, shipmentNo: 'SH-MEETING-1' } }, data: { receiptsJson: [log] } });
    const detail = await read('/reports/meeting/rows', { ...anchor, section: 'shipments' }).expect(200);
    expect(detail.body.total).toBe(5);
    expect(detail.body.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ number: 'SH-MEETING-LEGACY-SALE', date: '2026-12-02', dateBasis: 'legacy_dispatch_receipt', quantity: '2', amount: '20' }),
      expect.objectContaining({ number: 'SH-MEETING-LEGACY-SALE', date: '2026-12-03', dateBasis: 'customer_dispatch_event', quantity: '4', amount: '40' }),
    ]));
    const unallocated = await read('/reports/meeting/rows', { ...anchor, section: 'shipments', comparison: 'unallocated' }).expect(200);
    expect(unallocated.body.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ number: 'SH-MEETING-LEGACY-CONFLICT', reasons: ['legacy_dispatch_receipt_unverified'] }),
      expect.objectContaining({ number: 'SH-MEETING-LEGACY-SALE', reasons: ['legacy_dispatch_receipt_possible_duplicate'] }),
    ]));
    expect(unallocated.body.rows.map((row: { number: string }) => row.number)).not.toContain('SH-MEETING-LEGACY-INBOUND');
    await db.salesOrder.update({ where: { id: source.id }, data: {
      priceUnlockApprovedBy: 'Synthetic approver', lockedPricesJson: [{ id: line.id, unitPrice: 'USD 999.00' }],
    } });
    const repriced = await read('/reports/meeting/rows', { ...anchor, section: 'shipments' }).expect(200);
    expect(repriced.body.total).toBe(5);
    expect(repriced.body.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ number: 'SH-MEETING-1', quantity: '2', amount: null, ilsAmount: null,
        issues: ['missing_amount'], reasons: ['dispatch_price_history_unverified'] }),
      expect.objectContaining({ number: 'SH-MEETING-LEGACY-SALE', amount: null, ilsAmount: null,
        issues: ['missing_amount'], reasons: ['dispatch_price_history_unverified'] }),
    ]));
    const approvedAt = new Date('2026-12-02T15:00:00Z');
    const approved = { at: approvedAt.toISOString(), label: 'Price change approved', actor: 'Synthetic approver' };
    await db.salesOrder.update({ where: { id: source.id }, data: { updatedAt: approvedAt, timelineJson: [approved] } });
    const proven = await read('/reports/meeting/rows', { ...anchor, section: 'shipments' }).expect(200);
    expect(proven.body.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ number: 'SH-MEETING-LEGACY-SALE', date: '2026-12-03', amount: '3996', ilsAmount: '14385.6' }),
      expect.objectContaining({ number: 'SH-MEETING-LEGACY-SALE', date: '2026-12-02', amount: null }),
    ]));
    for (const data of [
      { timelineJson: [approved, { ...approved, actor: 'Another approver' }] },
      { timelineJson: [approved], status: 'cancelled' },
    ]) {
      await db.salesOrder.update({ where: { id: source.id }, data: { ...data, updatedAt: approvedAt } });
      const unproven = await read('/reports/meeting/rows', { ...anchor, section: 'shipments' }).expect(200);
      expect(unproven.body.rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ number: 'SH-MEETING-LEGACY-SALE', date: '2026-12-03', amount: null, reasons: ['dispatch_price_history_unverified'] }),
      ]));
    }
  });
});

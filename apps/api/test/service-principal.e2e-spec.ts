import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import type { App } from 'supertest/types';
import { EntityResolverService } from '../src/ai/entity-resolver.service';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DEFAULT_ROLE_CATALOG, SERVICE_AGENT_ROLE } from '../src/auth/auth.seed';
import type { AuthUser } from '../src/auth/auth.types';
import { CompaniesService } from '../src/companies/companies.service';
import { LogisticsService } from '../src/logistics/logistics.service';
import { DirectTradeRecordService } from '../src/procurement/direct-trade-record.service';
import type { DirectTradeRecordItem } from '../src/procurement/direct-trade-record.types';
import { ProcurementService } from '../src/procurement/procurement.service';
import { PurchaseOrderCommitmentService } from '../src/procurement/purchase-order-commitment.service';
import { ProductsService } from '../src/products/products.service';
import { ServicePrincipalReadService } from '../src/public-api/service-principal-read.service';
import { QuotationsService } from '../src/quotations/quotations.service';
import { RfqsService } from '../src/rfqs/rfqs.service';
import { TradeAnalyticsService } from '../src/reports/trade-analytics.service';
import { Prisma } from '@prisma/client';
import { SalesOrdersService } from '../src/sales-orders/sales-orders.service';
import { TasksService } from '../src/tasks/tasks.service';

const ID = '00000000-0000-4000-8000-000000000001';
const FORBIDDEN_CODE = 'SERVICE_PRINCIPAL_ROUTE_FORBIDDEN';
const SUPPLIER = 'POISON-SUPPLIER';
const BUYING = '777.77';
const SALE = '12.34';
const AT = '2026-11-01T00:00:00.000Z';
const PDF = Buffer.from('%PDF-1.4\n% Inert customer document transport fixture\n%%EOF\n');
const PDF_NAME = `shipment-${ID}-${ID}.pdf`;

const APPROVED_CUSTOMER_READS = [
  { path: '/api/v1/direct-trade-records', permissions: ['purchase_order.read'] },
  { path: '/api/v1/direct-trade-records/:id', permissions: ['purchase_order.read'] },
  { path: '/api/v1/tasks/assignees', permissions: ['tasks.read'] },
  { path: '/api/v1/companies/:id/customer-balances', permissions: ['companies.read', 'sales_order.read'] },
  { path: '/api/v1/companies/:id/customer-documents', permissions: ['companies.read', 'sales_order.read'] },
  { path: '/api/v1/shipments/:id/documents', permissions: ['shipment.read', 'sales_order.read', 'companies.read'] },
  { path: '/api/v1/shipments/:id/documents/:documentId/pdf', permissions: ['shipment.read', 'sales_order.read', 'companies.read'] },
] satisfies Array<{ path: string; permissions: AuthUser['permissions'] }>;

/** Everything open to a service account. Anything else must answer 403. */
const OPEN_READS = new Set([
  'GET /api/v1/analytics/trade/sales',
  'GET /api/v1/tokens',
  'GET /api/v1/companies',
  'GET /api/v1/companies/:id',
  'GET /api/v1/products',
  'GET /api/v1/products/:id',
  'GET /api/v1/rfqs',
  'GET /api/v1/rfqs/:id',
  'GET /api/v1/quotations',
  'GET /api/v1/quotations/:id',
  'GET /api/v1/sales-orders',
  'GET /api/v1/sales-orders/:id',
  'GET /api/v1/sales-orders/:id/status',
  'GET /api/v1/purchase-orders',
  'GET /api/v1/purchase-orders/:id',
  'GET /api/v1/shipments',
  'GET /api/v1/shipments/:id',
  'GET /api/v1/tasks',
  'GET /api/v1/tasks/:id',
  ...APPROVED_CUSTOMER_READS.map(({ path }) => `GET ${path}`),
]);
const OPEN_WRITES = new Set([
  'POST /api/v1/entities/resolve/company',
  'POST /api/v1/entities/resolve/contact',
  'POST /api/v1/entities/resolve/phone',
  'POST /api/v1/entities/resolve/product',
  'POST /api/v1/tasks',
  'POST /api/v1/quotations',
  'POST /api/v1/rfqs',
]);

function guardedRoutes(): Array<{ method: string; path: string }> {
  const map = readFileSync(
    join(__dirname, '../../../docs/API_RESOURCE_MAP.generated.md'),
    'utf8',
  );
  const routes: Array<{ method: string; path: string }> = [];
  for (const line of map.split(/\r?\n/)) {
    const match = line.match(/^\| (GET|POST|PUT|PATCH|DELETE) \| `([^`]+)` \| ([^|]*)\|/);
    if (match?.[3]?.includes('`AuthGuard`')) {
      routes.push({ method: match[1]!, path: match[2]! });
    }
  }
  return routes;
}

/** Every way buying data has been seen to travel, planted under its real field names. */
function poison(id = ID): Record<string, unknown> {
  return {
    id,
    supplierCompanyId: SUPPLIER,
    supplierCompanyName: SUPPLIER,
    supplierName: SUPPLIER,
    supplierReference: SUPPLIER,
    supplierLinks: [{ supplierName: SUPPLIER, costPrice: BUYING }],
    costPrice: BUYING,
    costCurrencyCode: BUYING,
    unitCost: BUYING,
    freightCost: BUYING,
    landedCost: BUYING,
    landedCostPerUnit: BUYING,
    marginPct: BUYING,
    awards: [{ supplierName: SUPPLIER, nativeUnitCost: BUYING }],
    offers: [{ supplierCompanyName: SUPPLIER, unitCost: BUYING }],
    inquiries: [{ supplierCompanyName: SUPPLIER }],
    communications: [{ counterparty: SUPPLIER }],
    externalSource: { reference: SUPPLIER, snapshot: { input: { supplierName: SUPPLIER, declaredTotal: BUYING } } },
    sourceOffer: { offerNo: SUPPLIER, supplierCompanyName: SUPPLIER },
    timeline: [{ at: '2026-01-01', label: `Bought from ${SUPPLIER} at ${BUYING}`, actor: SUPPLIER }],
    pricingPreview: { cost: BUYING },
    bankAccounts: [{ bankName: SUPPLIER }],
    balances: { payables: BUYING },
    procurementContext: { supplierOffersPending: BUYING },
    waitingPartyType: 'supplier',
    waitingPartyName: SUPPLIER,
    waitingReason: SUPPLIER,
  };
}

const purchaseOrder = {
  ...poison(),
  poNo: 'PO-1',
  status: 'sent',
  linkedOrderNo: 'SO-1',
  etaDate: '2026-12-01',
  expectedShipDate: null,
  supplierConfirmedAt: '2026-11-01T00:00:00.000Z',
  supplierException: { kind: 'changed_terms', recordedAt: '2026-11-02', detail: SUPPLIER, communicationId: SUPPLIER },
  totalAmount: BUYING,
  paymentTerms: SUPPLIER,
  nextAction: SUPPLIER,
  notes: SUPPLIER,
};

const salesOrderWorkspace = {
  order: { ...poison(), orderNo: 'SO-1', status: 'in_progress', companyId: 'c', customerCompanyName: 'Customer', origin: 'direct', totalAmount: SALE, promisedDate: '2026-12-01', nextAction: 'Next' },
  lines: [{ requestedText: 'Item', productName: 'Item', quantity: 1, uom: 'pcs', unitPrice: SALE, lineTotal: SALE, reservedQty: 0, procuredQty: 0, shippedQty: 0, deliveredQty: 0, openQty: 1, backOrderQty: 0, ...poison('l') }],
  linkedShipments: [{ id: 's', shipmentNo: 'SH-1', status: 'in_transit', etaDate: null, trackingRef: 'T' }],
  timeline: [{ at: '2026-01-01', label: `Bought from ${SUPPLIER} at ${BUYING}`, actor: SUPPLIER }],
};

const shipment = { ...poison(), shipmentNo: 'SH-1', status: 'in_transit', direction: 'incoming', routeLabel: SUPPLIER, fromLocation: SUPPLIER, portOfLoading: SUPPLIER, departureAirport: SUPPLIER, portOfDischarge: 'Destination', toLocation: 'Warehouse', etaDate: null, trackingRef: 'T', mode: 'sea', nextAction: '' };

const directTrade: DirectTradeRecordItem = {
  ...poison(), id: ID, recordNo: 'TRD-1', mode: 'direct_active', status: 'recorded',
  supplierCompanyId: ID, supplierCompanyName: SUPPLIER, customerCompanyId: ID, customerCompanyName: 'Customer',
  purchaseReference: SUPPLIER, purchaseDate: '2026-10-01', purchaseCurrencyCode: 'USD',
  purchaseGoodsAmount: BUYING, purchaseAdditionalCost: BUYING, purchaseTotalAmount: BUYING,
  saleReference: 'CUSTOMER-REF', saleDate: '2026-11-01', saleCurrencyCode: 'USD', saleTotalAmount: SALE,
  incoterm: 'EXW', carrierName: 'Customer carrier', trackingRef: 'CUSTOMER-TRACK',
  expectedArrivalDate: '2026-12-01', trackingStage: 'shipped',
  lines: [{ description: 'Customer item', quantity: 1, uom: 'pcs', supplierSku: SUPPLIER, purchaseUnitPrice: 777.77, saleUnitPrice: 12.34 }],
  notes: SUPPLIER, sourceThreadId: SUPPLIER, sourceMessageId: SUPPLIER, sourceActivityId: SUPPLIER,
  createdByUserId: ID, createdByName: 'Synthetic', voidedAt: null, voidedByUserId: null, voidedByName: null, voidReason: null,
  createdAt: AT, updatedAt: AT,
};
const customerTrade = {
  id: ID, recordNo: 'TRD-1', mode: 'direct_active', status: 'recorded',
  customerCompanyId: ID, customerCompanyName: 'Customer', saleReference: 'CUSTOMER-REF', saleDate: '2026-11-01',
  saleCurrencyCode: 'USD', saleTotalAmount: SALE,
  customerPayment: { status: 'unknown', reason: 'direct_trade_payment_not_disclosed' },
  carrierName: 'Customer carrier', trackingRef: 'CUSTOMER-TRACK', expectedArrivalDate: '2026-12-01', trackingStage: 'shipped',
  createdAt: AT, updatedAt: AT,
};

// Declared customer DTOs isolate HTTP admission/transport in this DB-offline suite.
// Durable tenant/role/provenance checks and native PDF contents belong to service-principal-read.pg.spec.ts.
const customerDocuments = {
  items: [{ id: ID, docType: 'invoice', docNo: 'CUSTOMER-INV', status: 'issued', currencyCode: 'USD',
    totalAmount: SALE, vatAmount: null, issuedAt: AT, updatedAt: AT, cancellation: 'active' as const,
    payment: 'partial' as const, remainingAmount: '7.34', paidAmount: '5.00', cancellationDocument: null, cancelledDocument: null }],
  total: 1, limit: 50, offset: 0, hasMore: false,
};
const customerBalances = {
  company: { id: ID, displayName: 'Customer' }, source: 'toplegen_balance_ledger',
  totals: [{ kind: 'receivable', currencyCode: 'USD', originalAmount: '100.00', openAmount: '70.00', settledAmount: '30.00' }],
  items: [{ id: ID, kind: 'receivable', referenceType: 'sales_order', referenceNo: 'SO-1', currencyCode: 'USD', dueDate: null,
    status: 'scheduled', originalAmount: '100.00', openAmount: '70.00', settledAmount: '30.00',
    events: [{ id: ID, eventType: 'settled', signedAmount: '-30.00', currencyCode: 'USD', occurredAt: AT }] }],
  total: 1, limit: 50, offset: 0, hasMore: false, externalStatement: null,
};
const shipmentDocuments = {
  items: [{ id: ID, documentType: 'packing_list', language: 'en', version: 1, createdAt: AT,
    downloadPath: `/api/v1/shipments/${ID}/documents/${ID}/pdf` }],
  relatedOrderDocuments: { scope: 'sales_order', sourceSalesOrderId: ID, shipmentCoverage: 'unknown', items: [] },
};

describe('Service account route boundary (e2e)', () => {
  let app: INestApplication<App>;
  const permissions = DEFAULT_ROLE_CATALOG.find(
    (role) => role.code === SERVICE_AGENT_ROLE,
  )!.permissions;
  const user: AuthUser = {
    id: ID,
    tenantId: 'default',
    login: 'agent',
    displayName: 'Agent',
    roles: [SERVICE_AGENT_ROLE],
    permissions,
    principalType: 'service',
  };
  let authenticatedUser = user;
  let approvedReadHandlers: jest.SpyInstance[];

  beforeAll(async () => {
    process.env.DEPLOYMENT_PROFILE = 'legacy_saas';
    process.env.DATABASE_AUTO_CONNECT = 'false';
    process.env.AUTH_SESSION_SECRET = 'e2e-test-secret-at-least-32-chars!!!';
    process.env.INTERNAL_SESSION_SECRET = 'e2e-test-internal-secret-32chars!!';
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    const auth = app.get(AuthService);
    jest.spyOn(auth, 'authenticateBearerToken').mockImplementation(async () => ({
      user: authenticatedUser,
      auth: { source: 'api_token', tokenId: 'token', tokenName: 'n', tokenPrefix: 'p' },
    }));
    jest.spyOn(auth, 'resolveTenantIdFromBearerToken').mockResolvedValue('default');

    const trades = app.get(DirectTradeRecordService, { strict: false });
    const tasks = app.get(TasksService, { strict: false });
    const reads = app.get(ServicePrincipalReadService, { strict: false });
    const staff = { items: [{ id: ID, displayName: 'Synthetic colleague', roles: ['sales_manager'],
      login: 'PRIVATE-LOGIN', email: 'private@example.invalid', token: 'PRIVATE-STAFF-TOKEN' }] };
    approvedReadHandlers = [
      jest.spyOn(trades, 'listPage').mockResolvedValue({ items: [directTrade], total: 1, limit: 50, offset: 0, hasMore: false, nextOffset: null, voidedTotal: 0 }),
      jest.spyOn(trades, 'get').mockResolvedValue(directTrade),
      jest.spyOn(tasks, 'listAssignees').mockResolvedValue(staff),
      jest.spyOn(reads, 'customerBalances').mockResolvedValue(customerBalances),
      jest.spyOn(reads, 'customerDocuments').mockResolvedValue(customerDocuments),
      jest.spyOn(reads, 'shipmentDocuments').mockResolvedValue(shipmentDocuments),
      jest.spyOn(reads, 'shipmentDocumentPdf').mockResolvedValue({ content: PDF, fileName: PDF_NAME }),
    ];
  });

  beforeEach(() => { authenticatedUser = user; });

  afterAll(async () => {
    jest.restoreAllMocks();
    await app.close();
  });

  const call = (method: string, path: string) => {
    const agent = request(app.getHttpServer());
    const url = path.replace(/:[A-Za-z]+/g, ID);
    const build =
      method === 'POST' ? agent.post(url)
      : method === 'PUT' ? agent.put(url)
      : method === 'PATCH' ? agent.patch(url)
      : method === 'DELETE' ? agent.delete(url)
      : agent.get(url);
    return build.set('Authorization', 'Bearer tpl_pat_synthetic');
  };

  const open = new Set([...OPEN_READS, ...OPEN_WRITES]);

  it('finds the guarded routes it is about to check', () => {
    const routes = guardedRoutes();
    expect(routes.filter(({ method }) => method === 'GET').length).toBeGreaterThan(200);
    expect(routes.filter(({ method }) => method !== 'GET').length).toBeGreaterThan(200);
    const paths = routes.map(({ method, path }) => `${method} ${path}`);
    for (const route of open) expect(paths).toContain(route);
  });

  it('answers 403 on every other route in the product, reads included, whatever the role holds', async () => {
    const leaked: string[] = [];
    for (const { method, path } of guardedRoutes()) {
      if (open.has(`${method} ${path}`)) continue;
      const response = await call(method, path);
      if (response.status !== 403 || response.body?.code !== FORBIDDEN_CODE) {
        leaked.push(`${method} ${path} -> ${response.status} ${String(response.body?.code ?? '')}`);
      }
    }
    expect(leaked).toEqual([]);
  }, 240_000);

  it('names the routes the review caught among the closed ones', async () => {
    for (const path of [
      '/reports/qb-export',
      '/api/v1/analytics/trade/purchases',
      '/api/v1/analytics/trade/sales/excel',
      '/procurement/workspace',
      '/procurement/demand-groups',
      `/procurement/comparison/${ID}`,
      '/direct-trade-records',
    ]) {
      const response = await call('GET', path);
      expect([path, response.status, response.body.code]).toEqual([path, 403, FORBIDDEN_CODE]);
    }
    for (const [method, path] of [
      ['POST', `/api/v1/quotations/from-rfq/${ID}`],
      ['POST', `/quotations/from-rfq/${ID}`],
      ['PATCH', `/quotations/${ID}/rows`],
      ['POST', '/api/v1/direct-trade-records'],
      ['PATCH', `/api/v1/direct-trade-records/${ID}/buyer-name`],
      ['PATCH', `/api/v1/direct-trade-records/${ID}/void`],
      ['PATCH', `/api/v1/direct-trade-records/${ID}/restore`],
      ['PATCH', `/api/v1/tasks/${ID}`],
    ] as const) {
      const response = await call(method, path);
      expect([path, response.status, response.body.code]).toEqual([path, 403, FORBIDDEN_CODE]);
    }
  });

  it('permits only staff writers to correct a buyer and withholds purchase cost in the public response', async () => {
    const path = `/api/v1/direct-trade-records/${ID}/buyer-name`;
    const body = { expectedUpdatedAt: AT, reason: 'Verified source spelling', customerCompanyName: 'Corrected buyer' };
    const trades = app.get(DirectTradeRecordService, { strict: false });
    const update = jest.spyOn(trades, 'updateDetails').mockResolvedValue({ ...directTrade, customerCompanyId: null, customerCompanyName: body.customerCompanyName });
    try {
      authenticatedUser = { ...user, roles: [], principalType: 'human', permissions: ['purchase_order.read'] };
      expect((await call('PATCH', path).set('Idempotency-Key', 'buyer-test').send(body)).status).toBe(403);
      authenticatedUser = { ...authenticatedUser, permissions: ['purchase_order.read', 'purchase_order.write'] };
      expect((await call('PATCH', path).set('Idempotency-Key', 'buyer-test').send({ ...body, saleTotalAmount: 23 })).status).toBe(400);
      expect(update).not.toHaveBeenCalled();
      const result = await call('PATCH', path).set('Idempotency-Key', 'buyer-test').send(body);
      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({ customerCompanyId: null, customerCompanyName: body.customerCompanyName,
        purchaseTotalAmount: null, lines: [{ purchaseUnitPrice: null }], saleTotalAmount: SALE });
      expect(update).toHaveBeenCalledWith(ID, { expectedUpdatedAt: AT, reason: body.reason, details: { customerCompanyName: body.customerCompanyName } },
        expect.objectContaining({ id: authenticatedUser.id, tenantId: authenticatedUser.tenantId }), 'buyer-test');
    } finally { update.mockRestore(); }
  });

  it('reaches the handler on the open routes: the guard does not stop them', async () => {
    for (const route of open) {
      const [method, path] = route.split(' ') as [string, string];
      const response = await call(method, path);
      expect([route, response.body?.code]).not.toEqual([route, FORBIDDEN_CODE]);
    }
  });

  it('requires sales order read permission for service account sales analytics', async () => {
    authenticatedUser = { ...user, permissions: user.permissions.filter((p) => p !== 'sales_order.read') };
    const response = await call('GET', '/api/v1/analytics/trade/sales');
    expect(response.status).toBe(403);
  });

  describe('approved customer reads use real guards and HTTP response composition', () => {
    beforeEach(() => { approvedReadHandlers.forEach((handler) => handler.mockClear()); });

    it.each(APPROVED_CUSTOMER_READS)('GET $path returns 200 with its customer contract', async ({ path }) => {
      const response = await call('GET', path).buffer(true);
      expect(response.status).toBe(200);
      if (path.endsWith('/pdf')) {
        expect(response.headers['content-type']).toMatch(/^application\/pdf/);
        expect(response.headers['content-disposition']).toBe(`attachment; filename="${PDF_NAME}"`);
        expect(response.headers['content-length']).toBe(String(PDF.length));
        expect(response.headers['x-content-type-options']).toBe('nosniff');
        expect(response.body).toEqual(PDF);
      } else if (path === '/api/v1/direct-trade-records') {
        expect(response.body).toEqual({ items: [customerTrade], total: 1, limit: 50, offset: 0, hasMore: false, nextOffset: null, voidedTotal: 0 });
        expect(app.get(DirectTradeRecordService).listPage).toHaveBeenCalledWith(
          undefined, undefined, false, undefined, 50, 0, { customerFacingSearch: true }, user,
        );
      } else if (path === '/api/v1/direct-trade-records/:id') {
        expect(response.body).toEqual(customerTrade);
      } else if (path === '/api/v1/tasks/assignees') {
        expect(response.body).toEqual({ items: [{ id: ID, displayName: 'Synthetic colleague', roles: ['sales_manager'] }] });
        expect(app.get(TasksService).listAssignees).toHaveBeenCalledWith(true);
      } else if (path.endsWith('/customer-balances')) {
        expect(response.body).toEqual(customerBalances);
      } else if (path.endsWith('/customer-documents')) {
        expect(response.body).toEqual(customerDocuments);
      } else {
        expect(response.body).toEqual(shipmentDocuments);
      }
      expect(JSON.stringify(response.body)).not.toMatch(/POISON-SUPPLIER|777\.77|PRIVATE-LOGIN|PRIVATE-STAFF-TOKEN|private@example\.invalid/);
    });

    it.each(APPROVED_CUSTOMER_READS)('GET $path requires authentication before business handlers', async ({ path }) => {
      const response = await call('GET', path).unset('Authorization');
      expect(response.status).toBe(401);
      expect(response.body.message).toBe('Missing bearer token');
      approvedReadHandlers.forEach((handler) => expect(handler).not.toHaveBeenCalled());
    });

    it.each(APPROVED_CUSTOMER_READS)('GET $path requires every effective scoped permission before business handlers', async ({ path, permissions: required }) => {
      for (const permission of required) {
        authenticatedUser = { ...user, permissions: user.permissions.filter((value) => value !== permission) };
        const response = await call('GET', path);
        expect(response.status).toBe(403);
        expect(response.body).toMatchObject({ code: 'MISSING_PERMISSION', missingPermissions: [permission] });
        approvedReadHandlers.forEach((handler) => expect(handler).not.toHaveBeenCalled());
      }
    });
  });

  it('refuses executor fields on task creation, as task updates do', async () => {
    for (const field of ['executorType', 'executorId', 'executorName']) {
      const response = await call('POST', '/api/v1/tasks')
        .set('Idempotency-Key', `service-executor-${field}`)
        .send({ title: 'T', assigneeId: ID, responsibleRoleCode: 'r', nextAction: 'n', [field]: 'ai' });
      expect([field, response.status, response.body.code]).toEqual([field, 400, 'AI_IDENTITY_IMPERSONATION_FORBIDDEN']);
    }
  });

  it('creates a quotation only as a draft, and cannot move it on', async () => {
    const created = await call('POST', '/api/v1/quotations').set('Idempotency-Key', 'service-account-draft').send({
      requesterCompanyName: 'Synthetic customer',
      currencyCode: 'USD',
      lines: [{ requestedText: 'Synthetic insert', quantity: 2, unitPrice: 5 }],
    });
    expect(created.status).toBe(201);
    expect(created.body.quotation.status).toBe('draft');
    const id = created.body.quotation.id as string;
    expect(created.body.currentRevision.lines[0].unitPrice).toBeTruthy();
    expect(created.body.currentRevision.lines[0].costPrice).toBeNull();
    const read = await call('GET', `/api/v1/quotations/${id}`);
    expect(read.body.currentRevision.lines[0].unitPrice).toBeTruthy();
    expect(read.body.quotation.totalAmount).toBeTruthy();
    for (const step of ['request-approval', 'approve', 'reject-approval']) {
      const refused = await call('POST', `/api/v1/quotations/${id}/${step}`);
      expect([step, refused.status, refused.body.code]).toEqual([step, 403, FORBIDDEN_CODE]);
    }
  });

  it('hides amounts of a draft it did not create, on the real response, until the revision is sent', async () => {
    const quotations = app.get(QuotationsService, { strict: false });
    const person: AuthUser = { ...user, id: '00000000-0000-4000-8000-000000000002', login: 'person', displayName: 'Person', principalType: 'human', roles: ['sales_manager'], permissions: ['quotation.manage'] };
    const workspace = await quotations.createQuotation(
      { requesterCompanyName: 'Synthetic customer', currencyCode: 'USD', lines: [{ requestedText: 'Priced from purchase', quantity: 2, unitPrice: 333.33 }] },
      person,
    );
    const id = workspace.quotation.id;

    const read = await call('GET', `/api/v1/quotations/${id}`);
    expect(read.status).toBe(200);
    expect(JSON.stringify(read.body)).not.toContain('333.33');
    expect(JSON.stringify(read.body)).not.toContain('666.66');
    expect(read.body.quotation.totalAmount).toBeNull();
    expect(read.body.currentRevision.lines[0]).toMatchObject({ requestedText: 'Priced from purchase', quantity: 2, unitPrice: null, lineTotal: null });
    const list = await call('GET', '/api/v1/quotations?q=Priced from purchase');
    const row = list.body.items.find((item: { id: string }) => item.id === id);
    expect(row.totalAmount).toBeNull();

    const record = await (quotations as unknown as { getQuotationRecord(id: string): Promise<{ revisions: Array<{ sentAt: string | null }> }> }).getQuotationRecord(id);
    record.revisions[0]!.sentAt = '2026-01-01T00:00:00.000Z';
    const sent = await call('GET', `/api/v1/quotations/${id}`);
    expect(JSON.stringify(sent.body.currentRevision)).toContain('333.33');
    expect(sent.body.quotation.totalAmount).toBeTruthy();
  });

  describe('responses of the open routes carry no buying data', () => {
    const spy = (owner: object, method: string, value: unknown) =>
      jest.spyOn(owner as never, method as never).mockResolvedValue(value as never);

    beforeAll(() => {
      const analytics = app.get(TradeAnalyticsService, { strict: false });
      const empty = { findMany: async () => [] };
      const fixture = new TradeAnalyticsService({
        connectionEnabled: true, integrationConfig: { findFirst: async () => null },
        salesOrder: empty, catalogProduct: empty, crmCompany: empty,
        procDirectTradeRecord: { findMany: async () => [{
          ...directTrade, saleDate: new Date(AT), saleTotalAmount: new Prisma.Decimal(SALE),
          purchaseTotalAmount: new Prisma.Decimal(BUYING), linesJson: [],
        }] },
      } as never, { getTenantId: () => user.tenantId } as never,
      { reportRatesToIls: async () => () => ({ rate: '1', rateDate: AT.slice(0, 10) }) } as never);
      jest.spyOn(analytics, 'facts').mockImplementation(fixture.facts.bind(fixture));
      const companies = app.get(CompaniesService, { strict: false });
      spy(companies, 'listCompanies', [poison()]);
      spy(companies, 'getCompanyWorkspace', { company: poison(), contacts: [], procurementContext: poison(), balances: poison() });
      const products = app.get(ProductsService, { strict: false });
      spy(products, 'listProductPage', { items: [poison()], total: 1, limit: 50, offset: 0 });
      spy(products, 'getProductWorkspace', { product: poison(), supplierLinks: [poison()], pendingSupplierOffers: BUYING, availability: { onHand: BUYING, reserved: BUYING, available: BUYING } });
      const rfqs = app.get(RfqsService, { strict: false });
      spy(rfqs, 'listRfqs', [poison()]);
      spy(rfqs, 'getRfqWorkspace', { rfq: poison(), lines: [poison()] });
      spy(rfqs, 'confirmReviewedIntake', { rfq: poison(), lines: [poison()] });
      const quotations = app.get(QuotationsService, { strict: false });
      spy(quotations, 'listQuotations', [poison()]);
      spy(quotations, 'getQuotationWorkspace', { quotation: poison(), currentRevision: { lines: [poison()] }, pricingPreview: poison() });
      spy(quotations, 'createQuotation', { quotation: poison(), currentRevision: { lines: [poison()] } });
      const orders = app.get(SalesOrdersService, { strict: false });
      spy(orders, 'listSalesOrders', [{ ...poison(), orderNo: 'SO-1', totalAmount: SALE }]);
      spy(orders, 'getSalesOrderWorkspace', salesOrderWorkspace);
      spy(app.get(ProcurementService, { strict: false }), 'listPurchaseOrders', [purchaseOrder]);
      spy(app.get(PurchaseOrderCommitmentService, { strict: false }), 'getWorkspace', {
        purchaseOrder,
        lines: [{ requestedText: 'Item', productName: 'Item', quantity: 1, receivedQty: 0, uom: 'pcs', ...poison('l'), lineTotal: BUYING }],
        linkedSalesOrder: { id: 'o', orderNo: 'SO-1', status: 'in_progress' },
        linkedShipments: [],
        ...poison(),
      });
      const logistics = app.get(LogisticsService, { strict: false });
      spy(logistics, 'listShipments', [shipment]);
      spy(logistics, 'getShipmentWorkspace', {
        shipment,
        linkedPurchaseOrder: { id: 'p', poNo: 'PO-1', status: 'sent', supplierCompanyName: SUPPLIER },
        milestones: [],
        loads: [poison()],
        ...poison(),
      });
      const tasks = app.get(TasksService, { strict: false });
      spy(tasks, 'getMyTasks', [poison()]);
      spy(tasks, 'getTask', poison());
      spy(tasks, 'createTask', poison());
      spy(app.get(AuthService), 'listApiTokens', { items: [{ id: ID, name: 'n', prefix: 'p' }] });
      const resolver = app.get(EntityResolverService, { strict: false });
      for (const method of ['resolveCompany', 'resolveContact', 'resolvePhone', 'resolveProduct']) {
        spy(resolver, method, { status: 'exact', resolved: poison(), candidates: [poison()] });
      }
    });

    const REQUEST_BODIES: Record<string, object> = {
      'POST /api/v1/tasks': { title: 'T', assigneeId: ID, responsibleRoleCode: 'r', nextAction: 'n' },
      'POST /api/v1/quotations': { requesterCompanyName: 'C', currencyCode: 'USD', lines: [{ requestedText: 'x', quantity: 1, unitPrice: 1 }] },
      'POST /api/v1/rfqs': { requesterCompanyId: ID, requesterCompanyName: 'C', lines: [{ requestedText: 'x', quantity: 1 }] },
    };

    it.each([...open])('%s', async (route) => {
      const [method, path] = route.split(' ') as [string, string];
      const base = call(method, path);
      const response = await (method === 'GET'
        ? base
        : base
            .set('Idempotency-Key', `service-response-${route}`)
            .send(REQUEST_BODIES[route] ?? { phone: '+972500000000', name: 'C', companyId: ID, query: 'x' }));
      expect([route, response.status, response.status < 300 ? '' : JSON.stringify(response.body)]).toEqual([route, response.status, '']);
      const text = JSON.stringify(response.body);
      expect(text).not.toContain(SUPPLIER);
      expect(text).not.toContain(BUYING);
    });

    it('keeps what the agent needs: sale prices, order numbers, quantities', async () => {
      const analytics = await call('GET', '/api/v1/analytics/trade/sales?from=2026-11-01&to=2026-11-01&view=facts');
      expect(analytics.status).toBe(200);
      expect(analytics.body.rows).toEqual([expect.objectContaining({ company: 'Customer', number: 'TRD-1', amount: SALE })]);
      expect(JSON.stringify(analytics.body)).not.toContain(SUPPLIER);
      expect(JSON.stringify(analytics.body)).not.toContain(BUYING);
      const order = await call('GET', `/api/v1/sales-orders/${ID}`);
      expect(order.body.lines[0].unitPrice).toBe(SALE);
      const purchase = await call('GET', `/api/v1/purchase-orders/${ID}`);
      expect(purchase.body.purchaseOrder).toMatchObject({
        poNo: 'PO-1', linkedOrderNo: 'SO-1', etaDate: '2026-12-01',
        supplierConfirmedAt: '2026-11-01T00:00:00.000Z',
        supplierException: { kind: 'changed_terms', recordedAt: '2026-11-02' },
      });
      const status = await call('GET', `/api/v1/sales-orders/${ID}/status`);
      expect(status.body.waitingFor.items[0]).toMatchObject({
        kind: 'purchase_order', poNo: 'PO-1', supplierConfirmedAt: '2026-11-01T00:00:00.000Z', supplierException: 'changed_terms',
      });
      const inbound = await call('GET', `/api/v1/shipments/${ID}`);
      expect(inbound.body.shipment).toMatchObject({ portOfLoading: null, departureAirport: null, portOfDischarge: 'Destination' });
      expect(Object.keys(purchase.body.purchaseOrder)).not.toContain('supplierCompanyName');
      expect(purchase.body.lines[0]).toEqual({ id: 'l', productId: null, requestedText: 'Item', productName: 'Item', quantity: 1, confirmedQty: null, receivedQty: 0, uom: 'pcs' });
    });

    it('does not let a shipment search or company filter reveal the supplier', async () => {
      const logistics = app.get(LogisticsService, { strict: false });
      const orders = app.get(SalesOrdersService, { strict: false });
      spy(logistics, 'listShipments', [
        { ...shipment, shipmentNo: 'SH-1', linkedSalesOrderNo: 'SO-1', linkedPurchaseOrderNo: 'PO-1' },
        { ...shipment, shipmentNo: 'SH-2', linkedSalesOrderNo: null, linkedPurchaseOrderNo: 'PO-2' },
      ]);
      spy(orders, 'listSalesOrders', [{ orderNo: 'SO-1' }]);
      const bySupplier = await call('GET', `/api/v1/shipments?q=${SUPPLIER}`);
      expect(bySupplier.body.items).toEqual([]);
      const byNumber = await call('GET', '/api/v1/shipments?q=sh-2');
      expect(byNumber.body.items.map((item: { shipmentNo: string }) => item.shipmentNo)).toEqual(['SH-2']);
      const byCompany = await call('GET', `/api/v1/shipments?companyId=${ID}`);
      expect(byCompany.body.items.map((item: { shipmentNo: string }) => item.shipmentNo)).toEqual(['SH-1']);
    });

    it('hides the terms and notes of a pure supplier, not of a customer', async () => {
      const companies = app.get(CompaniesService, { strict: false });
      const company = (roles: string[]) => ({ company: { id: ID, displayName: 'C', roles, defaultPaymentTerms: 'TERMS', defaultIncoterm: 'EXW', notes: 'NOTE' }, contacts: [] });
      spy(companies, 'getCompanyWorkspace', company(['supplier']));
      const supplier = await call('GET', `/api/v1/companies/${ID}`);
      expect(supplier.body.company).toMatchObject({ displayName: 'C', defaultPaymentTerms: null, defaultIncoterm: null, notes: null });
      spy(companies, 'getCompanyWorkspace', company(['customer']));
      const customer = await call('GET', `/api/v1/companies/${ID}`);
      expect(customer.body.company).toMatchObject({ defaultPaymentTerms: 'TERMS', notes: 'NOTE' });
    });

    it('does not let a search reveal who supplies what', async () => {
      const bySupplier = await call('GET', `/api/v1/purchase-orders?q=${SUPPLIER}`);
      expect(bySupplier.body.items).toEqual([]);
      const byOrder = await call('GET', '/api/v1/purchase-orders?q=SO-1');
      expect(byOrder.body.items).toHaveLength(1);
    });
  });
});

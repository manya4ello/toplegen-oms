import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { spawnSync } from 'node:child_process';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuthService } from '../auth/auth.service';
import { signToken } from '../auth/auth.token';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import type { AuthUser } from '../auth/auth.types';
import { ServiceAccountsService } from '../auth/service-accounts.service';
import { ServicePrincipalResponseInterceptor } from '../auth/service-principal-response';
import { DocumentGenerationService } from '../document-generation/document-generation.service';
import { DocumentPdfRenderer } from '../document-generation/document-pdf.renderer';
import { ServicePrincipalReadController } from './service-principal-read.controller';
import { ServicePrincipalReadService } from './service-principal-read.service';
import { ServiceAccountExpiryService } from '../auth/service-account-expiry.service';
import { AlertsService } from '../alerts/alerts.service';
import { NotificationsService } from '../notifications/notifications.service';
import { TasksService } from '../tasks/tasks.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import { newClientLedgerReport, sealLedgerSummary, validateClientLedger } from '../integrations/icount/icount-client-ledger';
import { PARTICIPANT_ROLES, resolveParticipants } from '../common/transaction-participants';
import { SettingsService } from '../settings/settings.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { LanguagePolicyService } from '../document-generation/language-policy.service';

// pg-contract-database: toplegen_service_principal_read
if (process.env.SERVICE_PRINCIPAL_READ_PG_TESTS === 'true' && (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || !['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL).hostname))) throw new Error('Explicit isolated PostgreSQL URLs required');
const pg = process.env.SERVICE_PRINCIPAL_READ_PG_TESTS === 'true' && process.env.DATABASE_URL ? describe : describe.skip;
jest.setTimeout(30_000);

pg('customer service-account reads over real PostgreSQL and HTTP', () => {
  const tenantId = randomUUID(), foreignTenant = randomUUID(), companyId = randomUUID(), foreignCompany = randomUUID();
  const orderId = randomUUID(), shipmentId = randomUUID(), orderLineId = randomUUID();
  const admin = { id: randomUUID(), tenantId, login: 'synthetic-admin', displayName: 'Admin', roles: ['system_admin'], permissions: ['users.manage'], principalType: 'human' } as AuthUser;
  const context = new TenantContextService({ selectedTenantId: tenantId } as never);
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  let db: PrismaService, app: INestApplication, token: string, humanToken: string, pdfDocumentId: string;
  let generator: DocumentGenerationService;
  let settings: SettingsService;
  let nativeSalesOrders: SalesOrdersService;
  let invoiceDocumentId: string;
  const oldAuto = process.env.DATABASE_AUTO_CONNECT, oldSecret = process.env.AUTH_SESSION_SECRET;

  const get = (path: string) => request(app.getHttpServer()).get(`/api/v1${path}`).set('Authorization', `Bearer ${token}`);
  const pdf = () => get(`/shipments/${shipmentId}/documents/${pdfDocumentId}/pdf`);

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    const sessionSecret = 'synthetic-customer-read-test-secret-12345';
    process.env.AUTH_SESSION_SECRET = sessionSecret;
    db = new PrismaService(context);
    await db.connectIfConfigured();
    for (const id of [tenantId, foreignTenant]) await db.tenant.create({ data: { id, name: 'Disposable customer read', slug: id, country: 'IL', trialEndsAt: new Date('2099-01-01') } });
    for (const [id, tenant] of [[companyId, tenantId], [foreignCompany, foreignTenant]]) {
      await db.crmCompany.create({ data: { id, tenantId: tenant, legalName: 'Synthetic customer', displayName: 'Synthetic customer', roles: { create: { roleType: 'customer' } } } });
    }
    await db.authUser.create({ data: { id: admin.id, tenantId, login: admin.login, displayName: admin.displayName, rolesJson: admin.roles, isActive: true } });
    const auth = new AuthService(db, audit as never, {} as never, context, {} as never, {} as never, undefined,
      { isSingleCompany: false, assertTenantAllowed: () => undefined } as never);
    async function admitSession(id: string) {
      const current = await db.authUser.findUniqueOrThrow({ where: { id } });
      const actor = auth.identityActorFromRecord(current);
      const admitted = await auth.authenticateBearerToken(signToken(actor, sessionSecret, current.authorizationEpoch));
      if (admitted.auth.source !== 'session') throw new Error('Browser session required');
      return { user: admitted.user, proof: { ...admitted.auth, actorUserId: admitted.user.id } };
    }
    const admittedAdmin = await admitSession(admin.id);
    expect(admittedAdmin.user).toMatchObject({ id: admin.id, tenantId, roles: admin.roles, principalType: 'human' });
    expect(admittedAdmin.user.permissions).toEqual(expect.arrayContaining(admin.permissions));
    const accounts = new ServiceAccountsService(db, auth, audit as never);
    const account = await accounts.create(admin, { login: `reader-${randomUUID().slice(0, 8)}`, displayName: 'Synthetic reader' });
    token = (await accounts.issueToken(admittedAdmin.user, account.id, { name: 'Synthetic test' }, admittedAdmin.proof)).token;
    const humanId = randomUUID(), roleCode = `custom_reader_${randomUUID().slice(0, 8)}`;
    const humanPermissions = ['companies.read', 'sales_order.read', 'shipment.read'] as AuthUser['permissions'];
    await db.authRole.create({ data: { code: roleCode, tenantId, displayName: 'Custom narrow reader', description: 'Synthetic', permissionsJson: humanPermissions, isSystem: false } });
    await db.authUser.create({ data: { id: humanId, tenantId, login: `human-${humanId}`, displayName: 'Custom reader', rolesJson: [roleCode], permissionsJson: humanPermissions } });
    await auth.reloadFromDb();
    const admittedHuman = await admitSession(humanId);
    expect(admittedHuman.user).toMatchObject({ id: humanId, tenantId, roles: [roleCode], principalType: 'human' });
    expect(admittedHuman.user.permissions).toEqual(humanPermissions);
    humanToken = (await auth.createApiToken(admittedHuman.user, { name: 'Synthetic human' }, undefined, admittedHuman.proof)).token;
    settings = new SettingsService(db, context);
    for (const [key, value] of Object.entries({ name: 'Synthetic company', address: 'Haifa', phone: '', email: '', taxId: 'SYNTH' })) {
      await db.systemSettings.create({ data: { tenantId, key: `company.${key}`, value } });
    }
    const module = await Test.createTestingModule({ controllers: [ServicePrincipalReadController], providers: [
      AuthGuard, PermissionsGuard, { provide: AuthService, useValue: auth },
      { provide: RequestContextService, useValue: new RequestContextService() },
      { provide: ServicePrincipalReadService, useValue: new ServicePrincipalReadService(db, context, settings) },
    ] }).compile();
    app = module.createNestApplication();
    app.useGlobalInterceptors(new ServicePrincipalResponseInterceptor());
    await app.init();
    const parties = await db.$transaction((tx) => resolveParticipants(tx, tenantId, {
      scheme: 'direct_customer', ...Object.fromEntries(PARTICIPANT_ROLES.map((role) => [role, companyId])),
    }));
    await db.salesOrder.create({ data: { id: orderId, tenantId, orderNo: 'SYNTH-SO', status: 'confirmed', origin: 'direct', companyId,
      customerCompanyName: 'Synthetic customer', responsibleUserName: 'Admin', currencyCode: 'USD', totalAmount: '100.00', promisedDate: '2026-12-01',
      linkedQuotationNo: '', linkedRfqNo: '', paymentTerms: '', incoterm: '', balanceSummary: '', nextAction: '',
      participantsJson: parties, linesJson: [{ id: orderLineId, productName: 'Synthetic customer selling item', requestedText: 'Customer item',
        quantity: 2, uom: 'pcs', unitPrice: 'USD 50.00', lineTotal: 'USD 100.00', reservedQty: 0, procuredQty: 0,
        shippedQty: 0, deliveredQty: 0, openQty: 2, backOrderQty: 0, unitCost: '987654.32', supplierName: 'HIDDEN-SUPPLIER' }],
      fulfillmentJson: {}, linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [] } });
    await db.logShipment.create({ data: { id: shipmentId, tenantId, shipmentNo: 'SYNTH-SHIP', status: 'ready', direction: 'outgoing', sourceSalesOrderId: orderId,
      routeLabel: 'Outbound', logisticsOwner: 'Admin', trackingRef: 'SYNTH-TRACK', mode: 'road', carrierName: 'Synthetic carrier', fromLocation: 'Own warehouse',
      toLocation: 'Customer', customsState: 'pending', completionSummary: '', nextAction: '', milestonesJson: [],
      loadsJson: [{ id: randomUUID(), sourceSalesOrderLineId: orderLineId, productName: 'Synthetic customer selling item', quantity: 1, uom: 'pcs' }],
      receiptsJson: [], summaryJson: {}, timelineJson: [] } });
    nativeSalesOrders = new SalesOrdersService(db, {} as never, audit as never, {} as never, {} as never, context,
      {} as never, new HandoffsService(db, context, audit as never));
    generator = new DocumentGenerationService(db, {} as never, nativeSalesOrders,
      { getShipmentWorkspace: async () => ({ shipment: { shipmentNo: 'SYNTH-SHIP', mode: 'road', carrierName: 'Synthetic carrier', fromLocation: 'Own warehouse', toLocation: 'Customer', trackingRef: 'SYNTH-TRACK' },
        linkedSalesOrder: { customerCompanyName: 'Synthetic customer' }, packaging: [], loads: [{ productName: 'Synthetic customer item', quantity: 2, uom: 'pcs', unitCost: '987654.32', supplierName: 'HIDDEN-SUPPLIER' }] }) } as never,
      audit as never, settings,
      context, new LanguagePolicyService(db, context), {} as never, new DocumentPdfRenderer());
    pdfDocumentId = (await generator.generateDocument('shipment', shipmentId, { documentType: 'packing_list', language: 'en' }, admin)).id;
  });

  afterAll(async () => {
    if (app) await app.close();
    if (db) {
      const tenants = [tenantId, foreignTenant];
      await db.docGeneratedDocument.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.finBalanceEvent.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.finBalanceEntry.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.notificationLog.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.notificationRule.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.sysAlert.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.handoff.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.taskEvent.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.task.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.fiscalDocument.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.externalSyncLog.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.logShipment.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.salesOrder.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.apiToken.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.systemSettings.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.crmCompany.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.authUser.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.authRole.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.tenant.deleteMany({ where: { id: { in: tenants } } });
      await db.$disconnect();
    }
    if (oldAuto === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = oldAuto;
    if (oldSecret === undefined) delete process.env.AUTH_SESSION_SECRET; else process.env.AUTH_SESSION_SECRET = oldSecret;
  });

  it('does not use the delegated service grant to widen a custom human role', async () => {
    await get(`/companies/${companyId}/customer-balances`).set('Authorization', `Bearer ${humanToken}`).expect(403);
    await get(`/shipments/${shipmentId}/documents/${pdfDocumentId}/pdf`).set('Authorization', `Bearer ${humanToken}`).expect(403);
  });

  it('returns customer provider states without raw JSON, supplier documents or foreign tenant facts', async () => {
    const base = { provider: 'icount', docType: 'tax_invoice', docNo: 'SYNTH-INV', currencyCode: 'USD', totalAmount: '100.00', issuedAt: new Date(),
      rawJson: { sourceData: { is_cancelled: true, currency_code: 'USD', remainingsum_currency: '0.00', totalpaid_currency: '100.00',
        cancellation_doctype: 'refund', cancellation_docnum: 42, HIDDEN: 'HIDDEN-RAW' } } };
    const visible = await db.fiscalDocument.create({ data: { ...base, tenantId, companyId, externalId: randomUUID(), status: 'cancelled' } });
    await db.fiscalDocument.create({ data: { ...base, tenantId, companyId, externalId: randomUUID(), entityType: 'purchase_order', entityId: randomUUID(), docNo: 'HIDDEN-AP' } });
    await db.fiscalDocument.create({ data: { ...base, tenantId: foreignTenant, companyId: foreignCompany, externalId: randomUUID(), docNo: 'HIDDEN-FOREIGN' } });
    const response = await get(`/companies/${companyId}/customer-documents`).expect(200);
    expect(response.body.items.map((item: { id: string }) => item.id)).toEqual([visible.id]);
    expect(response.body.items[0]).toMatchObject({ status: 'cancelled', cancellation: 'cancelled', payment: 'paid',
      remainingAmount: '0.00', paidAmount: '100.00', cancellationDocument: { docType: 'refund', docNo: '42' } });
    expect(JSON.stringify(response.body)).not.toMatch(/HIDDEN|rawJson|pdfUrl/);
    await get(`/companies/${foreignCompany}/customer-documents`).expect(404);
  });

  it('reads native receivables and settlements while supplier payables remain inaccessible', async () => {
    const base = { tenantId, companyId, companyName: 'Synthetic customer', referenceType: 'invoice', referenceNo: 'SYNTH-INV', currencyCode: 'USD',
      amount: 'USD 100.00', dueDate: '2026-12-01', status: 'partially_paid', note: 'HIDDEN supplier/private note', originalAmount: '100', openAmount: '60', settledAmount: '40' };
    const receivable = await db.finBalanceEntry.create({ data: { ...base, kind: 'receivable' } });
    await db.finBalanceEvent.create({ data: { tenantId, balanceEntryId: receivable.id, eventType: 'settlement', signedAmount: '-40', currencyCode: 'USD',
      openAmountAfter: '60', sourceType: 'payment', sourceId: randomUUID(), actorName: 'Synthetic admin', occurredAt: new Date(), detailJson: { private: 'HIDDEN-SUPPLIER' } } });
    await db.finBalanceEntry.create({ data: { ...base, kind: 'payable', referenceNo: 'HIDDEN-AP' } });
    const response = await get(`/companies/${companyId}/customer-balances`).expect(200);
    expect(response.body.source).toBe('toplegen_balance_ledger');
    expect(response.body.items).toHaveLength(1);
    expect(response.body.items[0]).toMatchObject({ kind: 'receivable', openAmount: '60', settledAmount: '40' });
    expect(response.body.items[0].events[0]).toMatchObject({ eventType: 'settlement', signedAmount: '-40' });
    expect(JSON.stringify(response.body)).not.toMatch(/HIDDEN|payable|note/);
    await get(`/companies/${foreignCompany}/customer-balances`).expect(404);
  });

  const statementReport = (targetCompanyId = companyId, clientId = '77', amount = '100') => {
    const report = newClientLedgerReport('2026-10-01', '2026-10-31');
    const summary = validateClientLedger({ opening_balance: '0', opening_balance_date: '2026-10-01',
      total_debit: amount, total_credit: '0', closing_balance: `-${amount}`, closing_balance_date: '2026-10-02',
      ledger_entries: [{ entry_type: 'movement', entry_date: '2026-10-02', debit_sum: amount, credit_sum: '0', balance: `-${amount}`,
        details: 'HIDDEN raw entry text', currency_code: 'HIDDEN' }] }, clientId,
    '2026-10-01', '2026-10-31', '2026-11-04T00:00:00.000Z').summary;
    summary.mapping = 'mapped'; summary.companyId = targetCompanyId;
    Object.assign(report, { phase: 'verified', outcome: 'matched', sourceClientCount: 1, attemptedCount: 1,
      notAttemptedCount: 0, clientSetStable: true, entriesValidated: 1, clients: [sealLedgerSummary(summary)] });
    return report;
  };

  const bindCustomer = () => db.crmCompany.update({ where: { id: companyId }, data: { externalSource: 'icount', externalId: '77' } });
  const saveStatement = (reportJson: Prisma.InputJsonValue, status = 'done', startedAt = '2026-11-04T01:00:00Z', tenant = tenantId) =>
    db.externalSyncLog.create({ data: { tenantId: tenant, provider: 'icount', entityType: 'documents', status, reportJson,
      startedAt: new Date(startedAt), finishedAt: status === 'running' ? null : new Date(startedAt), errorNote: 'HIDDEN private provider error' } });

  it('adds only the exact mixed-role customer statement while preserving every native AR field', async () => {
    await db.externalSyncLog.deleteMany({ where: { tenantId: { in: [tenantId, foreignTenant] } } });
    const before = (await get(`/companies/${companyId}/customer-balances`).expect(200)).body;
    expect(before.externalStatement).toBeNull();
    await bindCustomer();
    await db.crmCompanyRole.create({ data: { companyId, roleType: 'supplier' } });
    const pureSupplier = await db.crmCompany.create({ data: { tenantId, legalName: 'HIDDEN supplier', displayName: 'HIDDEN supplier',
      externalSource: 'icount', externalId: 'sup_77', roles: { create: { roleType: 'supplier' } } } });
    await db.crmCompany.update({ where: { id: foreignCompany }, data: { externalSource: 'icount', externalId: '77' } });
    const report = statementReport();
    report.clients.push(statementReport(foreignCompany, '88', '987654').clients[0]);
    Object.assign(report, { sourceClientCount: 2, attemptedCount: 2, entriesValidated: 2 });
    const raw = JSON.parse(JSON.stringify({ clientLedger: report, rawJson: 'HIDDEN root payload' }));
    raw.clientLedger.clients[0].entries = [{ text: 'HIDDEN ledger entry' }];
    raw.clientLedger.clients[0].note = 'HIDDEN supplier note';
    await saveStatement(raw);
    await saveStatement({ clientLedger: statementReport(foreignCompany, '77', '999999') } as unknown as Prisma.InputJsonValue,
      'done', '2026-11-04T03:00:00Z', foreignTenant);
    await db.externalSyncLog.create({ data: { tenantId, provider: 'other', entityType: 'documents', status: 'done',
      startedAt: new Date('2026-11-04T04:00:00Z'), reportJson: { HIDDEN: 'wrong provider' } } });
    const response = (await get(`/companies/${companyId}/customer-balances`).expect(200)).body;
    expect(response.externalStatement).toMatchObject({ available: true, outcome: 'matched', scope: 'icount_client_ledger_mirror',
      nativeLedgerCompared: false, sourceClientId: '77', currencyBasis: 'provider_base', currencyCode: null,
      source: { closing: '-100' }, computed: { closing: '-100' }, receiptConfirmed: true, entryCount: 1 });
    const { externalStatement: _beforeStatement, ...beforeNative } = before;
    const { externalStatement: _afterStatement, ...afterNative } = response;
    expect(afterNative).toEqual(beforeNative);
    expect(JSON.stringify(response.externalStatement)).not.toMatch(/HIDDEN|987654|999999|ledger_entries|rawJson|reportJson|sourceClientCount|attemptedCount|errorNote|clients/);
    await get(`/companies/${pureSupplier.id}/customer-balances`).expect(404);
    await get(`/companies/${foreignCompany}/customer-balances`).expect(404);
    await db.crmCompany.delete({ where: { id: pureSupplier.id } });
    await db.crmCompanyRole.deleteMany({ where: { companyId, roleType: 'supplier' } });
  });

  it('uses the newest failed/running attempt and never presents an older success as current', async () => {
    await db.externalSyncLog.deleteMany({ where: { tenantId } });
    await bindCustomer();
    await saveStatement({ clientLedger: statementReport() } as unknown as Prisma.InputJsonValue);
    await saveStatement({ legacy: 'HIDDEN failed payload' }, 'failed', '2026-11-04T02:00:00Z');
    const failed = (await get(`/companies/${companyId}/customer-balances`).expect(200)).body.externalStatement;
    expect(failed).toMatchObject({ available: false, outcome: 'incomplete', opening: null, source: null, computed: null,
      entryCount: null, receiptConfirmed: false, lastAttempt: { status: 'failed', startedAt: '2026-11-04T02:00:00.000Z' } });
    const retained = statementReport(); retained.phase = 'interrupted'; retained.outcome = 'incomplete';
    await saveStatement({ clientLedger: retained } as unknown as Prisma.InputJsonValue, 'failed', '2026-11-04T03:00:00Z');
    expect((await get(`/companies/${companyId}/customer-balances`).expect(200)).body.externalStatement)
      .toMatchObject({ available: true, outcome: 'incomplete', receiptConfirmed: false, source: { closing: '-100' }, lastAttempt: { status: 'failed' } });
    await saveStatement({ clientLedger: statementReport() } as unknown as Prisma.InputJsonValue, 'running', '2026-11-04T04:00:00Z');
    expect((await get(`/companies/${companyId}/customer-balances`).expect(200)).body.externalStatement)
      .toMatchObject({ available: true, outcome: 'incomplete', receiptConfirmed: false, lastAttempt: { status: 'running', finishedAt: null } });
  });

  it('revalidates current source identities and keeps a valid statement after rejecting a duplicate binding', async () => {
    await db.externalSyncLog.deleteMany({ where: { tenantId } });
    await bindCustomer();
    await saveStatement({ clientLedger: statementReport() } as unknown as Prisma.InputJsonValue);
    await db.crmCompany.update({ where: { id: companyId }, data: { externalId: '78' } });
    expect((await get(`/companies/${companyId}/customer-balances`).expect(200)).body.externalStatement)
      .toMatchObject({ available: false, sourceClientId: '78', source: null, entryCount: null });
    for (const binding of [{ externalSource: 'other', externalId: '77' }, { externalSource: 'icount', externalId: 'sup_77' },
      { externalSource: 'icount', externalId: '077' }]) {
      await db.crmCompany.update({ where: { id: companyId }, data: binding });
      expect((await get(`/companies/${companyId}/customer-balances`).expect(200)).body.externalStatement).toBeNull();
    }
    await bindCustomer();
    await expect(db.crmCompany.create({ data: { tenantId, legalName: 'Another customer', displayName: 'Another customer',
      externalSource: 'icount', externalId: '77', roles: { create: { roleType: 'customer' } } } }))
      .rejects.toMatchObject({ code: 'P2002', meta: { target: ['tenantId', 'externalId'] } });
    expect((await get(`/companies/${companyId}/customer-balances`).expect(200)).body.externalStatement)
      .toMatchObject({ available: true, outcome: 'matched', sourceClientId: '77', source: { closing: '-100' }, receiptConfirmed: true });
    await saveStatement({ clientLedger: statementReport(foreignCompany, '77', '654321') } as unknown as Prisma.InputJsonValue,
      'done', '2026-11-04T05:00:00Z');
    const foreign = (await get(`/companies/${companyId}/customer-balances`).expect(200)).body.externalStatement;
    expect(foreign).toMatchObject({ available: false, outcome: 'incomplete', source: null, entryCount: null });
    expect(JSON.stringify(foreign)).not.toContain('654321');
    await db.crmCompanyRole.deleteMany({ where: { companyId, roleType: 'customer' } });
    await get(`/companies/${companyId}/customer-balances`).expect(404);
    await db.crmCompanyRole.create({ data: { companyId, roleType: 'customer' } });
    await get(`/companies/${companyId}/customer-balances`).set('Authorization', `Bearer ${humanToken}`).expect(403);
  });

  it('counts only customer bindings on a populated predecessor and withholds an ambiguous statement', async () => {
    const [database] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
    const ownedClone = new RegExp(`^toplegen_service_principal_read_${process.ppid}_[a-z0-9]+$`);
    const dedicatedUrl = /\/toplegen_service_principal_read(?:_[a-z0-9_]+)?$/.test(new URL(process.env.TEST_POSTGRES_URL!).pathname);
    if (!dedicatedUrl || !database || !ownedClone.test(database.name)) {
      throw new Error('Predecessor checks require the disposable database created by node scripts/deployment/run-postgres-contracts.mjs --only=service-principal-read.pg');
    }
    const supplierId = randomUUID(), duplicateId = randomUUID();
    await db.externalSyncLog.deleteMany({ where: { tenantId } });
    await bindCustomer();
    await saveStatement({ clientLedger: statementReport() } as unknown as Prisma.InputJsonValue);
    const [index] = await db.$queryRaw<{ indexdef: string }[]>`SELECT indexdef FROM pg_indexes
      WHERE schemaname = current_schema() AND tablename = 'crm_companies' AND indexname = 'crm_companies_icount_identity_key'`;
    if (!index) throw new Error('The migrated fixture must enforce iCount company uniqueness');

    // The suite owns this disposable database. Reproduce the previous CRM
    // index state without changing the schema seen by another suite.
    await db.$executeRaw`DROP INDEX "crm_companies_icount_identity_key"`;
    try {
      const createBinding = (id: string, roleType: 'supplier' | 'customer') => db.crmCompany.create({ data: {
        id, tenantId, legalName: 'Synthetic retained binding', displayName: 'Synthetic retained binding',
        externalSource: 'icount', externalId: '77', roles: { create: { roleType } },
      } });
      await createBinding(supplierId, 'supplier');
      await get(`/companies/${supplierId}/customer-balances`).expect(404);
      const known = (await get(`/companies/${companyId}/customer-balances`).expect(200)).body;
      expect(known.externalStatement).toMatchObject({ available: true, sourceClientId: '77', source: { closing: '-100' } });

      await createBinding(duplicateId, 'customer');
      expect((await get(`/companies/${companyId}/customer-balances`).expect(200)).body)
        .toEqual({ ...known, externalStatement: null });
      expect((await get(`/companies/${duplicateId}/customer-balances`).expect(200)).body.externalStatement).toBeNull();
    } finally {
      await db.crmCompany.deleteMany({ where: { tenantId, id: { in: [supplierId, duplicateId] } } });
      await db.$executeRawUnsafe(index.indexdef);
    }
  });

  const downloadPdf = (documentId: string, parentId = shipmentId) => get(`/shipments/${parentId}/documents/${documentId}/pdf`)
    .buffer(true).parse((res, callback) => {
      const chunks: Buffer[] = []; res.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk))); res.on('end', () => callback(null, Buffer.concat(chunks)));
    });
  const extractPdfText = (content: Buffer) => {
    const script = "const {PDFParse}=require('pdf-parse');let s='';process.stdin.on('data',x=>s+=x);process.stdin.on('end',async()=>{const p=new PDFParse({data:Buffer.from(s,'base64')});try{process.stdout.write((await p.getText()).text)}finally{await p.destroy()}})";
    const extracted = spawnSync(process.execPath, ['--experimental-vm-modules', '-e', script], { cwd: process.cwd(), input: content.toString('base64'), encoding: 'utf8' });
    expect(extracted.status).toBe(0);
    return extracted.stdout;
  };

  it('serves a normally generated priced SO invoice with six customer parties as related order scope for partial shipments', async () => {
    const document = await generator.generateDocument('sales_order', orderId, { documentType: 'invoice', language: 'ru' }, admin);
    invoiceDocumentId = document.id;
    const stored = await db.docGeneratedDocument.findUniqueOrThrow({ where: { id: invoiceDocumentId } });
    expect((stored.renderSnapshotJson as { details: unknown[] }).details).toHaveLength(6);
    const response = await downloadPdf(invoiceDocumentId).expect(200).expect('Content-Type', /application\/pdf/);
    const native = await generator.getGeneratedPdf(invoiceDocumentId);
    expect(response.body).toEqual(native.content);
    const text = extractPdfText(native.content);
    expect(text).toContain('Synthetic customer selling item');
    expect(text).toContain('Synthetic customer');
    expect(text).toContain('50.00'); expect(text).toContain('100.00');
    expect(text).not.toMatch(/HIDDEN|987654/);
    const partial = await db.logShipment.create({ data: { tenantId, shipmentNo: 'SYNTH-PARTIAL', status: 'ready', direction: 'outgoing',
      sourceSalesOrderId: orderId, routeLabel: 'Second partial shipment', logisticsOwner: 'Admin', mode: 'road', carrierName: 'Carrier', trackingRef: 'SYNTH-PARTIAL-TRACK',
      fromLocation: 'Own warehouse', toLocation: 'Customer', customsState: 'pending', completionSummary: '', nextAction: '',
      milestonesJson: [], loadsJson: [{ id: randomUUID(), sourceSalesOrderLineId: orderLineId, productName: 'Synthetic customer selling item', quantity: 1, uom: 'pcs' }],
      receiptsJson: [], summaryJson: {}, timelineJson: [] } });
    for (const parentId of [shipmentId, partial.id]) {
      const listing = (await get(`/shipments/${parentId}/documents`).expect(200)).body;
      expect(listing.relatedOrderDocuments).toMatchObject({ scope: 'sales_order', sourceSalesOrderId: orderId, shipmentCoverage: 'unknown' });
      expect(listing.relatedOrderDocuments.items.map((item: { id: string }) => item.id)).toContain(invoiceDocumentId);
      expect(listing.items.map((item: { id: string }) => item.id)).not.toContain(invoiceDocumentId);
      expect((await downloadPdf(invoiceDocumentId, parentId).expect(200)).body).toEqual(native.content);
    }
    await get(`/shipments/${shipmentId}/documents/${invoiceDocumentId}/pdf`).set('Authorization', `Bearer ${humanToken}`).expect(403);
  });

  it('rejects native PDFs containing notes or a separate buying party, and rechecks relinked/current customer and seller identities', async () => {
    const workspace = await nativeSalesOrders.getSalesOrderWorkspace(orderId);
    jest.spyOn(nativeSalesOrders, 'getSalesOrderWorkspace').mockResolvedValueOnce({ ...workspace,
      order: { ...workspace.order, notes: 'HIDDEN buying note' } } as typeof workspace);
    const noteDocument = await generator.generateDocument('sales_order', orderId, { documentType: 'invoice', language: 'ru' }, admin);
    expect(extractPdfText((await generator.getGeneratedPdf(noteDocument.id)).content)).toContain('HIDDEN buying note');
    await downloadPdf(noteDocument.id).expect(404);
    expect((await get(`/shipments/${shipmentId}/documents`).expect(200)).body.relatedOrderDocuments.items
      .map((item: { id: string }) => item.id)).not.toContain(noteDocument.id);
    const buyingParty = await db.crmCompany.create({ data: { tenantId, legalName: 'HIDDEN buying party', displayName: 'HIDDEN buying party',
      roles: { create: { roleType: 'supplier' } } } });
    const parties = await db.$transaction((tx) => resolveParticipants(tx, tenantId, { scheme: 'direct_customer',
      ...Object.fromEntries(PARTICIPANT_ROLES.map((role) => [role, ['dealer', 'pricingParty'].includes(role) ? buyingParty.id : companyId])),
    }));
    const buyingOrder = await db.salesOrder.create({ data: { tenantId, orderNo: 'SYNTH-BUYING-SO', status: 'confirmed', origin: 'direct', companyId,
      customerCompanyName: 'Synthetic customer', responsibleUserName: 'Admin', currencyCode: 'USD', totalAmount: '100.00', promisedDate: '2026-12-01',
      linkedQuotationNo: '', linkedRfqNo: '', paymentTerms: '', incoterm: '', balanceSummary: '', nextAction: '', participantsJson: parties,
      linesJson: workspace.lines as unknown as Prisma.InputJsonValue, fulfillmentJson: {}, linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [] } });
    const privateDocument = await generator.generateDocument('sales_order', buyingOrder.id, { documentType: 'invoice', language: 'ru' }, admin);
    expect(extractPdfText((await generator.getGeneratedPdf(privateDocument.id)).content)).toContain('HIDDEN buying party');
    await db.logShipment.update({ where: { id: shipmentId }, data: { sourceSalesOrderId: buyingOrder.id } });
    await downloadPdf(invoiceDocumentId).expect(404);
    await downloadPdf(privateDocument.id).expect(404);
    expect((await get(`/shipments/${shipmentId}/documents`).expect(200)).body.relatedOrderDocuments.items).toEqual([]);
    await db.logShipment.update({ where: { id: shipmentId }, data: { sourceSalesOrderId: orderId } });
    await db.crmCompany.update({ where: { id: companyId }, data: { displayName: 'Renamed customer' } });
    await downloadPdf(invoiceDocumentId).expect(404);
    await db.crmCompany.update({ where: { id: companyId }, data: { displayName: 'Synthetic customer' } });
    await db.systemSettings.update({ where: { tenantId_key: { tenantId, key: 'company.taxId' } }, data: { value: 'CHANGED' } });
    await downloadPdf(invoiceDocumentId).expect(404);
    await db.systemSettings.update({ where: { tenantId_key: { tenantId, key: 'company.taxId' } }, data: { value: 'SYNTH' } });
    await downloadPdf(invoiceDocumentId).expect(200);
  });

  it('does not list or download through another tenant operational customer shipment parent', async () => {
    const foreignOrder = await db.salesOrder.create({ data: { tenantId: foreignTenant, orderNo: 'FOREIGN-SO', status: 'confirmed', origin: 'direct',
      companyId: foreignCompany, customerCompanyName: 'Synthetic customer', responsibleUserName: 'Foreign admin', currencyCode: 'USD', totalAmount: '100.00',
      promisedDate: '2026-12-01', linkedQuotationNo: '', linkedRfqNo: '', paymentTerms: '', incoterm: '', balanceSummary: '', nextAction: '',
      linesJson: [], fulfillmentJson: {}, linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [] } });
    const foreignShipment = await db.logShipment.create({ data: { tenantId: foreignTenant, shipmentNo: 'FOREIGN-SHIP', status: 'ready', direction: 'outgoing',
      sourceSalesOrderId: foreignOrder.id, routeLabel: 'Foreign outbound', logisticsOwner: 'Foreign admin', mode: 'road', carrierName: 'Carrier', trackingRef: 'FOREIGN-TRACK',
      fromLocation: 'Warehouse', toLocation: 'Customer', customsState: 'pending', completionSummary: '', nextAction: '',
      milestonesJson: [], loadsJson: [], receiptsJson: [], summaryJson: {}, timelineJson: [] } });
    await get(`/shipments/${foreignShipment.id}/documents`).expect(404);
    await downloadPdf(invoiceDocumentId, foreignShipment.id).expect(404);
    await downloadPdf(pdfDocumentId, foreignShipment.id).expect(404);
  });

  it('downloads exact native PDF bytes and its text excludes supplier and buying amounts', async () => {
    const listing = await get(`/shipments/${shipmentId}/documents`).expect(200);
    expect(listing.body.items.map((item: { id: string }) => item.id)).toContain(pdfDocumentId);
    const response = await pdf().buffer(true).parse((res, callback) => {
      const chunks: Buffer[] = []; res.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk))); res.on('end', () => callback(null, Buffer.concat(chunks)));
    }).expect(200).expect('Content-Type', /application\/pdf/);
    const native = await generator.getGeneratedPdf(pdfDocumentId);
    expect(Buffer.compare(response.body as Buffer, native.content)).toBe(0);
    const text = extractPdfText(native.content);
    expect(text).toContain('Synthetic customer item');
    expect(text).not.toMatch(/HIDDEN-SUPPLIER|987654/);
  });

  it('rejects inbound, unlinked and historical shipment parents before listing or downloading', async () => {
    await db.logShipment.update({ where: { id: shipmentId }, data: { direction: 'incoming' } });
    await pdf().expect(404);
    await get(`/shipments/${shipmentId}/documents`).expect(404);
    await db.logShipment.update({ where: { id: shipmentId }, data: { direction: 'outgoing', sourceSalesOrderId: null } });
    await pdf().expect(404);
    await db.logShipment.update({ where: { id: shipmentId }, data: { sourceSalesOrderId: orderId } });
    const historical = await db.salesOrder.create({ data: { tenantId, orderNo: `HIST-${randomUUID()}`, origin: 'external_history', status: 'historical_executed', companyId,
      customerCompanyName: 'Synthetic customer', responsibleUserName: 'Synthetic', currencyCode: 'USD', totalAmount: '100', promisedDate: '',
      linkedQuotationNo: '', linkedRfqNo: '', paymentTerms: '', incoterm: '', balanceSummary: '', nextAction: '',
      sourceType: 'customer_purchase_order', sourceIssuedAt: new Date('2020-01-01'), sourceDocumentHash: 'a'.repeat(64),
      sourceReference: `HIST-${randomUUID()}`, sourceReferenceNormalized: randomUUID(), historicalFactsJson: { executionAssessment: 'executed' },
      linesJson: [], fulfillmentJson: { reservedQty: 0, procuredQty: 0, deliveredQty: 0, openQty: 0 }, linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [] } });
    await db.logShipment.update({ where: { id: shipmentId }, data: { sourceSalesOrderId: historical.id } });
    await pdf().expect(404);
    await db.logShipment.update({ where: { id: shipmentId }, data: { sourceSalesOrderId: orderId } });
  });

  it('rejects another parent/document, foreign shipment, missing render provenance and corrupted bytes', async () => {
    await get(`/shipments/${randomUUID()}/documents/${pdfDocumentId}/pdf`).expect(404);
    await get(`/shipments/${shipmentId}/documents/${randomUUID()}/pdf`).expect(404);
    // Invalid durable artifacts are refused by the existing DB guard; do not disable it for a test.
    await expect(db.docGeneratedDocument.update({ where: { id: pdfDocumentId }, data: { renderSnapshotJson: Prisma.DbNull } })).rejects.toThrow();
    await expect(db.docGeneratedDocument.update({ where: { id: pdfDocumentId }, data: { pdfContent: Buffer.from('corrupted') } })).rejects.toThrow();
    const legacy = await db.docGeneratedDocument.create({ data: { tenantId, entityType: 'shipment', entityId: shipmentId,
      documentType: 'packing_list', language: 'en', version: 50, title: 'Legacy without artifact', htmlContent: 'HIDDEN HTML', createdByLogin: 'synthetic' } });
    await get(`/shipments/${shipmentId}/documents/${legacy.id}/pdf`).expect(404);
    expect((await get(`/shipments/${shipmentId}/documents`).expect(200)).body.items.map((item: { id: string }) => item.id)).not.toContain(legacy.id);
    await pdf().expect(200);
  });

  it('persists each expiry milestone and admin in-app delivery once, survives restart and preserves disabled rules', async () => {
    const outbound = { send: jest.fn() };
    const humanAdmin = { ...admin, email: null, isActive: true };
    const notification = () => new NotificationsService(db, { listUsers: () => [humanAdmin] } as never,
      context, new RequestContextService(), outbound as never, {} as never);
    const notifications = notification();
    await notifications.onModuleInit();
    const tasks = new TasksService(db, context, audit as never, new HandoffsService(db, context, audit as never));
    const alerts = new AlertsService(db, audit as never, {} as never, notifications, context, tasks);
    const modules = { get: () => alerts };
    const now = new Date('2026-11-04T12:00:00Z');
    const issuedToken = await db.apiToken.findFirstOrThrow({ where: { tenantId, user: { principalType: 'service' } } });
    await db.apiToken.update({ where: { id: issuedToken.id }, data: { expiresAt: new Date(now.getTime() + 30 * 86_400_000) } });
    await new ServiceAccountExpiryService(db, context, modules as never).scan(now);
    const first = await db.sysAlert.findFirstOrThrow({ where: { tenantId, entityId: issuedToken.id, category: 'service_token_expiry_30' } });
    expect((await db.task.findUniqueOrThrow({ where: { id: first.controlledTaskId! } })).assigneeId).toBe(admin.id);
    expect(await db.notificationLog.count({ where: { tenantId, alertId: first.id, channel: 'in_app', recipientId: admin.id, status: 'sent' } })).toBe(1);
    await db.sysAlert.update({ where: { id: first.id }, data: { status: 'acknowledged', dedupKey: null } });
    await new ServiceAccountExpiryService(db, context, modules as never).scan(now);
    expect(await db.sysAlert.count({ where: { tenantId, entityId: issuedToken.id } })).toBe(1);
    await db.apiToken.update({ where: { id: issuedToken.id }, data: { expiresAt: new Date(now.getTime() + 7 * 86_400_000) } });
    await new ServiceAccountExpiryService(db, context, modules as never).scan(now);
    expect(await db.sysAlert.count({ where: { tenantId, entityId: issuedToken.id } })).toBe(2);
    expect(await db.notificationLog.count({ where: { tenantId, recipientId: admin.id, channel: 'in_app' } })).toBe(2);
    const sevenRule = await db.notificationRule.findFirstOrThrow({ where: { tenantId, triggerCategory: 'service_token_expiry_7' } });
    await db.notificationRule.update({ where: { id: sevenRule.id }, data: { isActive: false } });
    await notification().onModuleInit();
    expect((await db.notificationRule.findUniqueOrThrow({ where: { id: sevenRule.id } })).isActive).toBe(false);
    expect(await db.notificationRule.count({ where: { tenantId, triggerCategory: 'service_token_expiry_7' } })).toBe(1);
    await db.apiToken.update({ where: { id: issuedToken.id }, data: { revokedAt: now } });
    await new ServiceAccountExpiryService(db, context, modules as never).scan(now);
    expect(await db.sysAlert.count({ where: { tenantId, entityId: issuedToken.id, status: 'open' } })).toBe(0);
    expect(outbound.send).not.toHaveBeenCalled();
  });
});

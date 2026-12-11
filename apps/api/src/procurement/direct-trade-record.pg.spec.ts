import { DirectTradeDraftService } from './direct-trade-draft.service';
import { DirectTradeSourceMailService } from './direct-trade-source-mail';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { Workbook } from 'exceljs';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService, stableStringify } from '../common/idempotency.service';
import { PrismaService } from '../database/prisma.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { TradeAnalyticsController } from '../reports/trade-analytics.controller';
import { TradeAnalyticsService } from '../reports/trade-analytics.service';
import { AuditService } from '../users/audit.service';
import { DirectTradeRecordService } from './direct-trade-record.service';
import type { FinancialCorrection } from './direct-trade-financial-correction';

jest.setTimeout(90_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres = testPostgresUrl ? describe : describe.skip;

describePostgres('direct trade correction PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const supplierCompanyId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: `direct-trade-pg-${tenantId}@example.test`,
    displayName: 'Direct Trade PG User',
    roles: ['purchaser'],
    permissions: ['purchase_order.read', 'purchase_order.write'],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  let prisma: PrismaService;
  let service: DirectTradeRecordService;
  let drafts: DirectTradeDraftService;

  const cleanupTenantRecords = async () => {
    if (!prisma?.connectionEnabled) return;
    await prisma.apiIdempotencyKey.deleteMany({ where: { tenantId } });
    await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
    await prisma.procDirectTradeDraft.deleteMany({ where: { tenantId } });
    await prisma.procDirectTradeRecord.deleteMany({ where: { tenantId } });
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: 'Direct Trade PG Tenant',
        slug: `direct-trade-pg-${tenantId}`,
        defaultCurrency: 'EUR',
        trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
        isTestTenant: true,
      },
    });
    await prisma.authUser.create({
      data: {
        id: actor.id,
        tenantId,
        login: actor.login,
        email: actor.login,
        displayName: actor.displayName,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
      },
    });
    await prisma.crmCompany.create({
      data: {
        id: supplierCompanyId,
        tenantId,
        legalName: 'Direct Trade PG Supplier Ltd',
        displayName: 'Direct Trade PG Supplier',
        roles: { create: { roleType: 'supplier' } },
      },
    });
    const audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => null } as never,
    );
    service = new DirectTradeRecordService(
      prisma,
      tenantContext as never,
      audit,
      new IdempotencyService(prisma),
    );
    drafts = new DirectTradeDraftService(prisma, tenantContext as never, service,
      new DirectTradeSourceMailService(prisma, new EmailConnectorAccessService(prisma)), audit, new IdempotencyService(prisma));
  });

  afterAll(async () => {
    if (prisma?.connectionEnabled) {
      await cleanupTenantRecords();
      await prisma.crmCompany.deleteMany({ where: { tenantId } });
      await prisma.authUser.deleteMany({ where: { tenantId } });
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
      await prisma.$disconnect();
    }
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalDatabaseAutoConnect === undefined) {
      delete process.env.DATABASE_AUTO_CONNECT;
    } else {
      process.env.DATABASE_AUTO_CONNECT = originalDatabaseAutoConnect;
    }
  });

  afterEach(cleanupTenantRecords);

  const request = {
    mode: 'historical_completed' as const,
    supplierCompanyId,
    purchaseReference: 'PG-PO-1001',
    purchaseDate: '2026-08-27',
    purchaseCurrencyCode: 'EUR',
    purchaseTotalAmount: 1250,
    notes: 'Source-backed PostgreSQL correction fixture',
    lines: [
      {
        description: 'Historical cutting-tool lot',
        quantity: 5,
        uom: 'pcs',
      },
    ],
  };

  it('keeps a draft outside turnover and confirms the same ID exactly once after staff add the facts', async () => {
    const activity = await prisma.crmActivity.create({ data: { tenantId, companyId: supplierCompanyId,
      date: new Date(), title: 'RFQ evidence', type: 'note', createdBy: actor.id } });
    const raw = { mode: 'historical_completed' as const, purchaseReference: 'Draft-181-A', customerCompanyName: 'Example Buyer',
      lines: request.lines, sourceActivityId: activity.id };
    const key = randomUUID();
    await expect(drafts.create({ ...raw, purchaseCurrencyCode: 'USD', purchaseTotalAmount: 0 }, actor, randomUUID()))
      .rejects.toMatchObject({ status: 403 });
    const first = await drafts.create(raw, actor, key);
    expect(first).toMatchObject({ status: 'draft', lines: raw.lines, sourceActivityId: activity.id });
    expect(first).not.toHaveProperty('purchaseCurrencyCode');
    expect(first).not.toHaveProperty('supplierCompanyId');
    expect(await drafts.create(raw, actor, key, true)).toEqual(first);
    expect(await drafts.get(first.id, actor)).toEqual(first);
    expect((await drafts.list(actor, 'Example Buyer', 5, 0)).items).toEqual([first]);
    expect((await drafts.list(actor, 'Historical cutting-tool', 5, 0)).total).toBe(1);
    await expect(drafts.create({ ...raw, notes: 'Different payload' }, actor, key)).rejects.toMatchObject({ status: 409 });
    await expect(drafts.confirm(first.id, first.updatedAt, actor, randomUUID())).rejects.toMatchObject({ status: 400 });
    for (const facts of [{ purchaseGoodsAmount: 0 }, { purchaseAdditionalCost: 0 }, { purchaseTotalAmount: 0 },
      { lines: [{ ...raw.lines[0], purchaseUnitPrice: 0 }] }]) {
      await expect(drafts.create({ ...raw, ...facts }, actor, randomUUID())).rejects.toMatchObject({ status: 400 });
    }
    expect(await prisma.procDirectTradeRecord.count({ where: { tenantId } })).toBe(0);
    expect(await prisma.logInventoryMovement.count({ where: { tenantId } })).toBe(0);
    expect(await prisma.finBalanceEntry.count({ where: { tenantId } })).toBe(0);
    const changed = await drafts.update(first.id, { expectedUpdatedAt: first.updatedAt, supplierCompanyId }, actor, randomUUID());
    expect(changed).toMatchObject({ id: first.id, lines: raw.lines, supplierCompanyId, sourceActivityId: activity.id });
    await expect(drafts.update(first.id, { expectedUpdatedAt: first.updatedAt, purchaseCurrencyCode: 'USD' }, actor, randomUUID()))
      .rejects.toMatchObject({ status: 409 });
    const withCost = { ...actor, permissions: [...actor.permissions, 'pricing.cost.read' as const] };
    const priced = await drafts.update(first.id, { expectedUpdatedAt: changed.updatedAt, purchaseCurrencyCode: 'USD',
      lines: [{ ...raw.lines[0], purchaseUnitPrice: 7 }] }, withCost, randomUUID());
    await expect(drafts.update(first.id, { expectedUpdatedAt: priced.updatedAt, purchaseCurrencyCode: 'EUR' }, actor, randomUUID()))
      .rejects.toMatchObject({ status: 403 });
    await expect(drafts.update(first.id, { expectedUpdatedAt: priced.updatedAt, lines: raw.lines }, actor, randomUUID()))
      .rejects.toMatchObject({ status: 403 });
    expect(await drafts.get(first.id, actor)).toMatchObject({ lines: [{ purchaseUnitPrice: null }] });
    const limitedEdit = await drafts.update(first.id, { expectedUpdatedAt: priced.updatedAt, supplierCompanyId }, actor, randomUUID());
    expect(limitedEdit).toMatchObject({ lines: [{ purchaseUnitPrice: null }] });
    await expect(drafts.confirm(first.id, limitedEdit.updatedAt, actor, randomUUID())).rejects.toMatchObject({ status: 403 });
    const [a, b] = await Promise.all([drafts.confirm(first.id, limitedEdit.updatedAt, withCost, randomUUID()),
      drafts.confirm(first.id, limitedEdit.updatedAt, withCost, randomUUID())]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ id: first.id, purchaseTotalAmount: '35', purchaseCurrencyCode: 'USD',
      customerCompanyName: raw.customerCompanyName, supplierCompanyId, sourceActivityId: activity.id });
    expect(await prisma.procDirectTradeRecord.count({ where: { tenantId } })).toBe(1);
    expect((await drafts.list(actor, undefined, 5, 0)).total).toBe(0);
    expect(await drafts.create(raw, actor, key, true)).toMatchObject({ id: first.id, status: 'confirmed', recordNo: a.recordNo });
  });

  it('saves known currency alone and refuses unknown or cross-tenant parties and evidence', async () => {
    const raw = { mode: 'direct_active' as const, customerCompanyName: 'Buyer', lines: request.lines, purchaseCurrencyCode: 'EUR' };
    const first = await drafts.create(raw, actor, randomUUID());
    expect(first).toMatchObject({ purchaseCurrencyCode: 'EUR', status: 'draft' });
    const unpriced = { ...request.lines[0], quantity: 2 };
    await expect(drafts.update(first.id, { expectedUpdatedAt: first.updatedAt, lines: [unpriced] }, actor, randomUUID()))
      .resolves.toMatchObject({ lines: [unpriced] });
    const other = randomUUID();
    const company = await prisma.crmCompany.create({ data: { tenantId: other, displayName: 'Foreign tenant supplier', legalName: 'Foreign tenant supplier Ltd.' } });
    const activity = await prisma.crmActivity.create({ data: { tenantId: other, companyId: company.id,
      date: new Date(), title: 'Foreign activity', type: 'note', createdBy: actor.id } });
    try {
      for (const facts of [{ supplierCompanyId: company.id }, { customerCompanyId: company.id }, { sourceActivityId: activity.id }]) {
        await expect(drafts.create({ ...raw, ...facts }, actor, randomUUID())).rejects.toMatchObject({ status: 404 });
      }
      const foreignDraft = await prisma.procDirectTradeDraft.create({ data: { id: randomUUID(), tenantId: other, payload: {},
        searchText: 'Foreign document', createdByUserId: actor.id, operationKeyHash: 'foreign', requestHash: 'foreign' } });
      await expect(drafts.get(foreignDraft.id, actor)).rejects.toMatchObject({ status: 404 });
      expect((await drafts.list(actor, 'Foreign document', 5, 0)).total).toBe(0);
      await expect(drafts.get(first.id, { ...actor, tenantId: other })).rejects.toMatchObject({ status: 403 });
      await expect(drafts.get(first.id, { ...actor, principalType: 'service' })).rejects.toMatchObject({ status: 403 });
    } finally {
      await prisma.procDirectTradeDraft.deleteMany({ where: { tenantId: other } });
      await prisma.crmCompany.deleteMany({ where: { id: company.id, tenantId: other } });
    }
  });

  it('corrects the free-text buyer created on a Current trade and retains the full audit after readback', async () => {
    const original = await service.create({ ...request, mode: 'direct_active', customerCompanyName: 'Buyer pending verification' }, actor, randomUUID());
    const key = randomUUID();
    // Deliberately matches an existing CRM display name: free text must stay unlinked.
    const command = { expectedUpdatedAt: original.updatedAt, reason: 'Buyer confirmed the spelling',
      details: { customerCompanyName: '  Direct Trade PG Supplier  ' } };
    const counts = async () => Promise.all([prisma.finBalanceEntry.count({ where: { tenantId } }),
      prisma.logInventoryMovement.count({ where: { tenantId } }), prisma.salesOrder.count({ where: { tenantId } }),
      prisma.procPurchaseOrder.count({ where: { tenantId } }), prisma.crmCompany.count({ where: { tenantId } })]);
    const beforeCounts = await counts();
    const updated = await service.updateDetails(original.id, command, actor, key);
    expect(await service.updateDetails(original.id, command, actor, key)).toEqual(updated);
    const { sourceMail: initialSource, ...originalFacts } = original;
    const { sourceMail: correctionSource, ...updatedFacts } = updated;
    expect(initialSource).toBeNull();
    expect(correctionSource ?? null).toBeNull();
    expect(updatedFacts).toEqual({ ...originalFacts, updatedAt: updated.updatedAt, customerCompanyName: 'Direct Trade PG Supplier' });
    expect(updated.updatedAt).not.toBe(original.updatedAt);
    await expect(service.updateDetails(original.id, command, actor, randomUUID())).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_CHANGED' } });
    await expect(service.updateDetails(original.id, { ...command, reason: 'Another correction' }, actor, key)).rejects.toThrow();
    const history = [{ id: expect.any(String), createdAt: expect.stringMatching(/^\d{4}-/),
      actorLogin: actor.login, actorUserId: actor.id, before: original.customerCompanyName, after: updated.customerCompanyName, reason: command.reason }];
    expect(await service.get(original.id, actor)).toEqual({ ...updated, sourceMail: null, buyerNameHistory: history });
    expect(await service.get(original.id, { ...actor, permissions: ['purchase_order.read'] })).not.toHaveProperty('buyerNameHistory');
    expect(await service.get(original.id, { ...actor, principalType: 'service' })).not.toHaveProperty('buyerNameHistory');
    expect((await service.listPage(updated.customerCompanyName!)).items.map(row => row.id)).toContain(original.id);
    expect(await counts()).toEqual(beforeCounts);
  });

  it('keeps the buyer version and history for equivalent names and audits only other changed details', async () => {
    const original = await service.create({ ...request, mode: 'direct_active', customerCompanyName: 'Source buyer' }, actor, randomUUID());
    const command = { expectedUpdatedAt: original.updatedAt, reason: 'Reviewed the source' };
    const events = { tenantId, entityId: original.id, action: 'procurement.direct_trade_details_updated' };
    for (const customerCompanyName of ['Source buyer', '  Source buyer  ']) {
      await expect(service.updateDetails(original.id, { ...command, details: { customerCompanyName } }, actor, randomUUID()))
        .rejects.toMatchObject({ status: 400, response: { code: 'DIRECT_TRADE_BUYER_NAME_UNCHANGED' } });
      expect(await service.get(original.id, actor)).toEqual({ ...original, buyerNameHistory: [] });
      expect(await prisma.authAuditEvent.count({ where: events })).toBe(0);
    }
    // Existing evidence may contain padding. Editing another fact preserves that exact spelling.
    await prisma.procDirectTradeRecord.update({ where: { id: original.id }, data: { customerCompanyName: ' Source buyer ' } });
    const legacy = await service.get(original.id);
    const mixed = { ...command, expectedUpdatedAt: legacy.updatedAt, details: { customerCompanyName: 'Source buyer', notes: 'Carrier confirmed pickup' } };
    const key = randomUUID();
    const updated = await service.updateDetails(original.id, mixed, actor, key);
    expect(await service.updateDetails(original.id, mixed, actor, key)).toEqual(updated);
    expect(await service.get(original.id, actor)).toEqual({ ...legacy, updatedAt: updated.updatedAt, notes: mixed.details.notes, buyerNameHistory: [] });
    expect(updated.updatedAt).not.toBe(legacy.updatedAt);
    expect(await prisma.authAuditEvent.findMany({ where: events, select: { detailJson: true } })).toEqual([
      { detailJson: expect.objectContaining({ changes: [{ field: 'notes', before: legacy.notes, after: mixed.details.notes }] }) },
    ]);
  });

  it('preserves linked identities, role, tenant, status and financial correction boundaries', async () => {
    const active = await service.create({ ...request, mode: 'direct_active', customerCompanyName: 'Source buyer' }, actor, randomUUID());
    const input = { expectedUpdatedAt: active.updatedAt, reason: 'Verify source buyer', details: { customerCompanyName: 'Corrected buyer' } };
    for (const denied of [{ ...actor, permissions: [] }, { ...actor, principalType: 'service' as const },
      { ...actor, principalType: 'ai' as const }, { ...actor, portalRole: 'customer' }, { ...actor, tenantId: randomUUID() }]) {
      await expect(service.updateDetails(active.id, input, denied, randomUUID())).rejects.toMatchObject({ status: 403 });
    }
    await expect(service.updateDetails(active.id, { ...input, reason: ' ' }, actor, randomUUID())).rejects.toMatchObject({ status: 400 });
    const relink = { ...input, details: { customerCompanyId: supplierCompanyId } };
    await expect(service.updateDetails(active.id, relink as never, actor, randomUUID())).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_CUSTOMER_ID_LOCKED', field: 'customerCompanyId' } });
    await expect(service.correctFinancialFacts(active.id, { expectedUpdatedAt: active.updatedAt, reason: input.reason, evidenceOnly: true,
      facts: { customerCompanyName: 'Other' } }, actor, randomUUID())).rejects.toThrow('historical');
    const linked = await service.create({ ...request, mode: 'direct_active', customerCompanyId: supplierCompanyId, purchaseReference: 'PG-LINKED' }, actor, randomUUID());
    await expect(service.updateDetails(linked.id, { ...input, expectedUpdatedAt: linked.updatedAt }, actor, randomUUID())).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_BUYER_NAME_LOCKED' } });
    expect(await service.get(linked.id)).toEqual(linked);
    const voided = await service.void(active.id, { reason: 'Duplicate source removed' }, actor, randomUUID());
    const cancelled = await service.create({ ...request, mode: 'direct_active', customerCompanyName: 'Cancelled buyer', purchaseReference: 'PG-CANCELLED' }, actor, randomUUID());
    await prisma.procDirectTradeRecord.update({ where: { id: cancelled.id }, data: { status: 'cancelled' } });
    for (const current of [voided, await service.get(cancelled.id)]) {
      await expect(service.updateDetails(current.id, { ...input, expectedUpdatedAt: current.updatedAt }, actor, randomUUID())).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_READ_ONLY' } });
    }
    expect((await service.get(active.id, actor)).buyerNameHistory).toEqual([]);
    const historical = await service.create({ ...request, purchaseReference: 'PG-ARCHIVE', customerCompanyName: 'Original buyer' }, actor, randomUUID());
    for (const details of [relink, input]) {
      await expect(service.updateDetails(historical.id, { ...details, expectedUpdatedAt: historical.updatedAt } as never, actor, randomUUID()))
        .rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_PARTY_CORRECTION_REQUIRED', supportedEndpoint: '/direct-trade-records/:id/financial-correction' } });
    }
    const receipt = await service.correctFinancialFacts(historical.id, { expectedUpdatedAt: historical.updatedAt, reason: input.reason,
      evidenceOnly: true, facts: { customerCompanyName: 'Verified historical buyer' } }, { ...actor, permissions: [...actor.permissions, 'pricing.cost.read'] }, randomUUID());
    expect(receipt.before.customerCompanyName).toBe('Original buyer');
    expect(receipt.after.customerCompanyName).toBe('Verified historical buyer');
  });

  it.each([0, 120])('rejects a new sale amount of %s without currency and permits a corrected retry', async (saleTotalAmount) => {
    const input = { ...request, saleTotalAmount };
    const key = randomUUID();
    await expect(service.create(input, actor, key)).rejects.toMatchObject({
      status: 400, response: { code: 'DIRECT_TRADE_SALE_FACTS_REQUIRED' },
    });
    await expect(service.create({ ...input, saleCurrencyCode: '12X' }, actor, key))
      .rejects.toThrow('saleCurrencyCode must be a 3-letter currency');
    expect(await prisma.procDirectTradeRecord.count({ where: { tenantId } })).toBe(0);
    expect(await prisma.authAuditEvent.count({ where: { tenantId } })).toBe(0);
    await expect(service.create({ ...input, saleCurrencyCode: 'ils' }, actor, key)).resolves.toMatchObject({
      saleDate: null, saleTotalAmount: String(saleTotalAmount), saleCurrencyCode: 'ILS',
    });
    await expect(service.create({ ...request, purchaseReference: 'Synthetic partial sale', saleCurrencyCode: 'GBP' }, actor, randomUUID()))
      .resolves.toMatchObject({ saleTotalAmount: null, saleCurrencyCode: 'GBP' });
  });

  it('recovers an exact accepted legacy operation and reports its unassigned sale separately', async () => {
    const legacyInput = { ...request, saleTotalAmount: 42 };
    const key = randomUUID();
    const hash = (source: string) => createHash('sha256').update(source, 'utf8').digest('hex');
    // Reproduce the pre-guard normalization, including undefined fields in the durable hash.
    const legacyNormalized = {
      ...legacyInput, purchaseDate: new Date(legacyInput.purchaseDate).toISOString(),
      supplierCompanyName: undefined, customerCompanyId: undefined, customerCompanyName: undefined,
      purchaseGoodsAmount: undefined, purchaseAdditionalCost: undefined,
      saleReference: undefined, saleDate: undefined, saleCurrencyCode: undefined,
      incoterm: undefined, carrierName: undefined, trackingRef: undefined,
      sourceThreadId: undefined, sourceMessageId: undefined, sourceActivityId: undefined,
      lines: legacyInput.lines.map(line => ({
        ...line, productId: undefined, supplierSku: undefined, customerSku: undefined,
        purchaseUnitPrice: undefined, saleUnitPrice: undefined,
      })),
    };
    const legacy = await prisma.procDirectTradeRecord.create({ data: {
      tenantId, mode: legacyInput.mode, recordNo: 'TRD-LEGACY-UNDATED',
      supplierCompanyId, supplierCompanyName: 'Synthetic supplier',
      purchaseReference: legacyInput.purchaseReference, purchaseDate: new Date(legacyInput.purchaseDate),
      purchaseCurrencyCode: legacyInput.purchaseCurrencyCode, purchaseTotalAmount: 1250,
      saleTotalAmount: 42, createdByUserId: actor.id, createdByName: actor.displayName,
      linesJson: legacyInput.lines, createdAt: new Date('2026-09-01T00:00:00Z'),
      operationKeyHash: hash(key), requestHash: hash(stableStringify(legacyNormalized)),
    } });
    await expect(service.findCreateOutcome(legacyInput, actor, key)).resolves.toMatchObject({
      id: legacy.id, saleDate: null, saleTotalAmount: '42', saleCurrencyCode: null,
    });
    await expect(service.create(legacyInput, actor, key)).resolves.toMatchObject({ id: legacy.id });
    await expect(service.create({ ...legacyInput, saleTotalAmount: 43 }, actor, key)).rejects.toMatchObject({ status: 409 });
    expect(await prisma.procDirectTradeRecord.count({ where: { tenantId } })).toBe(1);

    const audit = new AuditService(prisma, tenantContext as never, { get: () => null } as never);
    const analytics = new TradeAnalyticsService(prisma, tenantContext as never, new CurrenciesService(prisma, audit, tenantContext as never));
    const api = new TradeAnalyticsController(analytics, undefined as never, undefined as never, undefined as never);
    const reportActor: AuthUser = { ...actor, permissions: [...actor.permissions, 'sales_order.read'] };
    const period = { from: '2026-10-01', to: '2026-10-31' };
    expect(await api.sales(period, reportActor)).toMatchObject({
      undatedSaleDocuments: 0, unassignedSaleCurrencyDocuments: 1, missingDateDocuments: 1, groups: [],
    });
    expect(await api.sales({ ...period, companyId: randomUUID() }, reportActor))
      .toMatchObject({ unassignedSaleCurrencyDocuments: 0 });
    expect(await api.sales(period, { ...reportActor, id: randomUUID(), roles: ['sales_manager'] }))
      .toMatchObject({ unassignedSaleCurrencyDocuments: 0 });
    const res = { type: jest.fn().mockReturnThis(), attachment: jest.fn().mockReturnThis(), send: jest.fn() };
    await api.salesExcel(period, reportActor, res as unknown as Response);
    const workbook = new Workbook();
    await workbook.xlsx.load(res.send.mock.calls[0]![0]);
    expect(workbook.worksheets.map(sheet => sheet.name)).toEqual(['Summary', 'Months', 'Top 10', 'Facts', 'Coverage']);
    expect(workbook.getWorksheet('Coverage')!.getCell('B1').value).toBe(1);
  });

  it('records undated sales in commitment reports, then rebuckets an explicitly dated sale', async () => {
    const customerCompanyId = randomUUID();
    await prisma.crmCompany.create({ data: {
      id: customerCompanyId, tenantId, displayName: 'Synthetic report customer',
      legalName: 'Synthetic report customer', roles: { create: { roleType: 'customer' } },
    } });
    const reportActor: AuthUser = { ...actor, permissions: [...actor.permissions, 'sales_order.read', 'pricing.cost.read'] };
    const original = await service.create({
      ...request, customerCompanyId, saleTotalAmount: 125, saleCurrencyCode: 'ILS',
      saleReference: 'SYNTHETIC SALE',
      lines: [
        { description: 'Valve', quantity: 1, uom: 'pcs', saleUnitPrice: 50 },
        { description: 'Stem', quantity: 1, uom: 'pcs', saleUnitPrice: 75 },
      ],
    }, actor, randomUUID());
    const partial = await service.create({
      ...request, purchaseReference: 'SYNTHETIC PARTIAL', customerCompanyId,
    }, actor, randomUUID());
    const completed = await service.updateDetails(partial.id, {
      expectedUpdatedAt: partial.updatedAt, reason: 'Record zero value from the sale evidence',
      details: { saleTotalAmount: '0.00', saleCurrencyCode: 'ILS' },
    }, actor, randomUUID());
    expect(original).toMatchObject({ saleDate: null, saleTotalAmount: '125', saleCurrencyCode: 'ILS' });
    expect(completed).toMatchObject({ saleDate: null, saleTotalAmount: '0', saleCurrencyCode: 'ILS' });
    const corrected = await service.correctFinancialFacts(original.id, {
      expectedUpdatedAt: original.updatedAt, reason: 'Correct sale amount against the original evidence',
      evidenceOnly: true, facts: { saleTotalAmount: '126.00' },
    }, reportActor, randomUUID());
    expect(corrected.after).toMatchObject({ saleDate: null, saleTotalAmount: '126', saleCurrencyCode: 'ILS' });
    expect(corrected.sideEffects).toBe('none');

    const createdAt = new Date('2026-09-01T00:00:00.000Z');
    await prisma.procDirectTradeRecord.updateMany({ where: { tenantId, id: { in: [original.id, partial.id] } }, data: { createdAt } });
    const audit = new AuditService(prisma, tenantContext as never, { get: () => null } as never);
    const currencies = new CurrenciesService(prisma, audit, tenantContext as never);
    const analytics = new TradeAnalyticsService(prisma, tenantContext as never, currencies);
    const api = new TradeAnalyticsController(analytics, undefined as never, undefined as never, undefined as never);
    const query = { from: '2026-09-01', to: '2026-09-01', companyId: customerCompanyId };
    const companyGroup = { documents: 2, undatedSaleDocuments: 2, amount: '126' };
    expect(await api.sales(query, reportActor)).toMatchObject({ undatedSaleDocuments: 2, groups: [companyGroup] });
    expect(await api.sales({ ...query, view: 'dashboard' }, reportActor)).toMatchObject({
      undatedSaleDocuments: 2, months: [{ key: '2026-09', ...companyGroup }], latest: null,
    });
    expect(await api.sales({ ...query, view: 'profile' }, reportActor)).toMatchObject({
      undatedSaleDocuments: 2, latest: null, months: [{ key: '2026-09', ...companyGroup }],
    });
    expect(await api.sales({ ...query, view: 'facts', limit: '1' }, reportActor)).toMatchObject({
      undatedSaleDocuments: 2, total: 5,
      rows: [expect.objectContaining({ date: '2026-09-01', dateSource: 'record_created_at' })],
    });
    expect(await api.sales({ ...query, view: 'facts', by: 'product', group: 'Valve' }, reportActor))
      .toMatchObject({ undatedSaleDocuments: 1, total: 1, rows: [{ baseAmount: '50' }] });
    expect(await api.sales({ ...query, from: '2026-08-27', to: '2026-08-31' }, reportActor))
      .toMatchObject({ undatedSaleDocuments: 0, groups: [] });
    expect(await api.sales({ ...query, companyId: randomUUID() }, reportActor))
      .toMatchObject({ undatedSaleDocuments: 0, groups: [] });
    expect(await api.sales(query, { ...reportActor, id: randomUUID(), roles: ['sales_manager'] }))
      .toMatchObject({ undatedSaleDocuments: 0, groups: [] });

    const res = { type: jest.fn().mockReturnThis(), attachment: jest.fn().mockReturnThis(), send: jest.fn() };
    await api.salesExcel(query, reportActor, res as unknown as Response);
    const workbook = new Workbook();
    await workbook.xlsx.load(res.send.mock.calls[0]![0]);
    expect(workbook.getWorksheet('Summary')!.getCell('I2').value).toBe(2);
    expect(workbook.getWorksheet('Facts')!.getCell('N2').value).toContain('Record created (UTC)');

    await prisma.integrationConfig.create({ data: { tenantId, provider: 'icount', credentialsJson: '{}' } });
    try {
      expect(await api.sales({ ...query, basis: 'invoices' }, reportActor)).toMatchObject({ undatedSaleDocuments: 0, groups: [] });
    } finally {
      await prisma.integrationConfig.deleteMany({ where: { tenantId, provider: 'icount' } });
    }
    const current = await service.get(original.id);
    const dated = await service.updateDetails(original.id, {
      expectedUpdatedAt: current.updatedAt, reason: 'Record the confirmed sale date',
      details: { saleDate: '2026-08-31' },
    }, actor, randomUUID());
    expect(dated.saleDate).toBe('2026-08-31T00:00:00.000Z');
    expect(await api.sales(query, reportActor)).toMatchObject({
      undatedSaleDocuments: 1, groups: [{ documents: 1, amount: '0', undatedSaleDocuments: 1 }],
    });
    expect(await api.sales({ ...query, from: '2026-08-31', to: '2026-08-31' }, reportActor))
      .toMatchObject({ undatedSaleDocuments: 0, groups: [{ documents: 1, amount: '126' }] });
  });

  it('persists nullable tracking with replay and excludes completed work from overdue arrivals', async () => {
    const original = await service.create(request, actor, randomUUID());
    expect(original).toMatchObject({ trackingStage: null, expectedArrivalDate: null });
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const input = { expectedUpdatedAt: original.updatedAt, reason: 'Record expected company arrival',
      details: { expectedArrivalDate: yesterday, trackingStage: 'supplier_ordered', notes: 'History '.repeat(1000).trim() } };
    const key = randomUUID();
    const updated = await service.updateDetails(original.id, input, actor, key);
    expect(updated.status).toBe(original.status);
    expect(updated.mode).toBe(original.mode);
    expect(updated.purchaseTotalAmount).toBe(original.purchaseTotalAmount);
    expect(updated.notes!.length).toBeGreaterThan(5000);
    expect((await service.updateDetails(original.id, input, actor, key)).updatedAt).toBe(updated.updatedAt);
    expect((await service.listPage(original.recordNo, undefined, false, 'arrival_asc', 20, 0, { arrival: 'overdue' })).items.map(row => row.id)).toContain(original.id);
    const completed = await service.updateDetails(original.id, { expectedUpdatedAt: updated.updatedAt, reason: 'Manually mark work completed',
      details: { trackingStage: 'delivered' } }, actor, randomUUID());
    expect(completed.status).toBe('recorded');
    expect((await service.listPage(original.recordNo, undefined, false, 'arrival_asc', 20, 0, { arrival: 'overdue' })).total).toBe(0);
    expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: original.id, action: 'procurement.direct_trade_details_updated' } })).toBe(2);
    await expect(service.updateDetails(original.id, input, { ...actor, tenantId: randomUUID() }, randomUUID())).rejects.toThrow('tenant');
    await expect(prisma.procDirectTradeRecord.update({ where: { id: original.id }, data: { trackingStage: 'paid' } })).rejects.toThrow();
  });

  it('does not expose hidden purchase amounts through native/global list matches or counts', async () => {
    const id = randomUUID();
    await prisma.procDirectTradeRecord.create({ data: {
      id, tenantId, recordNo: `COST-SCOPE-${id}`, mode: 'historical_completed', status: 'recorded',
      supplierCompanyName: 'Synthetic native visible supplier', purchaseCurrencyCode: 'EUR',
      purchaseGoodsAmount: '761204.81', purchaseTotalAmount: '874126.93',
      saleCurrencyCode: 'EUR', saleTotalAmount: '352987.64', linesJson: [],
      createdByUserId: actor.id, createdByName: actor.displayName,
    } });
    const costReader: AuthUser = { ...actor, permissions: [...actor.permissions, 'pricing.cost.read'] };
    const bot: AuthUser = { ...costReader, principalType: 'service' };
    for (const q of ['761204.81', '874126.93']) {
      expect(await service.listPage(q, undefined, false, undefined, 25, 0, undefined, actor)).toMatchObject({ items: [], total: 0, voidedTotal: 0 });
      expect(await service.listPage(q)).toMatchObject({ items: [], total: 0 });
      expect(await service.listPage(q, undefined, false, undefined, 25, 0, undefined, costReader)).toMatchObject({ items: [{ id }], total: 1 });
      expect(await service.list(q, undefined, true, undefined, actor)).toEqual([]);
      expect(await service.list(q, undefined, true, undefined, costReader)).toHaveLength(1);
      expect(await service.listPage(q, undefined, false, undefined, 25, 0, { customerFacingSearch: false }, bot)).toMatchObject({ items: [], total: 0 });
    }
    expect(await service.listPage('352987.64', undefined, false, undefined, 25, 0, undefined, actor)).toMatchObject({ items: [{ id }], total: 1 });
    expect(await service.listPage('Synthetic native visible supplier', undefined, false, undefined, 25, 0, undefined, actor)).toMatchObject({ items: [{ id }], total: 1 });
    expect(await service.listPage('Synthetic native visible supplier', undefined, false, undefined, 25, 0, { customerFacingSearch: false }, bot)).toMatchObject({ items: [], total: 0 });
  });

  it('finds only the exact committed create without another row or audit', async () => {
    const key = `outcome-${randomUUID()}`;
    await expect(service.findCreateOutcome(request, actor, key)).rejects.toThrow(
      'Direct trade operation not found',
    );
    const created = await service.create(request, actor, key);
    const outcome = await service.findCreateOutcome(request, actor, key);
    expect(outcome.id).toBe(created.id);
    expect(outcome.recordNo).toBe(created.recordNo);
    await expect(service.findCreateOutcome(
      { ...request, notes: 'Changed payload' }, actor, key,
    )).rejects.toThrow('different direct trade record');
    await expect(service.findCreateOutcome(request, { ...actor, id: randomUUID() }, key))
      .rejects.toThrow('Direct trade operation not found');
    await expect(service.findCreateOutcome(request, { ...actor, tenantId: randomUUID() }, key))
      .rejects.toThrow('Actor tenant does not match active tenant');
    await expect(prisma.procDirectTradeRecord.count({ where: { tenantId } })).resolves.toBe(1);
    await expect(prisma.authAuditEvent.count({
      where: { tenantId, action: 'procurement.direct_trade_record_created' },
    })).resolves.toBe(1);
  });

  it('refuses a browser-bound create after the authenticated actor changes', async () => {
    const key = `owner-bound-${randomUUID()}`;
    await expect(service.create(request, actor, key, {
      tenantId,
      userId: randomUUID(),
    })).rejects.toThrow('Direct trade operation owner changed');
    await expect(service.create(request, actor, key, {
      tenantId: randomUUID(),
      userId: actor.id,
    })).rejects.toThrow('Direct trade operation owner changed');
    await expect(prisma.procDirectTradeRecord.count({ where: { tenantId } })).resolves.toBe(0);
    await expect(prisma.authAuditEvent.count({ where: { tenantId } })).resolves.toBe(0);
  });

  it('reports an in-flight operation as unknown without creating another trade', async () => {
    const key = `held-outcome-${randomUUID()}`;
    const keyHash = createHash('sha256').update(key).digest('hex');
    let release!: () => void;
    let locked!: () => void;
    const lockReady = new Promise<void>((resolve) => { locked = resolve; });
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const holder = prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`direct-trade:${tenantId}:${actor.id}:${keyHash}`}, 0::bigint))`);
      locked();
      await hold;
    });
    await lockReady;
    try {
      await expect(service.findCreateOutcome(request, actor, key)).rejects.toThrow(
        'Direct trade operation is still pending',
      );
      await expect(prisma.procDirectTradeRecord.count({ where: { tenantId } })).resolves.toBe(0);
    } finally {
      release();
      await holder;
    }
  });

  it('serializes duplicate creates and concurrent voids while retaining evidence', async () => {
    const createKey = `direct-trade-create-${randomUUID()}`;
    const [first, replay] = await Promise.all([
      service.create(request, actor, createKey),
      service.create(request, actor, createKey),
    ]);
    expect(replay.id).toBe(first.id);
    await expect(
      prisma.procDirectTradeRecord.count({
        where: { tenantId, operationKeyHash: { not: '' } },
      }),
    ).resolves.toBe(1);

    const reason = 'Duplicate of the verified source transaction';
    const [voided, voidReplay] = await Promise.all([
      service.void(first.id, { reason }, actor, `void-a-${randomUUID()}`),
      service.void(first.id, { reason }, actor, `void-b-${randomUUID()}`),
    ]);
    expect(voidReplay.id).toBe(voided.id);
    expect(voided).toMatchObject({
      status: 'voided',
      voidReason: reason,
      notes: request.notes,
      lines: request.lines,
    });
    await expect(
      prisma.authAuditEvent.count({
        where: {
          tenantId,
          entityId: first.id,
          action: 'procurement.direct_trade_record_voided',
        },
      }),
    ).resolves.toBe(1);
    await expect(service.list()).resolves.toEqual([]);
    await expect(service.list(undefined, undefined, true)).resolves.toEqual([
      expect.objectContaining({ id: first.id, status: 'voided' }),
    ]);
    await expect(
      service.void(
        first.id,
        { reason: 'Different correction reason' },
        actor,
        `void-different-${randomUUID()}`,
      ),
    ).rejects.toThrow(
      'Direct trade record is already voided with a different reason',
    );
  });

  it('serializes different-key creates across supplier id and name inputs', async () => {
    const purchaseReference = `PG-CONCURRENT-${randomUUID()}`;
    const attempts = await Promise.allSettled([
      service.create(
        { ...request, purchaseReference },
        actor,
        `direct-trade-id-create-${randomUUID()}`,
      ),
      service.create(
        {
          ...request,
          supplierCompanyId: undefined,
          supplierCompanyName: 'Direct Trade PG Supplier',
          purchaseReference: ` ${purchaseReference.toLowerCase()} `,
        },
        actor,
        `direct-trade-name-create-${randomUUID()}`,
      ),
    ]);
    const created = attempts.filter(
      (attempt): attempt is PromiseFulfilledResult<Awaited<ReturnType<typeof service.create>>> =>
        attempt.status === 'fulfilled',
    );
    const rejected = attempts.filter(
      (attempt): attempt is PromiseRejectedResult =>
        attempt.status === 'rejected',
    );

    expect(created).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toMatchObject({
      response: {
        code: 'DIRECT_TRADE_INVOICE_DUPLICATE',
        existingRecordId: created[0]!.value.id,
        existingRecordNo: created[0]!.value.recordNo,
      },
    });
    await expect(
      prisma.procDirectTradeRecord.count({
        where: {
          tenantId,
          status: { not: 'voided' },
          purchaseReference: {
            in: [purchaseReference, purchaseReference.toLowerCase()],
          },
          OR: [
            { supplierCompanyId },
            {
              supplierCompanyId: null,
              supplierCompanyName: {
                equals: 'Direct Trade PG Supplier',
                mode: 'insensitive',
              },
            },
          ],
        },
      }),
    ).resolves.toBe(1);
  });

  it('persists a uniquely resolved name-only supplier id across a CRM rename', async () => {
    const purchaseReference = `PG-NAME-RENAME-${randomUUID()}`;
    const created = await service.create(
      {
        ...request,
        supplierCompanyId: undefined,
        supplierCompanyName: 'Direct  Trade PG Supplier',
        purchaseReference,
      },
      actor,
      `direct-trade-name-rename-${randomUUID()}`,
    );

    await expect(
      prisma.procDirectTradeRecord.findFirst({
        where: { id: created.id, tenantId },
        select: { supplierCompanyId: true },
      }),
    ).resolves.toEqual({ supplierCompanyId });

    try {
      await prisma.crmCompany.update({
        where: { id: supplierCompanyId },
        data: { displayName: 'Renamed Direct Trade PG Supplier' },
      });
      await expect(
        service.create(
          {
            ...request,
            supplierCompanyName: 'Renamed Direct Trade PG Supplier',
            purchaseReference,
          },
          actor,
          `direct-trade-renamed-duplicate-${randomUUID()}`,
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'DIRECT_TRADE_INVOICE_DUPLICATE',
          existingRecordId: created.id,
        },
      });
    } finally {
      await prisma.crmCompany.update({
        where: { id: supplierCompanyId },
        data: { displayName: 'Direct Trade PG Supplier' },
      });
    }
  });

  it('allows the same invoice reference for a different supplier', async () => {
    const otherSupplierId = randomUUID();
    const purchaseReference = `PG-SUPPLIER-SCOPE-${randomUUID()}`;
    await prisma.crmCompany.create({
      data: {
        id: otherSupplierId,
        tenantId,
        legalName: 'Another Direct Trade PG Supplier Ltd',
        displayName: 'Another Direct Trade PG Supplier',
        roles: { create: { roleType: 'supplier' } },
      },
    });
    const [first, second] = await Promise.all([
      service.create(
        { ...request, purchaseReference },
        actor,
        `direct-trade-supplier-a-${randomUUID()}`,
      ),
      service.create(
        {
          ...request,
          supplierCompanyId: otherSupplierId,
          supplierCompanyName: 'Another Direct Trade PG Supplier',
          purchaseReference,
        },
        actor,
        `direct-trade-supplier-b-${randomUUID()}`,
      ),
    ]);

    expect(second.id).not.toBe(first.id);
    await expect(
      prisma.procDirectTradeRecord.count({
        where: {
          tenantId,
          status: { not: 'voided' },
          purchaseReference,
        },
      }),
    ).resolves.toBe(2);
  });

  it('restores a mistakenly voided record to the working list under its number', async () => {
    const created = await service.create(
      request,
      actor,
      `direct-trade-create-${randomUUID()}`,
    );
    await service.void(
      created.id,
      { reason: 'Voided the original instead of the twin' },
      actor,
      `void-${randomUUID()}`,
    );
    await expect(service.list()).resolves.toEqual([]);

    const [restored, restoreReplay] = await Promise.all([
      service.restore(
        created.id,
        { reason: 'Canon voided by mistake, twin kept' },
        actor,
        `restore-a-${randomUUID()}`,
      ),
      service.restore(
        created.id,
        { reason: 'Canon voided by mistake, twin kept' },
        actor,
        `restore-b-${randomUUID()}`,
      ),
    ]);

    // Concurrent restores converge on one live record, not a second copy.
    expect(restoreReplay.id).toBe(restored.id);
    expect(restored).toMatchObject({
      id: created.id,
      recordNo: created.recordNo,
      status: 'recorded',
      voidedAt: null,
      voidedByUserId: null,
      voidReason: null,
      lines: request.lines,
    });
    await expect(
      prisma.procDirectTradeRecord.count({
        where: { tenantId, id: created.id },
      }),
    ).resolves.toBe(1);
    await expect(service.list()).resolves.toEqual([
      expect.objectContaining({ id: created.id, status: 'recorded' }),
    ]);
    await expect(
      prisma.authAuditEvent.count({
        where: {
          tenantId,
          entityId: created.id,
          action: 'procurement.direct_trade_record_restored',
        },
      }),
    ).resolves.toBe(1);

    // The twin can still be voided afterwards: restore does not lock the record.
    const revoided = await service.void(
      created.id,
      { reason: 'Confirmed duplicate after review' },
      actor,
      `void-again-${randomUUID()}`,
    );
    expect(revoided.status).toBe('voided');
    expect(revoided.voidReason).toBe('Confirmed duplicate after review');
  });

  it('refuses to restore the original invoice while its replacement is live', async () => {
    const purchaseReference = `PG-RESTORE-${randomUUID()}`;
    const original = await service.create(
      { ...request, purchaseReference },
      actor,
      `direct-trade-restore-original-${randomUUID()}`,
    );
    // Model a pre-fix legacy row: the supplier is only a name, with irregular
    // spacing, while the replacement is linked to the canonical CRM company.
    await prisma.procDirectTradeRecord.update({
      where: { id: original.id },
      data: {
        supplierCompanyId: null,
        supplierCompanyName: 'Direct  Trade PG Supplier',
      },
    });
    const originalVoidReason = 'Original voided before replacement entry';
    await service.void(
      original.id,
      { reason: originalVoidReason },
      actor,
      `direct-trade-restore-void-${randomUUID()}`,
    );
    const originalBeforeRestore = await prisma.procDirectTradeRecord.findFirst({
      where: { id: original.id, tenantId },
      select: {
        status: true,
        voidedAt: true,
        voidedByUserId: true,
        voidedByName: true,
        voidReason: true,
        updatedAt: true,
      },
    });
    const replacement = await service.create(
      { ...request, purchaseReference },
      actor,
      `direct-trade-restore-replacement-${randomUUID()}`,
    );
    const voidAuditCount = await prisma.authAuditEvent.count({
      where: {
        tenantId,
        entityId: original.id,
        action: 'procurement.direct_trade_record_voided',
      },
    });
    const restoreAuditCount = await prisma.authAuditEvent.count({
      where: {
        tenantId,
        entityId: original.id,
        action: 'procurement.direct_trade_record_restored',
      },
    });

    await expect(
      service.restore(
        original.id,
        { reason: 'Restore blocked by the currently live replacement invoice' },
        actor,
        `direct-trade-restore-conflict-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'DIRECT_TRADE_INVOICE_DUPLICATE',
        existingRecordId: replacement.id,
        existingRecordNo: replacement.recordNo,
      },
    });

    await expect(
      prisma.procDirectTradeRecord.findFirst({
        where: { id: original.id, tenantId },
        select: {
          status: true,
          voidedAt: true,
          voidedByUserId: true,
          voidedByName: true,
          voidReason: true,
          updatedAt: true,
        },
      }),
    ).resolves.toEqual(originalBeforeRestore);
    await expect(
      prisma.procDirectTradeRecord.findFirst({
        where: { id: replacement.id, tenantId },
        select: { status: true },
      }),
    ).resolves.toEqual({ status: 'recorded' });
    await expect(
      prisma.authAuditEvent.count({
        where: {
          tenantId,
          entityId: original.id,
          action: 'procurement.direct_trade_record_voided',
        },
      }),
    ).resolves.toBe(voidAuditCount);
    await expect(
      prisma.authAuditEvent.count({
        where: {
          tenantId,
          entityId: original.id,
          action: 'procurement.direct_trade_record_restored',
        },
      }),
    ).resolves.toBe(restoreAuditCount);
    expect(originalBeforeRestore).toMatchObject({
      status: 'voided',
      voidReason: originalVoidReason,
    });
    expect(restoreAuditCount).toBe(0);
  });

  it('serializes a restore racing a different-key create for the same invoice', async () => {
    const purchaseReference = `PG-RESTORE-CREATE-RACE-${randomUUID()}`;
    const original = await service.create(
      { ...request, purchaseReference },
      actor,
      `direct-trade-race-original-${randomUUID()}`,
    );
    await service.void(
      original.id,
      { reason: 'Voided before concurrent replacement test' },
      actor,
      `direct-trade-race-void-${randomUUID()}`,
    );

    const attempts = await Promise.allSettled([
      service.restore(
        original.id,
        { reason: 'Restore racing the replacement create' },
        actor,
        `direct-trade-race-restore-${randomUUID()}`,
      ),
      service.create(
        { ...request, purchaseReference },
        actor,
        `direct-trade-race-create-${randomUUID()}`,
      ),
    ]);
    const fulfilled = attempts.filter(
      (attempt): attempt is PromiseFulfilledResult<Awaited<ReturnType<typeof service.create>>> =>
        attempt.status === 'fulfilled',
    );
    const rejected = attempts.filter(
      (attempt): attempt is PromiseRejectedResult =>
        attempt.status === 'rejected',
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toMatchObject({
      response: {
        code: 'DIRECT_TRADE_INVOICE_DUPLICATE',
        existingRecordId: fulfilled[0]!.value.id,
      },
    });
    await expect(
      prisma.procDirectTradeRecord.count({
        where: {
          tenantId,
          status: { not: 'voided' },
          supplierCompanyId,
          purchaseReference,
        },
      }),
    ).resolves.toBe(1);
  });

  it('fails closed for a renamed name-only supplier racing its id-linked invoice', async () => {
    const purchaseReference = `PG-RENAMED-IDENTITY-RACE-${randomUUID()}`;
    try {
      await prisma.crmCompany.update({
        where: { id: supplierCompanyId },
        data: { displayName: 'Renamed Direct Trade PG Supplier' },
      });
      const attempts = await Promise.allSettled([
        service.create(
          {
            ...request,
            supplierCompanyId: undefined,
            supplierCompanyName: 'Direct Trade PG Supplier',
            purchaseReference,
          },
          actor,
          `direct-trade-stale-name-race-${randomUUID()}`,
        ),
        service.create(
          {
            ...request,
            supplierCompanyName: 'Renamed Direct Trade PG Supplier',
            purchaseReference,
          },
          actor,
          `direct-trade-current-id-race-${randomUUID()}`,
        ),
      ]);
      const fulfilled = attempts.filter(
        (attempt): attempt is PromiseFulfilledResult<Awaited<ReturnType<typeof service.create>>> =>
          attempt.status === 'fulfilled',
      );
      const rejected = attempts.filter(
        (attempt): attempt is PromiseRejectedResult =>
          attempt.status === 'rejected',
      );

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]!.reason).toMatchObject({
        response: {
          code: 'DIRECT_TRADE_SUPPLIER_IDENTITY_AMBIGUOUS',
        },
      });
      expect(
        (rejected[0]!.reason as { response: Record<string, unknown> })
          .response,
      ).not.toHaveProperty('existingRecordId');
      await expect(
        prisma.procDirectTradeRecord.count({
          where: {
            tenantId,
            status: { not: 'voided' },
            purchaseReference,
          },
        }),
      ).resolves.toBe(1);
    } finally {
      await prisma.crmCompany.update({
        where: { id: supplierCompanyId },
        data: { displayName: 'Direct Trade PG Supplier' },
      });
    }
  });

  it('matches the exact linked supplier snapshot after the CRM company is renamed', async () => {
    const purchaseReference = `PG-STALE-NAME-SNAPSHOT-${randomUUID()}`;
    const linkedRecord = await service.create(
      { ...request, purchaseReference },
      actor,
      `direct-trade-stale-snapshot-live-${randomUUID()}`,
    );
    try {
      await prisma.crmCompany.update({
        where: { id: supplierCompanyId },
        data: { displayName: 'Renamed Direct Trade PG Supplier' },
      });
      await expect(
        service.create(
          {
            ...request,
            supplierCompanyId: undefined,
            supplierCompanyName: 'Direct Trade PG Supplier',
            purchaseReference,
          },
          actor,
          `direct-trade-stale-snapshot-create-${randomUUID()}`,
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'DIRECT_TRADE_INVOICE_DUPLICATE',
          existingRecordId: linkedRecord.id,
        },
      });
      await expect(
        prisma.procDirectTradeRecord.count({
          where: { tenantId, purchaseReference },
        }),
      ).resolves.toBe(1);
      expect(linkedRecord.supplierCompanyId).toBe(supplierCompanyId);
    } finally {
      await prisma.crmCompany.update({
        where: { id: supplierCompanyId },
        data: { displayName: 'Direct Trade PG Supplier' },
      });
    }
  });

  it('matches an unlinked snapshot after CRM rename when restoring against a linked live invoice', async () => {
    const purchaseReference = `PG-RESTORE-RENAMED-${randomUUID()}`;
    const original = await service.create(
      { ...request, purchaseReference },
      actor,
      `direct-trade-restore-renamed-original-${randomUUID()}`,
    );
    await prisma.procDirectTradeRecord.update({
      where: { id: original.id },
      data: {
        supplierCompanyId: null,
        supplierCompanyName: 'Direct  Trade PG Supplier',
      },
    });
    const voidReason = 'Legacy supplier link was unavailable';
    await service.void(
      original.id,
      { reason: voidReason },
      actor,
      `direct-trade-restore-renamed-void-${randomUUID()}`,
    );
    const replacement = await service.create(
      { ...request, purchaseReference },
      actor,
      `direct-trade-restore-renamed-replacement-${randomUUID()}`,
    );
    const originalBeforeRestore = await prisma.procDirectTradeRecord.findFirst({
      where: { id: original.id, tenantId },
      select: {
        status: true,
        supplierCompanyId: true,
        supplierCompanyName: true,
        voidedAt: true,
        voidedByUserId: true,
        voidReason: true,
        updatedAt: true,
      },
    });

    try {
      await prisma.crmCompany.update({
        where: { id: supplierCompanyId },
        data: { displayName: 'Renamed Direct Trade PG Supplier' },
      });
      await expect(
        service.restore(
          original.id,
          { reason: 'Restore blocked by the linked renamed-supplier invoice' },
          actor,
          `direct-trade-restore-renamed-conflict-${randomUUID()}`,
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'DIRECT_TRADE_INVOICE_DUPLICATE',
          existingRecordId: replacement.id,
          existingRecordNo: replacement.recordNo,
        },
      });

      await expect(
        prisma.procDirectTradeRecord.findFirst({
          where: { id: original.id, tenantId },
          select: {
            status: true,
            supplierCompanyId: true,
            supplierCompanyName: true,
            voidedAt: true,
            voidedByUserId: true,
            voidReason: true,
            updatedAt: true,
          },
        }),
      ).resolves.toEqual(originalBeforeRestore);
      await expect(
        prisma.authAuditEvent.count({
          where: {
            tenantId,
            entityId: original.id,
            action: 'procurement.direct_trade_record_restored',
          },
        }),
      ).resolves.toBe(0);
    } finally {
      await prisma.crmCompany.update({
        where: { id: supplierCompanyId },
        data: { displayName: 'Direct Trade PG Supplier' },
      });
    }
  });

  it('fails closed when a legacy name-only twin could belong to either same-name supplier id', async () => {
    const otherSupplierId = randomUUID();
    const purchaseReference = `PG-SAME-NAME-AMBIGUITY-${randomUUID()}`;
    await prisma.crmCompany.create({
      data: {
        id: otherSupplierId,
        tenantId,
        legalName: 'Second Direct Trade PG Supplier Ltd',
        displayName: 'Direct Trade PG Supplier',
        roles: { create: { roleType: 'supplier' } },
      },
    });

    try {
      const legacyRecord = await service.create(
        { ...request, purchaseReference },
        actor,
        `direct-trade-legacy-name-twin-${randomUUID()}`,
      );
      await prisma.procDirectTradeRecord.update({
        where: { id: legacyRecord.id },
        data: { supplierCompanyId: null },
      });

      const error = await service
        .create(
          {
            ...request,
            supplierCompanyId: otherSupplierId,
            supplierCompanyName: 'Direct Trade PG Supplier',
            purchaseReference,
          },
          actor,
          `direct-trade-same-name-id-b-${randomUUID()}`,
        )
        .then(
          () => null,
          (reason: unknown) => reason,
        );

      expect(error).toMatchObject({
        response: {
          code: 'DIRECT_TRADE_SUPPLIER_IDENTITY_AMBIGUOUS',
          message: expect.stringContaining('legacy'),
        },
      });
      expect(
        (error as { response: Record<string, unknown> }).response,
      ).not.toHaveProperty('existingRecordId');
      await expect(
        prisma.procDirectTradeRecord.count({
          where: { tenantId, purchaseReference },
        }),
      ).resolves.toBe(1);
    } finally {
      await prisma.crmCompany.deleteMany({
        where: { tenantId, id: otherSupplierId },
      });
    }
  });

  it('rejects a voided database state without complete correction metadata', async () => {
    const created = await service.create(
      { ...request, purchaseReference: 'PG-PO-1002' },
      actor,
      `direct-trade-create-${randomUUID()}`,
    );

    await expect(
      prisma.$executeRaw(
        Prisma.sql`UPDATE "proc_direct_trade_records" SET "status" = 'voided' WHERE "id" = ${created.id}::uuid`,
      ),
    ).rejects.toThrow();
    await expect(service.get(created.id)).resolves.toMatchObject({
      status: 'recorded',
      voidedAt: null,
      voidReason: null,
    });
  });

  it('pages live canon before voided evidence in one PostgreSQL snapshot', async () => {
    const prefix = `PG-PAGE-${randomUUID().slice(0, 8)}`;
    const live = await service.create(
      { ...request, purchaseReference: `${prefix}-LIVE` },
      actor,
      `direct-trade-create-${randomUUID()}`,
    );
    const voided = await service.create(
      { ...request, purchaseReference: `${prefix}-VOID` },
      actor,
      `direct-trade-create-${randomUUID()}`,
    );
    await service.void(
      voided.id,
      { reason: 'PostgreSQL pagination evidence' },
      actor,
      `void-${randomUUID()}`,
    );

    await expect(
      service.listPage(prefix, undefined, true, 'record_asc', 1, 0),
    ).resolves.toMatchObject({
      items: [expect.objectContaining({ id: live.id, status: 'recorded' })],
      total: 2,
      voidedTotal: 1,
    });
    await expect(
      service.listPage(prefix, undefined, true, 'record_asc', 1, 1),
    ).resolves.toMatchObject({
      items: [expect.objectContaining({ id: voided.id, status: 'voided' })],
      total: 2,
      voidedTotal: 1,
    });
  });
});

// Moved from direct-trade-financial-correction.independent.pg.spec.ts.
if (process.env.BUG215_FINANCIAL_PG_TESTS === 'true' && (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || !['localhost','127.0.0.1'].includes(new URL(process.env.DATABASE_URL).hostname))) throw new Error('Explicit isolated PostgreSQL URLs required');
const describeFinancialCorrectionIndependentPg = process.env.BUG215_FINANCIAL_PG_TESTS === 'true' && process.env.DATABASE_URL ? describe : describe.skip;
describeFinancialCorrectionIndependentPg('historical financial correction durable contract', () => {
  const tenantId = randomUUID(), companyId = randomUUID();
  const actor = { id: randomUUID(), tenantId, login: 'synthetic@example.test', displayName: 'Synthetic', roles: [], permissions: ['purchase_order.write'] } as AuthUser;
  const context = { getTenantId: () => tenantId };
  let db: PrismaService, audit: AuditService, service: DirectTradeRecordService;
  const oldAuto = process.env.DATABASE_AUTO_CONNECT;
  const makeService = () => new DirectTradeRecordService(db, context as never, audit, { run: async (_c: unknown, fn: () => Promise<unknown>) => ({ response: await fn() }) } as never);
  const create = async (extra: Record<string, unknown> = {}) => {
    const id = randomUUID();
    await db.procDirectTradeRecord.create({ data: { id, tenantId, recordNo: `FIN-${id}`, mode: 'historical_completed', status: 'recorded', supplierCompanyName: 'Synthetic unlinked', purchaseCurrencyCode: 'EUR', purchaseTotalAmount: '10.00', saleDate: new Date('2025-01-01'), saleCurrencyCode: 'USD', saleTotalAmount: '20.00', linesJson: [{ description: 'Original', quantity: 1, uom: 'pcs' }], notes: 'Unrelated private notes', createdByUserId: actor.id, createdByName: actor.displayName, ...extra } });
    return service.get(id);
  };
  const command = (version: string, facts: FinancialCorrection['facts']): FinancialCorrection => ({ expectedUpdatedAt: version, reason: 'Correct synthetic evidence', evidenceOnly: true, facts });
  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true'; db = new PrismaService(context as never); await db.connectIfConfigured();
    await db.tenant.create({ data: { id: tenantId, name: 'Disposable financial test', slug: tenantId, trialEndsAt: new Date('2099-01-01') } });
    await db.authUser.create({ data: { id: actor.id, tenantId, login: `${actor.id}@example.test`, displayName: actor.displayName, rolesJson: [] } });
    await db.crmCompany.create({ data: { id: companyId, tenantId, displayName: 'Synthetic CRM', legalName: 'Synthetic CRM', isActive: true } });
    audit = new AuditService(db, context as never, { get: () => undefined } as never); service = makeService();
  });
  afterAll(async () => {
    if (db) { await db.procDirectTradeRecord.deleteMany({ where: { tenantId } }); await db.authAuditEvent.deleteMany({ where: { tenantId } }); await db.crmCompany.deleteMany({ where: { tenantId } }); await db.authUser.deleteMany({ where: { tenantId } }); await db.emailSecurityState.deleteMany({ where: { tenantId } }); await db.tenant.deleteMany({ where: { id: tenantId } }); await db.$disconnect(); }
    if (oldAuto === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = oldAuto;
  });
  for (const winner of ['correction', 'void'] as const) it(`causal ${winner} winner serializes the other native action`, async () => {
    const item = await create(); let entered!: () => void, release!: () => void;
    const held = new Promise<void>(r => entered = r), gate = new Promise<void>(r => release = r);
    const original = audit.recordEventDurably.bind(audit);
    const action = winner === 'correction' ? 'procurement.direct_trade_financial_corrected' : 'procurement.direct_trade_record_voided';
    const spy = jest.spyOn(audit, 'recordEventDurably').mockImplementation(async (...args) => {
      const result = await original(...args);
      if (args[0].action === action) { entered(); await gate; }
      return result;
    });
    const correction = () => service.correctFinancialFacts(item.id, command(item.updatedAt, { purchaseTotalAmount: '33' }), actor, `causal-${winner}`);
    const voidRecord = () => service.void(item.id, {reason:'Synthetic causal void'}, actor, `void-${winner}`);
    const first = winner === 'correction' ? correction() : voidRecord(); await held;
    let settled = false;
    const second = (winner === 'correction' ? voidRecord() : correction()).then(value=>({ok:true,value}),error=>({ok:false,error})).finally(()=>{settled=true});
    try {
      for(let i=0;i<100;i++) {
        const waits = await db.$queryRawUnsafe<Array<{n:bigint}>>("SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory'");
        if(Number(waits[0]?.n)>0) break;
        if(i===99) throw new Error('No actual advisory lock wait observed');
        await new Promise(r=>setTimeout(r,10));
      }
      expect(settled).toBe(false); release(); await first; const outcome=await second;
      expect(outcome.ok).toBe(winner==='correction');
      const final=await service.get(item.id); expect(final.status).toBe('voided'); expect(final.purchaseTotalAmount).toBe(winner==='correction'?'33':'10');
      expect(await db.authAuditEvent.count({where:{tenantId,entityId:item.id,action:'procurement.direct_trade_financial_corrected'}})).toBe(winner==='correction'?1:0);
    } finally {release(); await Promise.allSettled([first,second]); spy.mockRestore()}
  });
});

// Moved from direct-trade-financial-correction.pg.spec.ts.
const describeFinancialCorrectionPg = process.env.BUG215_FINANCIAL_PG_TESTS === 'true' && process.env.DATABASE_URL ? describe : describe.skip;
describeFinancialCorrectionPg('historical financial correction durable contract', () => {
  const tenantId = randomUUID(), companyId = randomUUID();
  const actor = { id: randomUUID(), tenantId, login: 'synthetic@example.test', displayName: 'Synthetic', roles: [], permissions: ['purchase_order.write'] } as AuthUser;
  const context = { getTenantId: () => tenantId };
  let db: PrismaService, audit: AuditService, service: DirectTradeRecordService;
  const oldAuto = process.env.DATABASE_AUTO_CONNECT;
  const makeService = () => new DirectTradeRecordService(db, context as never, audit, { run: async (_c: unknown, fn: () => Promise<unknown>) => ({ response: await fn() }) } as never);
  const create = async (extra: Record<string, unknown> = {}) => {
    const id = randomUUID();
    await db.procDirectTradeRecord.create({ data: { id, tenantId, recordNo: `FIN-${id}`, mode: 'historical_completed', status: 'recorded', supplierCompanyName: 'Synthetic unlinked', purchaseCurrencyCode: 'EUR', purchaseTotalAmount: '10.00', saleDate: new Date('2025-01-01'), saleCurrencyCode: 'USD', saleTotalAmount: '20.00', linesJson: [{ description: 'Original', quantity: 1, uom: 'pcs' }], notes: 'Unrelated private notes', createdByUserId: actor.id, createdByName: actor.displayName, ...extra } });
    return service.get(id);
  };
  const command = (version: string, facts: FinancialCorrection['facts']): FinancialCorrection => ({ expectedUpdatedAt: version, reason: 'Correct synthetic evidence', evidenceOnly: true, facts });
  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true'; db = new PrismaService(context as never); await db.connectIfConfigured();
    await db.tenant.create({ data: { id: tenantId, name: 'Disposable financial test', slug: tenantId, trialEndsAt: new Date('2099-01-01') } });
    await db.authUser.create({ data: { id: actor.id, tenantId, login: `${actor.id}@example.test`, displayName: actor.displayName, rolesJson: [] } });
    await db.crmCompany.create({ data: { id: companyId, tenantId, displayName: 'Synthetic CRM', legalName: 'Synthetic CRM', isActive: true } });
    audit = new AuditService(db, context as never, { get: () => undefined } as never); service = makeService();
  });
  afterAll(async () => {
    if (db) { await db.procDirectTradeRecord.deleteMany({ where: { tenantId } }); await db.authAuditEvent.deleteMany({ where: { tenantId } }); await db.crmCompany.deleteMany({ where: { tenantId } }); await db.authUser.deleteMany({ where: { tenantId } }); await db.emailSecurityState.deleteMany({ where: { tenantId } }); await db.tenant.deleteMany({ where: { id: tenantId } }); await db.$disconnect(); }
    if (oldAuto === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = oldAuto;
  });
  it('recovers the original receipt after later writes, restart and audit actor redaction; no operational side effects', async () => {
    const original = await create();
    const input = command(original.updatedAt, { purchaseTotalAmount: '15', purchaseCurrencyCode: 'USD', lines: [{ description: 'Corrected', quantity: 2, uom: 'pcs', purchaseUnitPrice: 4 }] });
    const first = await service.correctFinancialFacts(original.id, input, actor, 'first');
    await service.correctFinancialFacts(original.id, command(first.after.updatedAt, { purchaseTotalAmount: '18' }), actor, 'second');
    await db.authAuditEvent.updateMany({ where: { tenantId, actorUserId: actor.id }, data: { actorLogin: '[erased]' } }); audit.invalidateCache();
    const replay = await makeService().correctFinancialFacts(original.id, input, actor, 'first');
    expect(replay).toEqual(first); expect(replay.after.purchaseTotalAmount).toBe('15');
    expect(await service.getFinancialCorrection(original.id, actor, 'first')).toEqual({ status: 'committed', receipt: first });
    expect(await service.getFinancialCorrection(original.id, actor, 'unknown')).toEqual({ status: 'not_observed' });
    expect((await service.get(original.id)).notes).toBe(original.notes); expect(first.before).not.toHaveProperty('notes');
    expect(await db.authAuditEvent.count({ where: { tenantId, entityId: original.id, action: 'procurement.direct_trade_financial_corrected' } })).toBe(2);
    expect(await db.salesOrder.count({ where: { tenantId } })).toBe(0); expect(await db.procPurchaseOrder.count({ where: { tenantId } })).toBe(0); expect(await db.logInventoryMovement.count({ where: { tenantId } })).toBe(0);
    await expect(service.correctFinancialFacts(original.id, { ...input, reason: 'Different reason' }, actor, 'first')).rejects.toThrow('different correction');
  });
  it('keeps explicit company identity and does not auto-link names', async () => {
    const unlinked = await create();
    const free = await service.correctFinancialFacts(unlinked.id, command(unlinked.updatedAt, { supplierCompanyName: 'Synthetic CRM' }), actor, 'name');
    expect(free.after.supplierCompanyId).toBeNull();
    const linked = await service.correctFinancialFacts(unlinked.id, command(free.after.updatedAt, { supplierCompanyId: companyId }), actor, 'id');
    expect(linked.after.supplierCompanyName).toBe('Synthetic CRM');
    await expect(service.correctFinancialFacts(unlinked.id, command(linked.after.updatedAt, { supplierCompanyName: 'Other' }), actor, 'rename')).rejects.toThrow('name-only');
    await expect(service.correctFinancialFacts(unlinked.id, command(linked.after.updatedAt, { supplierCompanyId: companyId, supplierCompanyName: 'Other' }), actor, 'mismatch')).rejects.toThrow('conflict');
    await expect(service.correctFinancialFacts(unlinked.id, command(linked.after.updatedAt, { customerCompanyId: randomUUID() }), actor, 'foreign-company')).rejects.toThrow('tenant');
  });
  it('links a missing customer by the native correction receipt without changing operational ledgers', async () => {
    const original = await create();
    const balancesBefore = await db.finBalanceEntry.count({ where: { tenantId } });
    const movementsBefore = await db.logInventoryMovement.count({ where: { tenantId } });
    const input = command(original.updatedAt, { customerCompanyId: companyId });
    const receipt = await service.correctFinancialFacts(original.id, input, actor, 'customer-link');
    expect(receipt.after).toMatchObject({ customerCompanyId: companyId, customerCompanyName: 'Synthetic CRM' });
    expect(receipt.sideEffects).toBe('none');
    expect(await service.correctFinancialFacts(original.id, input, actor, 'customer-link')).toEqual(receipt);
    expect(await db.finBalanceEntry.count({ where: { tenantId } })).toBe(balancesBefore);
    expect(await db.logInventoryMovement.count({ where: { tenantId } })).toBe(movementsBefore);
    await expect(service.correctFinancialFacts(original.id, command(original.updatedAt, { customerCompanyId: companyId }), actor, 'stale-link')).rejects.toThrow('changed');
    const current = await service.get(original.id);
    await expect(service.correctFinancialFacts(original.id, command(current.updatedAt, { customerCompanyId: randomUUID() }), actor, 'foreign-company')).rejects.toThrow('tenant');
    expect((await service.get(original.id)).customerCompanyId).toBe(companyId);
  });
  it('serializes versions, fences void, and rolls back audit failure', async () => {
    const item = await create(); const input = command(item.updatedAt, { purchaseTotalAmount: '21' });
    const results = await Promise.allSettled(['a','b'].map(key => service.correctFinancialFacts(item.id, input, actor, key)));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const current = await service.get(item.id);
    const spy = jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('audit failed'));
    await expect(service.correctFinancialFacts(item.id, command(current.updatedAt, { purchaseTotalAmount: '22' }), actor, 'failed')).rejects.toThrow('audit failed'); spy.mockRestore();
    expect((await service.get(item.id)).purchaseTotalAmount).toBe('21');
    await service.void(item.id, { reason: 'Synthetic void reason' }, actor, 'void');
    await expect(service.correctFinancialFacts(item.id, command((await service.get(item.id)).updatedAt, { purchaseTotalAmount: '22' }), actor, 'after-void')).rejects.toThrow('historical');
  });
  it('rejects active/cancelled/denied/foreign actors and duplicate supplier invoice', async () => {
    for (const state of [{ mode: 'direct_active', status: 'needs_follow_up' }, { status: 'cancelled' }]) { const item = await create(state); await expect(service.correctFinancialFacts(item.id, command(item.updatedAt, { purchaseTotalAmount: '5' }), actor, randomUUID())).rejects.toThrow('historical'); }
    const item = await create();
    await expect(service.correctFinancialFacts(item.id, command(item.updatedAt, { purchaseTotalAmount: '5' }), { ...actor, permissions: [] }, 'denied')).rejects.toThrow('purchase_order.write');
    await expect(service.getFinancialCorrection(item.id, { ...actor, tenantId: randomUUID() }, 'foreign')).rejects.toThrow('tenant');
    const ref = randomUUID(); await create({ purchaseReference: ref, supplierCompanyId: companyId, supplierCompanyName: 'Synthetic CRM' });
    const other = await create({ purchaseReference: ref, supplierCompanyName: 'Other supplier' });
    await expect(service.correctFinancialFacts(other.id, command(other.updatedAt, { supplierCompanyId: companyId }), actor, 'duplicate')).rejects.toThrow('already recorded');
  });
});

// Moved from direct-trade-details.pg.spec.ts.
const describeDirectTradeDetailsPg = process.env.DIRECT_TRADE_DETAILS_PG_TESTS === 'true' && process.env.DATABASE_URL ? describe : describe.skip;
describeDirectTradeDetailsPg('direct trade details PostgreSQL contract', () => {
  const tenantId = `trade-details-${randomUUID()}`, id = randomUUID();
  const actor = { id: randomUUID(), tenantId, login: 'trade-test', displayName: 'Trade test' } as AuthUser;
  const context = { getTenantId: () => tenantId };
  let prisma: PrismaService, service: DirectTradeRecordService, audit: AuditService;
  const oldAuto = process.env.DATABASE_AUTO_CONNECT;
  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(context as never); await prisma.connectIfConfigured();
    await prisma.authUser.create({ data: { id: actor.id, tenantId, login: `${actor.id}@example.test`, displayName: actor.displayName, rolesJson: [] } });
    await prisma.procDirectTradeRecord.create({ data: { id, tenantId, recordNo: 'TRD-2024-TEST', supplierCompanyName: 'Test supplier', purchaseReference: 'INVOICE-1', purchaseDate: new Date('2024-01-01'), purchaseCurrencyCode: 'EUR', purchaseTotalAmount: 123.45,
      linesJson: [{ description: 'Original', quantity: 1, uom: 'pcs' }], createdByUserId: actor.id, createdByName: actor.displayName } });
    audit = new AuditService(prisma, context as never, { get: () => undefined } as never);
    // Deliberately omit outer response caching to exercise durable recovery.
    service = new DirectTradeRecordService(prisma, context as never, audit,
      { run: async (_context: unknown, fn: () => Promise<unknown>) => ({ response: await fn() }) } as never);
  });
  afterAll(async () => {
    if (prisma) {
      await prisma.procDirectTradeRecord.deleteMany({ where: { tenantId } });
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.authUser.deleteMany({ where: { tenantId, id: actor.id } });
      await prisma.$disconnect();
    }
    if (oldAuto === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = oldAuto;
  });
  it('persists metadata and one audit; repeat after commit preserves version and money', async () => {
    const initial = await service.get(id);
    const command = { expectedUpdatedAt: initial.updatedAt, reason: 'Correct source metadata', details: { purchaseDate: '2025-04-02', trackingRef: 'TEST-TRACK' } };
    const first = await service.updateDetails(id, command, actor, 'same-operation');
    const replay = await service.updateDetails(id, command, actor, 'same-operation');
    expect(replay.updatedAt).toBe(first.updatedAt);
    expect(replay.recordNo).toBe('TRD-2024-TEST'); expect(replay.purchaseTotalAmount).toBe('123.45');
    expect(replay.purchaseDate).toBe('2025-04-02T00:00:00.000Z'); expect(replay.lines).toEqual(initial.lines);
    expect(await prisma.authAuditEvent.count({ where: { tenantId, action: 'procurement.direct_trade_details_updated' } })).toBe(1);
  });
  it('serializes two corrections and rolls back the row if audit fails', async () => {
    const initial = await service.get(id);
    const command = { expectedUpdatedAt: initial.updatedAt, reason: 'Concurrent correction', details: { notes: 'First' } };
    const results = await Promise.allSettled(['one', 'two'].map((key, index) => service.updateDetails(id, { ...command, details: { notes: `Note ${index}` } }, actor, key)));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const current = await service.get(id);
    const spy = jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('audit failed'));
    await expect(service.updateDetails(id, { ...command, expectedUpdatedAt: current.updatedAt, details: { notes: 'Must roll back' } }, actor, 'failed')).rejects.toThrow('audit failed');
    spy.mockRestore();
    expect((await service.get(id)).notes).toBe(current.notes);
    expect((await service.get(id)).updatedAt).toBe(current.updatedAt);
  });
  it('prevents invoice duplication and cross-tenant targeting', async () => {
    const initial = await service.get(id);
    await prisma.procDirectTradeRecord.create({ data: { tenantId, recordNo: 'TRD-TEST-2', supplierCompanyName: 'Test supplier', purchaseReference: 'INVOICE-2', purchaseCurrencyCode: 'EUR', linesJson: [], createdByUserId: actor.id, createdByName: actor.displayName } });
    const command = { expectedUpdatedAt: initial.updatedAt, reason: 'Invoice correction', details: { purchaseReference: ' invoice-2 ' } };
    await expect(service.updateDetails(id, command, actor, 'duplicate')).rejects.toThrow('already recorded');
    await expect(service.updateDetails(id, command, { ...actor, tenantId: 'other' }, 'foreign')).rejects.toThrow('tenant');
    expect((await service.get(id)).purchaseReference).toBe('INVOICE-1');
  });
  it('completes an empty historical sale once with durable replay and unchanged purchase evidence', async () => {
    const saleId = randomUUID();
    await prisma.procDirectTradeRecord.create({ data: { id: saleId, tenantId, recordNo: `TRD-SALE-${saleId}`,
      mode: 'historical_completed', status: 'recorded', supplierCompanyName: 'Test supplier', purchaseReference: `INV-${saleId}`,
      purchaseCurrencyCode: 'EUR', purchaseTotalAmount: '123.45', linesJson: [{ description: 'Original', quantity: 1, uom: 'pcs' }],
      createdByUserId: actor.id, createdByName: actor.displayName } });
    const before = await service.get(saleId);
    const command = { expectedUpdatedAt: before.updatedAt, reason: 'Complete omitted sale',
      details: { saleTotalAmount: 1, saleCurrencyCode: 'USD', saleDate: '2024-02-03' } };
    const first = await service.updateDetails(saleId, command, actor, 'sale-completion');
    const replay = await service.updateDetails(saleId, command, actor, 'sale-completion');
    const persisted = await service.get(saleId);
    expect(first.saleTotalAmount).toBe('1');
    expect(replay.updatedAt).toBe(first.updatedAt);
    expect(persisted).toEqual(expect.objectContaining({ id: saleId, recordNo: before.recordNo,
      saleTotalAmount: '1', saleCurrencyCode: 'USD', saleDate: '2024-02-03T00:00:00.000Z',
      purchaseCurrencyCode: before.purchaseCurrencyCode, purchaseTotalAmount: before.purchaseTotalAmount,
      sourceThreadId: before.sourceThreadId, sourceMessageId: before.sourceMessageId, sourceActivityId: before.sourceActivityId }));
    expect(persisted.lines).toEqual(before.lines);
    expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: saleId, action: 'procurement.direct_trade_details_updated' } })).toBe(1);
    await expect(service.updateDetails(saleId, { ...command, reason: 'Different completion' }, actor, 'sale-completion')).rejects.toThrow('different correction');
    await expect(service.updateDetails(saleId, { ...command, expectedUpdatedAt: persisted.updatedAt }, actor, 'second-completion')).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_SALE_COMPLETION_UNAVAILABLE' } });
  });
  it('serializes competing completions and rolls back the amount if audit fails', async () => {
    const saleId = randomUUID();
    await prisma.procDirectTradeRecord.create({ data: { id: saleId, tenantId, recordNo: `TRD-SALE-${saleId}`,
      mode: 'historical_completed', status: 'recorded', supplierCompanyName: 'Test supplier', purchaseCurrencyCode: 'EUR',
      linesJson: [], createdByUserId: actor.id, createdByName: actor.displayName } });
    const before = await service.get(saleId);
    const makeCommand = (amount: string) => ({ expectedUpdatedAt: before.updatedAt, reason: 'Complete omitted sale',
      details: { saleTotalAmount: amount, saleCurrencyCode: 'USD', saleDate: '2024-02-03' } });
    const attempts = await Promise.allSettled([
      service.updateDetails(saleId, makeCommand('1.00'), actor, 'first-sale'),
      service.updateDetails(saleId, makeCommand('2.00'), actor, 'second-sale'),
    ]);
    expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: saleId, action: 'procurement.direct_trade_details_updated' } })).toBe(1);
    const rollbackId = randomUUID();
    await prisma.procDirectTradeRecord.create({ data: { id: rollbackId, tenantId, recordNo: `TRD-SALE-${rollbackId}`,
      mode: 'historical_completed', status: 'recorded', supplierCompanyName: 'Test supplier', purchaseCurrencyCode: 'EUR',
      linesJson: [], createdByUserId: actor.id, createdByName: actor.displayName } });
    const rollbackBefore = await service.get(rollbackId);
    const spy = jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('audit failed'));
    await expect(service.updateDetails(rollbackId, { ...makeCommand('3.00'), expectedUpdatedAt: rollbackBefore.updatedAt }, actor, 'failed-sale')).rejects.toThrow('audit failed');
    spy.mockRestore();
    expect((await service.get(rollbackId)).saleTotalAmount).toBeNull();
  });
  it('rejects active continuation while preserving metadata corrections', async () => {
    const activeId = randomUUID();
    await prisma.procDirectTradeRecord.create({ data: { id: activeId, tenantId, recordNo: `TRD-ACTIVE-${activeId}`,
      mode: 'direct_active', status: 'needs_follow_up', supplierCompanyName: 'Test supplier', purchaseCurrencyCode: 'EUR',
      linesJson: [], createdByUserId: actor.id, createdByName: actor.displayName } });
    const before = await service.get(activeId);
    await expect(service.updateDetails(activeId, { expectedUpdatedAt: before.updatedAt, reason: 'Complete omitted sale',
      details: { saleTotalAmount: '1.00', saleCurrencyCode: 'USD', saleDate: '2024-02-03' } }, actor, 'active-sale')).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_SALE_COMPLETION_UNAVAILABLE' } });
    const metadata = await service.updateDetails(activeId, { expectedUpdatedAt: before.updatedAt, reason: 'Correct source date',
      details: { saleDate: '2024-02-03' } }, actor, 'active-date');
    expect(metadata.saleDate).toBe('2024-02-03T00:00:00.000Z');
    expect(metadata.saleTotalAmount).toBeNull();
  });
  it('serializes correction against void and never edits voided evidence', async () => {
    const initial = await service.get(id);
    const results = await Promise.allSettled([
      service.updateDetails(id, { expectedUpdatedAt: initial.updatedAt, reason: 'Concurrent metadata correction', details: { notes: 'Before void only' } }, actor, 'race-edit'),
      service.void(id, { reason: 'Disposable test evidence' }, actor, 'race-void'),
    ]);
    expect(results[1]!.status).toBe('fulfilled');
    expect((await service.get(id)).status).toBe('voided');
    const voided = await service.get(id);
    await expect(service.updateDetails(id, { expectedUpdatedAt: voided.updatedAt, reason: 'Must not change evidence', details: { notes: 'Forbidden' } }, actor, 'after-void')).rejects.toThrow('read-only');
    expect((await service.get(id)).notes).toBe(voided.notes);
  });
});

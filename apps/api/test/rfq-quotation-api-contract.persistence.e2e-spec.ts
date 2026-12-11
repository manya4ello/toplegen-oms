import { DirectTradeDraftService } from '../src/procurement/direct-trade-draft.service';
import 'reflect-metadata';
import { INestApplication, UnauthorizedException } from '@nestjs/common';
import type { Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuthGuard } from '../src/auth/auth.guard';
import { AuthService } from '../src/auth/auth.service';
import { PermissionsGuard } from '../src/auth/permissions.guard';
import type { AuthUser, PermissionCode } from '../src/auth/auth.types';
import { RequestContextService } from '../src/common/request-context.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import { IdempotencyService } from '../src/common/idempotency.service';
import { PrismaService } from '../src/database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../src/database/tenant-guard.proxy';
import { TenantGuardSmokeGate } from '../src/database/tenant-guard-smoke.gate';
import { RfqsController } from '../src/rfqs/rfqs.controller';
import { RfqsService } from '../src/rfqs/rfqs.service';
import type { LinkedQuotationSummary } from '../src/rfqs/rfqs.types';
import { QuotationsController } from '../src/quotations/quotations.controller';
import { QuotationsService } from '../src/quotations/quotations.service';
import type { CreateQuotationRequest } from '../src/quotations/quotations.types';
import { CompaniesService } from '../src/companies/companies.service';
import { PublicApiController } from '../src/public-api/public-api.controller';
import { OperationalApiController } from '../src/public-api/operational-api.controller';
import { ProcurementController } from '../src/procurement/procurement.controller';
import { ProcurementSourcingService } from '../src/procurement/sourcing.service';
import { AttachmentsController } from '../src/attachments/attachments.controller';
import { AttachmentsService } from '../src/attachments/attachments.service';
import { AuditService } from '../src/users/audit.service';
import { HandoffsService } from '../src/handoffs/handoffs.service';

const persistenceDescribe = process.env.RFQ_QUOTATION_DATABASE_E2E === 'true'
  ? describe : describe.skip;
const tenantId = randomUUID();
const otherTenantId = randomUUID();
const companyId = randomUUID();
const supplierId = randomUUID();
const rfqIds: [string, string, string, string, string, string] = [
  randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(),
];
const statusRfqIds = [randomUUID(), randomUUID()] as const;
const foreignRfqId = randomUUID();
const taskId = randomUUID();
const permissions: PermissionCode[] = ['rfq.read', 'rfq.write', 'quotation.read',
  'quotation.manage', 'companies.read', 'products.read', 'purchase_order.read',
  'purchase_order.write'];
const actor: AuthUser = { id: randomUUID(), tenantId, login: 'bug231@example.test',
  displayName: 'BUG231 Operator', roles: ['director'], permissions };

persistenceDescribe('BUG-231 actual guarded HTTP/PostgreSQL contract', () => {
  let app: INestApplication<App>;
  let base: PrismaService;
  let prisma: PrismaService;
  let tenantContext: TenantContextService;
  let requestContext: RequestContextService;
  let rfqs: RfqsService;
  let quotations: QuotationsService;
  let audit: AuditService;
  let uploadsDir: string;
  let manualId: string;
  let publicId: string;
  let backgroundWrites: Promise<unknown>[] = [];
  const previousEnv = Object.fromEntries(['DATABASE_AUTO_CONNECT', 'DATABASE_BASELINE_SEED',
    'TENANT_GUARD_GLOBAL', 'UPLOADS_DIR'].map((key) => [key, process.env[key]]));

  async function scoped<T>(fn: () => Promise<T>): Promise<T> {
    // PrismaPromise is lazy: all queries are awaited inside ALS, including cleanup.
    return tenantContext.run(tenantId, async () => await fn());
  }

  async function drainWrites() {
    while (backgroundWrites.length) await Promise.all(backgroundWrites.splice(0));
  }

  async function createApp() {
    audit = new AuditService(prisma, tenantContext, requestContext);
    const handoffs = new HandoffsService(prisma, tenantContext, audit);
    // Retain real writes while waiting for fire-and-forget effects before snapshots.
    const recordEvent = audit.recordEvent.bind(audit);
    jest.spyOn(audit, 'recordEvent').mockImplementation((input) => {
      const pending = recordEvent(input); backgroundWrites.push(pending); return pending;
    });
    const createHandoff = handoffs.createHandoff.bind(handoffs);
    jest.spyOn(handoffs, 'createHandoff').mockImplementation((input, options) => {
      const pending = createHandoff(input, options); backgroundWrites.push(pending); return pending;
    });
    const alerts = { createAlert: jest.fn(), resolveByEntity: jest.fn() };
    rfqs = new RfqsService({} as never, prisma, audit, alerts as never,
      tenantContext, handoffs);
    quotations = new QuotationsService(rfqs, prisma, {} as never, audit,
      { getMinimumMarginPct: () => 10, getPricingForLine: async () => ({ sellingPrice: 0, marginPct: 0,
        belowMinMargin: false, appliedRule: null }),
        getMarginForPrice: () => ({ marginPct: 0, belowMinMargin: false }) } as never,
      alerts as never, tenantContext, handoffs,
      { getRateForDate: async () => '1' } as never,
      { list: async () => [], getDefaultForCountry: async () => null } as never);
    const idempotency = new IdempotencyService(prisma);
    const attachments = new AttachmentsService(prisma, audit, tenantContext);
    const sourcing = new ProcurementSourcingService(prisma, tenantContext, audit, {} as never);
    const controllers = [RfqsController, QuotationsController, PublicApiController,
      OperationalApiController, ProcurementController, AttachmentsController];
    const realProviders = new Map<Type<unknown>, unknown>([[PrismaService, prisma],
      [TenantContextService, tenantContext], [RequestContextService, requestContext],
      [RfqsService, rfqs], [QuotationsService, quotations], [AuditService, audit],
      [HandoffsService, handoffs], [IdempotencyService, idempotency], [CompaniesService, new CompaniesService(prisma, audit, tenantContext)],
      [AttachmentsService, attachments], [ProcurementSourcingService, sourcing]]);
    // Unused controller dependencies have no behavior in these tested routes.
    for (const controller of controllers) {
      const tokens: Type<unknown>[] = Reflect.getMetadata('design:paramtypes', controller) ?? [];
      for (const token of tokens) {
        if (!realProviders.has(token)) realProviders.set(token, {});
      }
    }
    const module = await Test.createTestingModule({ controllers, providers: [
      { provide: DirectTradeDraftService, useValue: {} },
      AuthGuard, PermissionsGuard, TenantGuardSmokeGate,
      ...Array.from(realProviders, ([provide, useValue]) => ({ provide, useValue })),
      { provide: AuthService, useValue: {
        // Fixture authenticates synthetic tokens; guards and permission checks are real.
        authenticateBearerToken: async (token: string) => {
          if (!['writer', 'public', 'reader', 'public-reader', 'public-service', 'write-only', 'other', 'none', 'cost'].includes(token))
            throw new UnauthorizedException('Invalid fixture token');
          const user = { ...actor, tenantId: token === 'other' ? otherTenantId : tenantId,
            principalType: token === 'public-service' ? 'service' : 'human',
            permissions: token === 'none' ? [] : token === 'write-only' ? ['rfq.write', 'companies.read'] : token.includes('reader')
              ? ['rfq.read', 'quotation.read'] : token === 'cost'
                ? [...permissions, 'pricing.cost.read', 'pricing.margin.read', 'pricing.supplier_terms.read']
                : permissions };
          return { user, auth: { source: token.startsWith('public') ? 'api_token' : 'session',
            actorUserId: actor.id } };
        },
      } },
    ] }).compile();
    const result = module.createNestApplication<App>();
    result.use((req: { headers: { authorization?: string } }, _res: unknown, next: () => void) => {
      const tid = req.headers.authorization === 'Bearer other' ? otherTenantId : tenantId;
      tenantContext.run(tid, () => requestContext.run({ requestId: randomUUID() }, next));
    });
    await scoped(async () => await result.init());
    return result;
  }

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('Dedicated disposable DATABASE_URL required');
    process.env.DATABASE_AUTO_CONNECT = 'true';
    process.env.DATABASE_BASELINE_SEED = 'false';
    process.env.TENANT_GUARD_GLOBAL = 'true';
    uploadsDir = await mkdtemp(join(tmpdir(), 'bug231-http-pg-'));
    process.env.UPLOADS_DIR = uploadsDir;
    tenantContext = new TenantContextService();
    requestContext = new RequestContextService();
    base = new PrismaService(tenantContext);
    prisma = wrapPrismaServiceWithTenantGuard(base);
    await prisma.connectIfConfigured();
    await tenantContext.runUnscoped(async () => {
      await prisma.tenant.createMany({ data: [tenantId, otherTenantId].map((id) => ({
        id, name: 'BUG231 Synthetic', slug: `bug231-${id}`, isTestTenant: true,
        trialEndsAt: new Date(Date.now() + 86400000),
      })) });
      await prisma.authUser.create({ data: { id: actor.id, tenantId,
        login: actor.login, displayName: actor.displayName,
        rolesJson: actor.roles, permissionsJson: actor.permissions } });
      await prisma.crmCompany.create({ data: { id: companyId, tenantId,
        legalName: 'Synthetic customer', displayName: 'Synthetic customer' } });
      await prisma.crmCompany.create({ data: { id: supplierId, tenantId,
        legalName: 'Synthetic supplier', displayName: 'Synthetic supplier',
        roles: { create: { roleType: 'supplier' } } } });
      for (const [index, id] of [...rfqIds, foreignRfqId, ...statusRfqIds].entries()) {
        await prisma.salesRfq.create({ data: { id,
          tenantId: id === foreignRfqId ? otherTenantId : tenantId,
          rfqNo: `RFQ-BUG231-${index}`, requesterCompanyId: id === foreignRfqId ? null : companyId,
          requesterCompanyName: 'Synthetic customer', responsibleUserName: actor.displayName,
          status: 'under_review', receivedAt: new Date(), nextAction: 'Operator follow-up',
          notes: 'Synthetic initial notes', dealerCompanyName: 'Initial dealer',
          endCustomerCompanyName: 'Initial end customer', linkedQuotationsJson: [], timelineJson: [],
          lines: { create: { lineNo: 1, requestedText: 'Synthetic fixture part',
            quantity: 2, uomCode: 'pcs', targetPrice: 11 } },
        } });
      }
      await prisma.task.create({ data: { id: taskId, tenantId, taskSeq: 1,
        taskNo: 'TASK-BUG231', title: 'Synthetic RFQ task', status: 'waiting',
        rfqId: rfqIds[0], nextAction: 'Keep operator task', notes: 'Controlled fixture' } });
    });
    app = await createApp();
  });

  afterAll(async () => {
    await drainWrites();
    if (prisma) await tenantContext.runUnscoped(async () => {
      const where = { tenantId: { in: [tenantId, otherTenantId] } };
      // Only this run's UUID tenants are deleted; parent rows cascade their children.
      await prisma.attachment.deleteMany({ where });
      await prisma.apiIdempotencyKey.deleteMany({ where });
      await prisma.handoff.deleteMany({ where });
      await prisma.authAuditEvent.deleteMany({ where });
      await prisma.task.deleteMany({ where });
      await prisma.procSupplierInquiry.deleteMany({ where });
      await prisma.procDemandGroup.deleteMany({ where });
      await prisma.procSourcingOperation.deleteMany({ where });
      await prisma.salesQuotation.deleteMany({ where });
      await prisma.salesRfq.deleteMany({ where });
      await prisma.crmCompany.deleteMany({ where });
      await prisma.authUser.deleteMany({ where: { id: actor.id, tenantId } });
      const remaining = await Promise.all([
        prisma.attachment.count({ where }), prisma.apiIdempotencyKey.count({ where }),
        prisma.handoff.count({ where }), prisma.authAuditEvent.count({ where }),
        prisma.task.count({ where }), prisma.procSupplierInquiry.count({ where }),
        prisma.procDemandGroup.count({ where }), prisma.procSourcingOperation.count({ where }),
        prisma.salesQuotation.count({ where }), prisma.salesRfq.count({ where }),
        prisma.crmCompany.count({ where }),
        prisma.authUser.count({ where }),
      ]);
      expect(remaining).toEqual(Array(12).fill(0));
      await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, otherTenantId] } } });
      expect(await prisma.tenant.count({ where: { id: { in: [tenantId, otherTenantId] } } })).toBe(0);
    });
    if (app) await app.close();
    if (base) await base.$disconnect();
    if (uploadsDir) await rm(uploadsDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  function quotationInput(rfqId: string, priced = false): CreateQuotationRequest {
    return { requesterCompanyId: companyId, requesterCompanyName: 'Synthetic customer',
      linkedRfqId: rfqId, currencyCode: 'USD', notes: 'BUG231 notes needle',
      lines: [{ requestedText: 'Synthetic fixture part', quantity: 2,
        ...(priced ? { unitPrice: 12 } : {}) }] };
  }

  async function snapshot(rfqId: string) {
    await drainWrites();
    return scoped(async () => ({
      row: await prisma.salesRfq.findFirstOrThrow({ where: { id: rfqId } }),
      lines: await prisma.salesRfqLine.findMany({ where: { rfqId }, orderBy: { id: 'asc' } }),
      cache: structuredClone(await rfqs.getRfqWorkspace(rfqId)),
      quotations: await prisma.salesQuotation.findMany({ orderBy: { id: 'asc' } }),
      quotationCache: structuredClone(await quotations.listQuotations()),
      audit: await prisma.authAuditEvent.findMany({ orderBy: { id: 'asc' } }),
      auditCache: structuredClone(await audit.listEvents(1000)),
      handoffs: await prisma.handoff.findMany({ orderBy: { id: 'asc' } }),
      tasks: await prisma.task.findMany({ orderBy: { id: 'asc' } }),
      awards: await prisma.procDemandAward.count(),
      supplierInquiries: await prisma.procSupplierInquiry.findMany({ orderBy: { id: 'asc' } }),
      supplierOffers: await prisma.procSupplierOffer.findMany({ orderBy: { id: 'asc' } }),
      purchaseOrders: await prisma.procPurchaseOrder.findMany({ orderBy: { id: 'asc' } }),
      salesOrders: await prisma.salesOrder.findMany({ orderBy: { id: 'asc' } }),
    }));
  }

  it('persists unknown RFQ quantities and requires actual quantity and pricing on the linked commercial draft', async () => {
    const intake = {
      requesterCompanyId: companyId, responsibleUserId: actor.id, responsibleRoleCode: 'director',
      nextAction: 'Ask for measured demand', sourceNotes: 'Buyer did not give quantity for the first line',
      lines: [
        { requestedText: 'Unknown-request bearing', uom: 'pcs' },
        { requestedText: 'Measured rod', uom: 'm', quantity: 2.5 },
      ],
    };
    const writer = 'Bearer writer';
    const invalidBefore = await scoped(() => prisma.salesRfq.count());
    for (const [index, quantity] of [0, -5, 'many'].entries()) {
      const invalid = await request(app.getHttpServer()).post('/rfqs')
        .set('Authorization', writer).set('Idempotency-Key', `unknown-bad-${index}`)
        .send({ ...intake, lines: [{ ...intake.lines[0], quantity }] });
      expect(invalid.status).toBeGreaterThanOrEqual(400);
      expect(invalid.status).toBeLessThan(500);
    }
    expect(await scoped(() => prisma.salesRfq.count())).toBe(invalidBefore);
    const response = await request(app.getHttpServer()).post('/rfqs')
      .set('Authorization', writer).set('Idempotency-Key', 'unknown-create').send(intake).expect(201);
    const rfq = response.body.rfq;
    expect(response.body.lines.map((line: { quantity: number | null }) => line.quantity)).toEqual([null, 2.5]);
    const rows = await scoped(() => prisma.salesRfqLine.findMany({ where: { rfqId: rfq.id }, orderBy: { lineNo: 'asc' } }));
    expect(rows.map(row => row.quantity?.toNumber() ?? null)).toEqual([null, 2.5]);

    const shortcut = await request(app.getHttpServer()).post(`/quotations/from-rfq/${rfq.id}`)
      .set('Authorization', writer).send({}).expect(409);
    expect(shortcut.body.code).toBe('QUOTATION_QUANTITY_REQUIRED');

    const copied = await request(app.getHttpServer()).post('/quotations').set('Authorization', writer).send({
      requesterCompanyId: companyId, requesterCompanyName: 'Synthetic customer',
      linkedRfqId: rfq.id, currencyCode: 'USD', copyRfqLines: true,
    }).expect(201);
    const draft = copied.body;
    expect(draft.quotation).toMatchObject({ linkedRfqId: rfq.id, status: 'draft', totalAmount: '' });
    expect(draft.pricingPreview).toMatchObject({ subtotal: '', vatAmount: '', grandTotal: '' });
    const costView = await request(app.getHttpServer()).get(`/quotations/${draft.quotation.id}`)
      .set('Authorization', 'Bearer cost').expect(200);
    expect(costView.body.pricingPreview).toMatchObject({
      watchLinesCount: 0, thinLinesCount: 0,
      lines: [0, 1].map(() => expect.objectContaining({ marginBand: null, costBaseline: null, marginPercent: null })),
    });
    expect(draft.currentRevision.lines).toEqual(rows.map(row => expect.objectContaining({
      rfqLineId: row.id, quantity: row.quantity?.toNumber() ?? null, unitPrice: '', lineTotal: '',
      requestedText: row.requestedText, uom: row.uomCode, requiresExplicitPrice: true,
    })));
    const quotationId = draft.quotation.id;
    const approval = (workspace: typeof draft, key: string) => request(app.getHttpServer())
      .post(`/quotations/${quotationId}/request-approval`).set('Authorization', writer)
      .set('Idempotency-Key', key).send({
        revisionId: workspace.currentRevision.revisionId, revisionNo: workspace.currentRevision.revisionNo,
        revisionSnapshotHash: workspace.currentRevisionSnapshotHash, reason: 'Synthetic price review',
      });
    const blockedQuantity = await approval(draft, 'unknown-missing-quantity').expect(409);
    expect(blockedQuantity.body).toMatchObject({ code: 'QUOTATION_QUANTITY_REQUIRED',
      lineIds: [draft.currentRevision.lines[0].id] });

    const update = (workspace: typeof draft, key: string, withPrice: boolean) => request(app.getHttpServer())
      .patch(`/quotations/${quotationId}/rows`).set('Authorization', writer).set('Idempotency-Key', key)
      .send({
        revisionId: workspace.currentRevision.revisionId, revisionNo: workspace.currentRevision.revisionNo,
        baseSnapshotHash: workspace.currentRevisionSnapshotHash,
        rows: workspace.currentRevision.lines.map((line: { id: string; quantity: number | null; uom: string; requestedText: string }) => ({
          type: 'product', lineId: line.id, requestedText: line.requestedText, uom: line.uom, quantity: line.quantity ?? 12,
          ...(withPrice ? { priceOverride: { unitPrice: 20, reason: 'Confirmed selling price' } } : {}),
        })),
      }).expect(200);
    const withQuantity = (await update(draft, 'unknown-add-quantity', false)).body;
    expect(withQuantity.currentRevision.lines.map((line: { quantity: number }) => line.quantity)).toEqual([12, 2.5]);
    const blockedPrice = await approval(withQuantity, 'unknown-missing-price').expect(409);
    expect(blockedPrice.body.code).toBe('QUOTATION_PRICE_REQUIRED');

    const revised = (await request(app.getHttpServer()).post(`/quotations/${quotationId}/create-revision`)
      .set('Authorization', writer).send({}).expect(201)).body;
    expect(revised.currentRevision.revisionNo).toBe(withQuantity.currentRevision.revisionNo + 1);
    expect(revised.currentRevision.lines).toEqual(withQuantity.currentRevision.lines);
    const stillBlocked = await approval(revised, 'unknown-revision-still-needs-price').expect(409);
    expect(stillBlocked.body.code).toBe('QUOTATION_PRICE_REQUIRED');

    const complete = (await update(revised, 'unknown-add-price', true)).body;
    expect(complete.currentRevision.lines).toEqual([
      expect.objectContaining({ quantity: 12, unitPrice: 'USD 20.00', lineTotal: 'USD 240.00' }),
      expect.objectContaining({ quantity: 2.5, unitPrice: 'USD 20.00', lineTotal: 'USD 50.00' }),
    ]);
    expect(complete.pricingPreview.subtotal).toBe('USD 290.00');
    await approval(complete, 'unknown-now-ready').expect(201);
    expect(await scoped(() => prisma.salesRfqLine.findFirstOrThrow({ where: { id: rows[0]!.id } }))).toMatchObject({ quantity: null });
    const append = await request(app.getHttpServer()).post(`/rfqs/${rfq.id}/lines`)
      .set('Authorization', writer).set('Idempotency-Key', 'append-quantity-unknown')
      .send({ expectedLineCount: 2, lines: [{ requestedText: 'Additional seal', uom: 'pcs', quantity: null }] })
      .expect(201);
    expect(append.body.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ requestedText: 'Additional seal', quantity: null }),
    ]));
  });

  it('retains a supplied selling price without inventing costs on a manual draft with unknown quantity', async () => {
    const created = (await request(app.getHttpServer()).post('/quotations').set('Authorization', 'Bearer cost')
      .send({
        requesterCompanyName: 'Synthetic customer', requesterCompanyId: companyId, currencyCode: 'USD',
        lines: [{ requestedText: 'Priced pump impeller', quantity: null, uom: 'pcs', unitPrice: 22.5 }],
      }).expect(201)).body;
    const line = created.currentRevision.lines[0];
    expect(line).toMatchObject({ quantity: null, unitPrice: 'USD 22.50', costPrice: '', lineTotal: '', marginBand: null });
    expect(line.requiresExplicitPrice).toBeUndefined();
    expect(created.pricingPreview).toMatchObject({
      subtotal: '',
      lines: [expect.objectContaining({ costBaseline: null, marginPercent: null, marginBand: null })],
    });

    const complete = (await request(app.getHttpServer()).patch(`/quotations/${created.quotation.id}/rows`)
      .set('Authorization', 'Bearer cost').set('Idempotency-Key', 'priced-draft-add-quantity').send({
        revisionId: created.currentRevision.revisionId, revisionNo: created.currentRevision.revisionNo,
        baseSnapshotHash: created.currentRevisionSnapshotHash,
        rows: [{ type: 'product', lineId: line.id, requestedText: line.requestedText, uom: line.uom, quantity: 3 }],
      }).expect(200)).body;
    expect(complete.currentRevision.lines[0]).toMatchObject({ quantity: 3, unitPrice: 'USD 22.50', costPrice: '', lineTotal: 'USD 67.50' });
    expect(complete.pricingPreview).toMatchObject({
      subtotal: 'USD 67.50',
      lines: [expect.objectContaining({ costBaseline: null, marginPercent: null, marginBand: null })],
    });
  });

  it('commits an internal unpriced link without changing RFQ workflow, tasks, or awarding suppliers', async () => {
    const before = await snapshot(rfqIds[0]);
    const created = await request(app.getHttpServer()).post('/quotations')
      .set('Authorization', 'Bearer writer').send(quotationInput(rfqIds[0])).expect(201);
    manualId = created.body.quotation.id;
    expect(created.body.quotation).toMatchObject({ linkedRfqId: rfqIds[0], linkedRfqNo: 'RFQ-BUG231-0' });
    expect(created.body.currentRevision.lines[0]).toMatchObject({ unitPrice: 'USD 0.00', costPrice: null });
    expect(created.body.currentRevision.lines[0]).not.toHaveProperty('pricingBasisSnapshot');
    const after = await snapshot(rfqIds[0]);
    expect(after.row).toMatchObject({ status: before.row.status, nextAction: before.row.nextAction,
      requesterCompanyId: companyId, linkedQuotationsJson: [{ id: manualId,
        quotationNo: created.body.quotation.quotationNo, status: 'draft', currentRevisionNo: 1 }] });
    expect(after.row.timelineJson).toEqual(after.cache.timeline);
    expect(after.tasks).toEqual(before.tasks);
    expect(after.awards).toBe(before.awards);
    expect(after.quotations.find((row) => row.id === manualId)).toMatchObject({
      linkedRfqId: rfqIds[0], linkedRfqNo: 'RFQ-BUG231-0' });
  });

  it('returns identical guarded internal/workspace/public details, scrubs prices, and enforces 401/403/404', async () => {
    const before = await snapshot(rfqIds[0]);
    for (const [family, id, envelope] of [['rfqs', rfqIds[0], 'rfq'],
      ['quotations', manualId, 'quotation']] as const) {
      const responses = [];
      for (const route of [`/${family}/${id}`, `/${family}/${id}/workspace`, `/api/v1/${family}/${id}`]) {
        const response = await request(app.getHttpServer()).get(route)
          .set('Authorization', 'Bearer reader').expect(200);
        expect(response.body[envelope].id).toBe(id); responses.push(response.body);
        await request(app.getHttpServer()).get(route).expect(401);
        await request(app.getHttpServer()).get(route).set('Authorization', 'Bearer none').expect(403);
        await request(app.getHttpServer()).get(route).set('Authorization', 'Bearer other').expect(404);
      }
      expect(responses[0]).toEqual(responses[1]); expect(responses[0]).toEqual(responses[2]);
      await request(app.getHttpServer()).get(`/${family}/${randomUUID()}`)
        .set('Authorization', 'Bearer reader').expect(404);
    }
    const scrubbed = await request(app.getHttpServer()).get(`/api/v1/quotations/${manualId}`)
      .set('Authorization', 'Bearer public-reader').expect(200);
    expect(scrubbed.body.currentRevision.lines[0]).toMatchObject({ costPrice: null, marginPct: null, marginBand: null });
    const cost = await request(app.getHttpServer()).get(`/quotations/${manualId}`)
      .set('Authorization', 'Bearer cost').expect(200);
    expect(cost.body.currentRevision.lines[0].costPrice).toEqual(expect.any(String));
    await request(app.getHttpServer()).patch(`/rfqs/${rfqIds[0]}`)
      .set('Authorization', 'Bearer reader').send({ notes: 'Forbidden' }).expect(403);
    await request(app.getHttpServer()).post('/quotations')
      .set('Authorization', 'Bearer reader').send(quotationInput(rfqIds[0])).expect(403);
    await request(app.getHttpServer()).post('/api/v1/quotations').set('Idempotency-Key', 'reader-create')
      .set('Authorization', 'Bearer public-reader').send(quotationInput(rfqIds[0], true)).expect(403);
    expect(await snapshot(rfqIds[0])).toEqual(before);
    await tenantContext.run(otherTenantId, async () => {
      expect(await prisma.salesQuotation.count()).toBe(0);
      expect(base.lastGuardInjection).toMatchObject({ model: 'SalesQuotation', operation: 'count', tenantId: otherTenantId });
    });
  });

  it('keeps public explicit prices and PostgreSQL idempotency across replay, conflicting link, and existing from-RFQ lookup', async () => {
    const before = await snapshot(rfqIds[1]);
    await request(app.getHttpServer()).post('/api/v1/quotations').set('Authorization', 'Bearer public')
      .set('Idempotency-Key', 'unpriced-public').send(quotationInput(rfqIds[1])).expect(400);
    expect(await snapshot(rfqIds[1])).toEqual(before);
    const body = quotationInput(rfqIds[1], true);
    const created = await request(app.getHttpServer()).post('/api/v1/quotations')
      .set('Authorization', 'Bearer public').set('Idempotency-Key', 'priced-public').send(body).expect(201);
    publicId = created.body.quotation.id;
    expect(created.body.currentRevision.lines[0]).toMatchObject({ unitPrice: 'USD 12.00', lineTotal: 'USD 24.00' });
    const after = await snapshot(rfqIds[1]);
    const replay = await request(app.getHttpServer()).post('/api/v1/quotations')
      .set('Authorization', 'Bearer public').set('Idempotency-Key', 'priced-public').send(body).expect(201);
    const { idempotentReplay, ...replayedWorkspace } = replay.body;
    expect(idempotentReplay).toBe(true);
    expect(replayedWorkspace).toEqual(created.body);
    expect(await snapshot(rfqIds[1])).toEqual(after);
    await request(app.getHttpServer()).post('/api/v1/quotations').set('Authorization', 'Bearer public')
      .set('Idempotency-Key', 'priced-public').send({ ...body, linkedRfqId: rfqIds[2] }).expect(409);
    for (const path of [`/quotations/from-rfq/${rfqIds[1]}`, `/api/v1/quotations/from-rfq/${rfqIds[1]}`]) {
      const existing = await request(app.getHttpServer()).post(path)
        .set('Authorization', 'Bearer public').set('Idempotency-Key', 'existing-public').send({});
      expect(existing.status).toBe(path.startsWith('/api') ? 200 : 201);
      expect(existing.body).toEqual(created.body);
    }
    expect(await snapshot(rfqIds[1])).toEqual(after);
    expect((after.row.linkedQuotationsJson as unknown as LinkedQuotationSummary[]).map((item) => item.id)).toEqual([publicId]);
    expect(after.row).toMatchObject({ status: 'under_review', nextAction: 'Operator follow-up' });
    await request(app.getHttpServer()).post(`/quotations/from-rfq/${rfqIds[2]}`)
      .set('Authorization', 'Bearer writer').send({}).expect(422);
    expect(await snapshot(rfqIds[1])).toEqual(after);
  });

  it.each([['', statusRfqIds[0]], ['/api/v1', statusRfqIds[1]]])(
    'recovers a rejected mixed status and notes PATCH via the matching %s routes', async (prefix, id) => {
      const path = prefix + '/rfqs/' + id;
      const auth = 'Bearer ' + (prefix ? 'public' : 'writer');
      const patch = (url: string, body: object) => request(app.getHttpServer()).patch(url)
        .set('Authorization', auth).set('Idempotency-Key', randomUUID()).send(body);
      const before = await snapshot(id);
      const { body } = await patch(path, { notes: 'Agent note', status: 'quoted' }).expect(400);
      expect(body).toMatchObject({ code: 'RFQ_PATCH_FIELD_UNSUPPORTED', field: 'status',
        message: expect.stringContaining('No fields were saved, including notes'),
        recovery: { routes: [{ method: 'PATCH', path: path + '/status' }, { method: 'PATCH', path }] } });
      expect(await snapshot(id)).toEqual(before);
      await patch(path, { notes: 'Agent note' }).expect(200);
      await patch(path + '/status', { status: 'quoted' }).expect(200);
      await patch(path + '/status', { status: 'unsupported' }).expect(400);
      await request(app.getHttpServer()).patch(path + '/status').set('Authorization', 'Bearer reader')
        .set('Idempotency-Key', randomUUID()).send({ status: 'closed' }).expect(403);
      await request(app.getHttpServer()).get(path).set('Authorization', auth).expect(200).expect(({ body }) =>
        expect(body.rfq).toMatchObject({ status: 'quoted', notes: 'Agent note' }));
      expect((await snapshot(id)).row).toMatchObject({ status: 'quoted', notes: 'Agent note' });
    });

  it('rejects invalid links and entire mixed metadata PATCH before any stored/cache/audit/handoff write', async () => {
    const before = await snapshot(rfqIds[2]);
    for (const [linkedRfqId, status] of [[null, 400], ['', 400], [[], 400],
      [foreignRfqId, 404], [randomUUID(), 404]] as const) {
      await request(app.getHttpServer()).post('/quotations').set('Authorization', 'Bearer writer')
        .send({ ...quotationInput(rfqIds[2]), linkedRfqId }).expect(status);
    }
    await request(app.getHttpServer()).post('/quotations').set('Authorization', 'Bearer writer')
      .send({ ...quotationInput(rfqIds[2]), requesterCompanyId: supplierId }).expect(400);
    for (const field of ['sourceThreadId', 'preferredSupplierCompanyId']) {
      const rejected = await request(app.getHttpServer()).patch(`/rfqs/${rfqIds[2]}`)
        .set('Authorization', 'Bearer writer').send({ dealerCompanyName: 'Must not save',
          responsibleUser: 'Must not hand off', [field]: randomUUID() }).expect(400);
      expect(rejected.body).toMatchObject({ code: 'RFQ_PATCH_FIELD_UNSUPPORTED', field });
      expect(rejected.body.recovery.routes.length).toBeGreaterThan(0);
    }
    await request(app.getHttpServer()).patch(`/rfqs/${rfqIds[2]}`).set('Authorization', 'Bearer writer')
      .send({ dealerCompanyName: 'Must not save', endCustomerCompanyName: [] }).expect(400);
    expect(await snapshot(rfqIds[2])).toEqual(before);
  });

  it('rejects empty and mixed unsupported metadata on both HTTP routes and retains every supported field', async () => {
    const id = rfqIds[2];
    for (const prefix of ['', '/api/v1']) {
      const path = `${prefix}/rfqs/${id}`;
      const label = prefix ? 'public' : 'internal';
      const before = await snapshot(id);
      const patch = (body: object, key: string) => request(app.getHttpServer()).patch(path)
        .set('Authorization', prefix ? 'Bearer public' : 'Bearer writer').set('Idempotency-Key', `strict-${label}-${key}`)
        .send(body);
      await patch({}, 'empty').expect(400).expect(({ body }) => {
        expect(body.code).toBe('RFQ_PATCH_EMPTY');
      });
      for (const field of ['linkedSalesOrderNos', 'documentaryLink', 'misspelledNotes']) {
        await patch({ [field]: randomUUID() }, field).expect(400).expect(({ body }) => {
          expect(body).toMatchObject({ code: 'RFQ_PATCH_FIELD_UNSUPPORTED', field });
        });
        await patch({ notes: 'Must not save', responsibleUser: 'Must not hand off', [field]: {} }, field).expect(400);
      }
      await patch({ notes: 'Must not save', targetResponseAt: 'invalid date' }, 'invalid-date').expect(400);
      expect(await snapshot(id)).toEqual(before);

      const allowed = {
        dealerCompanyName: `Dealer ${label}`, endCustomerCompanyName: `End buyer ${label}`,
        responsibleUser: actor.displayName, assignedPurchaser: `Purchaser ${label}`,
        targetResponseAt: '2099-11-10T00:00:00.000Z', incotermCode: 'DAP', incotermPlace: 'Haifa',
        notes: `Note ${label}`, nextAction: `Review ${label}`,
      };
      await patch(allowed, 'invalid-date').expect(200).expect(({ body }) => {
        expect(body.rfq).toMatchObject(allowed);
      });
      const saved = await snapshot(id);
      expect(saved.row).toMatchObject({
        dealerCompanyName: allowed.dealerCompanyName, endCustomerCompanyName: allowed.endCustomerCompanyName,
        responsibleUserName: allowed.responsibleUser, assignedPurchaserName: allowed.assignedPurchaser,
        targetResponseAt: new Date(allowed.targetResponseAt), incotermCode: allowed.incotermCode, incotermPlace: allowed.incotermPlace,
        notes: allowed.notes, nextAction: allowed.nextAction,
      });
    }
  });

  it('rolls back the first RFQ write when PostgreSQL rejects the second quotation insert', async () => {
    const before = await snapshot(rfqIds[2]);
    // A real DB trigger injects failure after the RFQ UPDATE, inside the existing transaction.
    const trigger = `bug231_fail_${tenantId.replace(/-/g, '')}`;
    await prisma.$executeRawUnsafe(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW."tenantId" = '${tenantId}' AND NEW.notes = 'BUG231 injected failure'
      THEN RAISE EXCEPTION 'BUG231 second write failure'; END IF; RETURN NEW; END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER ${trigger} BEFORE INSERT ON sales_quotations
      FOR EACH ROW EXECUTE FUNCTION ${trigger}()`);
    try {
      await request(app.getHttpServer()).post('/quotations').set('Authorization', 'Bearer writer')
        .send({ ...quotationInput(rfqIds[2]), notes: 'BUG231 injected failure' }).expect(500);
      expect(await snapshot(rfqIds[2])).toEqual(before);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${trigger} ON sales_quotations`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${trigger}()`);
    }
  });

  it('preserves distinct associations, concurrent metadata/status writes, and a terminal transition', async () => {
    const input = quotationInput(rfqIds[3], true);
    const created = await Promise.all([1, 2].map(() => request(app.getHttpServer()).post('/quotations')
      .set('Authorization', 'Bearer writer').send(input).expect(201)));
    const ids = created.map((response) => response.body.quotation.id);
    expect(new Set(ids).size).toBe(2);
    let state = await snapshot(rfqIds[3]);
    expect((state.row.linkedQuotationsJson as unknown as LinkedQuotationSummary[]).map((item) => item.id).sort()).toEqual(ids.sort());
    expect(state.cache.linkedQuotations).toEqual(state.row.linkedQuotationsJson);
    const [linked] = await Promise.all([
      request(app.getHttpServer()).post('/quotations').set('Authorization', 'Bearer writer')
        .send(input).expect(201),
      request(app.getHttpServer()).patch(`/rfqs/${rfqIds[3]}`).set('Authorization', 'Bearer writer')
        .send({ dealerCompanyName: ' Concurrent dealer ', endCustomerCompanyName: ' Concurrent end ' }).expect(200),
      request(app.getHttpServer()).patch(`/rfqs/${rfqIds[3]}/status`).set('Authorization', 'Bearer writer')
        .send({ status: 'under_review' }).expect(200),
    ]);
    state = await snapshot(rfqIds[3]);
    expect(state.row).toMatchObject({ dealerCompanyName: 'Concurrent dealer', endCustomerCompanyName: 'Concurrent end' });
    expect((state.row.linkedQuotationsJson as unknown as LinkedQuotationSummary[]).map((item) => item.id).sort())
      .toEqual([...ids, linked.body.quotation.id].sort());
    expect(state.cache.linkedQuotations).toEqual(state.row.linkedQuotationsJson);
    expect(state.cache.timeline).toEqual(state.row.timelineJson);
    const [terminal, association] = await Promise.all([
      request(app.getHttpServer()).patch(`/rfqs/${rfqIds[4]}/status`)
        .set('Authorization', 'Bearer writer').send({ status: 'closed' }),
      request(app.getHttpServer()).post('/quotations').set('Authorization', 'Bearer writer')
        .send(quotationInput(rfqIds[4], true)),
    ]);
    expect(terminal.status).toBe(200);
    expect([201, 409]).toContain(association.status);
    state = await snapshot(rfqIds[4]);
    expect(state.row.status).toBe('closed'); expect(state.cache.rfq.status).toBe('closed');
    const terminalLinks = state.row.linkedQuotationsJson as unknown as LinkedQuotationSummary[];
    expect(terminalLinks).toHaveLength(association.status === 201 ? 1 : 0);
    const before = await snapshot(rfqIds[4]);
    await request(app.getHttpServer()).post('/quotations').set('Authorization', 'Bearer writer')
      .send(quotationInput(rfqIds[4], true)).expect(409);
    expect(await snapshot(rfqIds[4])).toEqual(before);
  });

  it('retains names/clear/omit semantics, links, notes and intersected filters from a cold app', async () => {
    await request(app.getHttpServer()).patch(`/api/v1/rfqs/${rfqIds[0]}`)
      .set('Authorization', 'Bearer public').set('Idempotency-Key', 'metadata-public')
      .send({ dealerCompanyName: ' Saved dealer ', endCustomerCompanyName: ' Saved end ' }).expect(200);
    await request(app.getHttpServer()).patch(`/rfqs/${rfqIds[0]}`).set('Authorization', 'Bearer writer')
      .send({ endCustomerCompanyName: '   ' }).expect(200);
    await request(app.getHttpServer()).patch(`/rfqs/${rfqIds[0]}`).set('Authorization', 'Bearer writer')
      .send({ notes: 'Operator retained metadata' }).expect(200);
    await drainWrites(); await app.close(); await base.$disconnect();
    base = new PrismaService(tenantContext); prisma = wrapPrismaServiceWithTenantGuard(base);
    await prisma.connectIfConfigured(); app = await createApp();
    const detail = await request(app.getHttpServer()).get(`/rfqs/${rfqIds[0]}`)
      .set('Authorization', 'Bearer reader').expect(200);
    expect(detail.body.rfq).toMatchObject({ dealerCompanyName: 'Saved dealer', endCustomerCompanyName: null });
    expect(detail.body.linkedQuotations.map((item: { id: string }) => item.id)).toEqual([manualId]);
    for (const prefix of ['', '/api/v1']) {
      const list = await request(app.getHttpServer()).get(`${prefix}/quotations`)
        .query({ linkedRfqId: rfqIds[0], companyId, status: 'draft', q: '  NOTES NEEDLE ', limit: 1, offset: 0 })
        .set('Authorization', 'Bearer reader').expect(200);
      expect(list.body.items.map((item: { id: string }) => item.id)).toEqual([manualId]); expect(list.body.total).toBe(1);
      const byNumber = await request(app.getHttpServer()).get(`${prefix}/quotations`)
        .query({ q: list.body.items[0].quotationNo }).set('Authorization', 'Bearer reader').expect(200);
      expect(byNumber.body.items.map((item: { id: string }) => item.id)).toEqual([manualId]);
      const foreign = await request(app.getHttpServer()).get(`${prefix}/quotations`)
        .query({ linkedRfqId: foreignRfqId }).set('Authorization', 'Bearer reader').expect(200);
      expect(foreign.body.items).toEqual([]);
      await request(app.getHttpServer()).get(`${prefix}/quotations?linkedRfqId=`)
        .set('Authorization', 'Bearer reader').expect(400);
      await request(app.getHttpServer()).get(`${prefix}/quotations?linkedRfqId=a&linkedRfqId=b`)
        .set('Authorization', 'Bearer reader').expect(400);
    }
  });

  it('uses canonical guarded supplier selections and attachment upload/list/recovery with synthetic data', async () => {
    const rfqId = rfqIds[5];
    const route = `/procurement/rfqs/${rfqId}`;
    await request(app.getHttpServer()).get(`${route}/eligible-suppliers`).expect(401);
    await request(app.getHttpServer()).get(`${route}/eligible-suppliers`)
      .set('Authorization', 'Bearer reader').expect(403);
    await request(app.getHttpServer()).get(`${route}/eligible-suppliers`)
      .set('Authorization', 'Bearer other').expect(404);
    const eligible = await request(app.getHttpServer()).get(`${route}/eligible-suppliers`)
      .set('Authorization', 'Bearer writer').expect(200);
    expect(eligible.body).toMatchObject({ rfqId, readiness: 'ready', activeCycle: null });
    const selection = { selections: [{ supplierCompanyId: supplierId,
      rfqLineIds: eligible.body.lines.map((line: { rfqLineId: string }) => line.rfqLineId) }] };
    await request(app.getHttpServer()).post(`${route}/inquiries`).set('Authorization', 'Bearer reader')
      .set('Idempotency-Key', 'supplier-fixture').send(selection).expect(403);
    const inquiries = await request(app.getHttpServer()).post(`${route}/inquiries`)
      .set('Authorization', 'Bearer writer').set('Idempotency-Key', 'supplier-fixture').send(selection).expect(201);
    expect(inquiries.body.inquiries).toHaveLength(1);
    expect(inquiries.body.inquiries[0]).toMatchObject({ supplierCompanyId: supplierId, status: 'draft', linesCount: 1 });
    await scoped(async () => {
      const row = await prisma.procSupplierInquiry.findFirstOrThrow({ where: { sourceRfqId: rfqId } });
      expect(row).toMatchObject({ status: 'draft', deliveryState: 'not_sent' });
      expect(await prisma.procDemandAward.count()).toBe(0);
    });
    const uploadKey = 'attachment-fixture';
    await request(app.getHttpServer()).post('/attachments/upload').set('Authorization', 'Bearer reader')
      .field('entityType', 'rfq').field('entityId', rfqId)
      .attach('file', Buffer.from('synthetic evidence'), { filename: 'synthetic.txt', contentType: 'text/plain' }).expect(403);
    const upload = await request(app.getHttpServer()).post('/attachments/upload')
      .set('Authorization', 'Bearer writer').set('Idempotency-Key', uploadKey)
      .field('entityType', 'rfq').field('entityId', rfqId)
      .attach('file', Buffer.from('synthetic evidence'), { filename: 'synthetic.txt', contentType: 'text/plain' }).expect(201);
    const listed = await request(app.getHttpServer()).get(`/attachments/entity/rfq/${rfqId}`)
      .set('Authorization', 'Bearer reader').expect(200);
    expect(listed.body.items.map((item: { id: string }) => item.id)).toEqual([upload.body.id]);
    expect(listed.body).not.toHaveProperty('uploadResult');
    const recovered = await request(app.getHttpServer()).get(`/attachments/entity/rfq/${rfqId}`)
      .set('Authorization', 'Bearer writer').set('Idempotency-Key', uploadKey).expect(200);
    expect(recovered.body.uploadResult.id).toBe(upload.body.id); expect(recovered.body).not.toHaveProperty('items');
    await request(app.getHttpServer()).get(`/attachments/${upload.body.id}`)
      .set('Authorization', 'Bearer reader').expect(200);
    await request(app.getHttpServer()).get(`/attachments/entity/rfq/${rfqId}`).expect(401);
    await request(app.getHttpServer()).get(`/attachments/entity/rfq/${rfqId}`)
      .set('Authorization', 'Bearer other').expect(404);
    const quoteList = await request(app.getHttpServer()).get(`/attachments/entity/quotation/${publicId}`)
      .set('Authorization', 'Bearer reader').expect(200);
    expect(quoteList.body.items).toEqual([]);
  });
  it.each([
    ['internal', '', 'writer'], ['public', '/api/v1', 'public'],
  ])('BUG-232 %s rejects supplied lines atomically through actual HTTP/PostgreSQL', async (_surface, prefix, token) => {
    const rfqId = rfqIds[2];
    const route = `${prefix}/rfqs/${rfqId}`;
    const initial = await snapshot(rfqId);
    const replacement = [{ id: initial.lines[0].id, requestedText: 'Changed saved part', quantity: 7, uom: 'kg' }];
    for (const [index, lines] of [replacement, [], null, 'replacement', {}, 42, false].entries()) {
      const before = await snapshot(rfqId);
      const key = `bug232-${_surface}-${index}`;
      const idempotencyBefore = await scoped(async () => await prisma.apiIdempotencyKey.findMany({ orderBy: { id: 'asc' } }));
      const body = { lines, notes: 'Must not save', responsibleUser: 'Must not hand off' };
      // A rejected reservation must be cleaned up: same-key retry reaches validation again.
      for (let attempt = 0; attempt < (prefix ? 2 : 1); attempt++) {
        const rejected = await request(app.getHttpServer()).patch(route)
          .set('Authorization', `Bearer ${token}`).set('Idempotency-Key', key).send(body).expect(400);
        expect(rejected.body).toMatchObject({
          code: 'RFQ_PATCH_FIELD_UNSUPPORTED', field: 'lines',
          message: expect.stringMatching(/saved.*line.*unsupported/i),
          recovery: {
            message: expect.stringMatching(/notes.*nextAction.*annotation.*genuinely new.*expectedLineCount.*Idempotency-Key/i),
            routes: [{ method: 'POST', path: `/rfqs/${rfqId}/lines` }],
          },
        });
        expect(await snapshot(rfqId)).toEqual(before);
        expect(await scoped(async () => await prisma.apiIdempotencyKey.findMany({ orderBy: { id: 'asc' } })))
          .toEqual(idempotencyBefore);
      }
    }
  });

  it.each([
    ['internal', '', 'writer', 'reader'], ['public', '/api/v1', 'public', 'public-reader'],
  ])('BUG-232 %s retains guard and entity boundaries for line PATCH', async (_surface, prefix, writer, reader) => {
    const before = await snapshot(rfqIds[2]);
    const route = `${prefix}/rfqs/${rfqIds[2]}`;
    await request(app.getHttpServer()).patch(route).send({ lines: [] }).expect(401);
    await request(app.getHttpServer()).patch(route).set('Authorization', `Bearer ${reader}`)
      .set('Idempotency-Key', `bug232-forbidden-${_surface}`).send({ lines: [] }).expect(403);
    for (const id of [foreignRfqId, randomUUID()]) {
      const target = `${prefix}/rfqs/${id}`;
      await request(app.getHttpServer()).patch(target).set('Authorization', `Bearer ${writer}`)
        .set('Idempotency-Key', `bug232-missing-header-${id}`).send({ notes: 'Must not save' }).expect(404);
      const rejected = await request(app.getHttpServer()).patch(target).set('Authorization', `Bearer ${writer}`)
        .set('Idempotency-Key', `bug232-missing-lines-${id}`).send({ lines: [] }).expect(400);
      expect(rejected.body).toMatchObject({ code: 'RFQ_PATCH_FIELD_UNSUPPORTED', field: 'lines' });
    }
    expect(await snapshot(rfqIds[2])).toEqual(before);
  });

  it('BUG-232 preserves completed public line-PATCH replay while fresh keys reject and failed keys remain usable', async () => {
    const rfqId = rfqIds[2];
    const route = `/api/v1/rfqs/${rfqId}`;
    const before = await snapshot(rfqId);
    const legacyBody = { lines: [{ id: before.lines[0].id, requestedText: 'Historical ignored input', quantity: 9, uom: 'kg' }] };
    const legacyResponse = JSON.parse(JSON.stringify(before.cache));
    // Seed a completed pre-fix operation via the real PostgreSQL idempotency service.
    // This models a stored HTTP 200; new validation must not replace its replay.
    await scoped(async () => await new IdempotencyService(prisma).run({ tenantId, userId: actor.id,
      key: 'bug232-completed', method: 'PATCH', path: route, requestBody: legacyBody },
    async () => legacyResponse));
    const completed = await scoped(async () => await prisma.apiIdempotencyKey.findMany({ orderBy: { id: 'asc' } }));
    const replay = await request(app.getHttpServer()).patch(route).set('Authorization', 'Bearer public')
      .set('Idempotency-Key', 'bug232-completed').send(legacyBody).expect(200);
    expect(replay.body).toEqual({ ...legacyResponse, idempotentReplay: true });
    await request(app.getHttpServer()).patch(route).set('Authorization', 'Bearer public')
      .set('Idempotency-Key', 'bug232-failed-retry').send(legacyBody).expect(400);
    expect(await snapshot(rfqId)).toEqual(before);
    expect(await scoped(async () => await prisma.apiIdempotencyKey.findMany({ orderBy: { id: 'asc' } }))).toEqual(completed);
    const supported = await request(app.getHttpServer()).patch(route).set('Authorization', 'Bearer public')
      .set('Idempotency-Key', 'bug232-failed-retry')
      .send({ notes: 'Annotation only', nextAction: 'Review saved line separately' }).expect(200);
    expect(supported.body.rfq).toMatchObject({ notes: 'Annotation only', nextAction: 'Review saved line separately' });
    const after = await snapshot(rfqId);
    expect(after.lines).toEqual(before.lines);
    expect(after.tasks).toEqual(before.tasks);
    expect(after.quotations).toEqual(before.quotations);
    expect(after.supplierInquiries).toEqual(before.supplierInquiries);
    expect(after.supplierOffers).toEqual(before.supplierOffers);
    expect(after.purchaseOrders).toEqual(before.purchaseOrders);
    expect(after.salesOrders).toEqual(before.salesOrders);
  });

  it('corrects one RFQ customer through public HTTP, with current authority and one shared native receipt', async () => {
    const rfqId = rfqIds[5];
    const taxId = '0004251';
    await scoped(() => prisma.crmCompany.update({ where: { id: supplierId }, data: { taxId } }));
    const path = `/api/v1/rfqs/${rfqId}/participant-correction`;
    const preview = await request(app.getHttpServer()).get(path + '/impact').set('Authorization', 'Bearer public').expect(200);
    expect(preview.body).toMatchObject({ salesOrders: { status: 'permission_required' }, quotations: { status: 'available' } });
    const body = { role: 'endCustomer', companyId: supplierId, taxId, reason: 'Confirmed on the original customer request', expectedVersion: preview.body.participantsVersion };
    const key = randomUUID();
    const patch = (endpoint: string, token: string, data = body) => request(app.getHttpServer()).patch(endpoint)
      .set('Authorization', `Bearer ${token}`).set('Idempotency-Key', key).send(data);
    await request(app.getHttpServer()).get(path + '/impact').expect(401);
    for (const token of ['public-reader', 'public-service', 'write-only']) {
      await request(app.getHttpServer()).get(path + '/impact').set('Authorization', `Bearer ${token}`).expect(403);
      await patch(path, token).expect(403);
    }
    await patch(path, 'other').expect(404);
    await patch(path, 'public', { ...body, taxId: '4251' }).expect(404);
    const first = await patch(path, 'public').expect(200);
    expect(first.body.rfq).toMatchObject({ requesterCompanyId: companyId, endCustomerCompanyId: supplierId, participantsVersion: body.expectedVersion + 1 });
    await patch(`/rfqs/${rfqId}/participant-correction`, 'writer').expect(200);
    await patch(path, 'public', { ...body, reason: 'Different command' }).expect(409);
    expect(await scoped(() => prisma.authAuditEvent.count({ where: { tenantId, entityId: rfqId, action: 'rfq.participant_corrected' } }))).toBe(1);
  });

  it('preserves absent quantities through public RFQ intake, persisted rows and subsequent reads', async () => {
    const http = request(app.getHttpServer());
    const intake = await http.post('/api/v1/rfqs').set('Authorization', 'Bearer public').set('Idempotency-Key', randomUUID())
      .send({ requesterCompanyId: companyId, lines: [{ requestedText: 'Pending count' }, { requestedText: 'Confirmed count', quantity: 4 }] })
      .expect(200);
    const rfqId = intake.body.rfq.id;
    expect(intake.body.lines).toMatchObject([{ quantity: null }, { quantity: 4 }]);
    const saved = await scoped(() => prisma.salesRfqLine.findMany({ where: { rfqId }, orderBy: { lineNo: 'asc' } }));
    expect(saved.map(line => line.quantity?.toFixed() ?? null)).toEqual([null, '4']);
    const read = await http.get(`/api/v1/rfqs/${rfqId}`).set('Authorization', 'Bearer public').expect(200);
    expect(read.body.lines).toMatchObject([{ quantity: null }, { quantity: 4 }]);
  });

  it('round-trips unknown and known quantities through the public quotation draft and blocks approval', async () => {
    const http = request(app.getHttpServer());
    const input = { requesterCompanyId: companyId, requesterCompanyName: 'Synthetic customer', currencyCode: 'ILS',
      lines: [{ requestedText: 'Unit price requested', unitPrice: 12 }, { requestedText: 'Known demand', quantity: 2, unitPrice: 7 }] };
    const created = await http.post('/api/v1/quotations').set('Authorization', 'Bearer public')
      .set('Idempotency-Key', randomUUID()).send(input).expect(201);
    const path = `/api/v1/quotations/${created.body.quotation.id}`;
    const saved = await http.get(path).set('Authorization', 'Bearer public').expect(200);
    const revision = saved.body.currentRevision;
    expect(revision.lines).toMatchObject([{ quantity: null, lineTotal: '' }, { quantity: 2 }]);
    expect(revision.totalAmount).toBe('');
    expect(await scoped(() => prisma.salesQuotation.findFirstOrThrow({ where: { tenantId, id: created.body.quotation.id }, select: { revisionsJson: true } })))
      .toMatchObject({ revisionsJson: [{ lines: [{ quantity: null, lineTotal: '' }, { quantity: 2 }] }] });
    await http.post(path + '/request-approval').set('Authorization', 'Bearer public').set('Idempotency-Key', randomUUID())
      .send({ revisionId: revision.revisionId, revisionNo: revision.revisionNo, revisionSnapshotHash: saved.body.currentRevisionSnapshotHash })
      .expect(409).expect(({ body }) => expect(body.code).toBe('QUOTATION_QUANTITY_REQUIRED'));
  });

});

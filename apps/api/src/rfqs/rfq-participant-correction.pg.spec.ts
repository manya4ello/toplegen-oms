import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { AttachmentsService } from '../attachments/attachments.service';
import { AuthGuard } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { IdempotencyService, stableStringify } from '../common/idempotency.service';
import { RequestContextService } from '../common/request-context.service';
import { TenantContextService } from '../common/tenant-context.service';
import { TenantInjectionMiddleware } from '../common/tenant-injection.middleware';
import { DatabaseModule } from '../database/database.module';
import { PrismaService } from '../database/prisma.service';
import { PortalService } from '../portal/portal.service';
import type { PortalPrincipal } from '../portal/portal-auth.service';
import { QuotationsService } from '../quotations/quotations.service';
import type { QuotationRevision } from '../quotations/quotations.types';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { AuditService } from '../users/audit.service';
import { VatService } from '../vat/vat.service';
import { RfqsController } from './rfqs.controller';
import { RfqsService } from './rfqs.service';

const database = process.env.TEST_POSTGRES_URL;
const describePg = database ? describe : describe.skip;

@Global()
@Module({ providers: [TenantContextService, RequestContextService], exports: [TenantContextService, RequestContextService] })
class RfqCorrectionContextModule {}

jest.setTimeout(60_000);
describePg('RFQ participant correction PostgreSQL contract', () => {
  const tenantId = randomUUID(), foreignTenantId = randomUUID();
  const staffId = randomUUID(), restrictedId = randomUUID();
  const original = randomUUID(), replacement = randomUUID(), second = randomUUID(), hidden = randomUUID(), foreignCard = randomUUID(), dealer = randomUUID();
  const permissions: PermissionCode[] = ['rfq.read', 'rfq.write', 'companies.read', 'quotation.read', 'sales_order.read'];
  const previousEnv = { DATABASE_URL: process.env.DATABASE_URL, DATABASE_AUTO_CONNECT: process.env.DATABASE_AUTO_CONNECT,
    TENANT_GUARD_GLOBAL: process.env.TENANT_GUARD_GLOBAL, AUTH_SESSION_SECRET: process.env.AUTH_SESSION_SECRET, DATABASE_BASELINE_SEED: process.env.DATABASE_BASELINE_SEED, UPLOADS_DIR: process.env.UPLOADS_DIR };
  let db: PrismaService;
  let app: INestApplication;
  let context: TenantContextService;
  let staffToken: string, restrictedToken: string, onlyRfqToken: string, foreignToken: string, writeOnlyToken: string;
  let portal: PortalService;
  let quotes: QuotationsService;
  let orders: SalesOrdersService;
  let attachments: AttachmentsService;
  let uploadsDir: string;
  const actor: AuthUser = { id: staffId, tenantId, login: 'synthetic-staff@example.test', displayName: 'Synthetic RFQ staff', roles: [], permissions };

  beforeAll(async () => {
    process.env.DATABASE_URL = database;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    process.env.DATABASE_BASELINE_SEED = 'false';
    uploadsDir = mkdtempSync(join(tmpdir(), 'rfq-correction-proof-'));
    process.env.UPLOADS_DIR = uploadsDir;
    process.env.TENANT_GUARD_GLOBAL = 'true';
    process.env.AUTH_SESSION_SECRET = randomBytes(32).toString('hex');
    const profile = new DeploymentProfileService({ NODE_ENV: 'test', DEPLOYMENT_PROFILE: 'legacy_saas' });
    const testing = await Test.createTestingModule({
      imports: [RfqCorrectionContextModule, DatabaseModule],
      controllers: [RfqsController],
      providers: [AuthGuard, PermissionsGuard, AuditService, IdempotencyService, {
        provide: AuthService, inject: [PrismaService, AuditService, TenantContextService],
        useFactory: (prisma: PrismaService, audit: AuditService, tenant: TenantContextService) =>
          new AuthService(prisma, audit, {} as never, tenant, {} as never, {} as never, undefined, profile),
      }, {
        provide: RfqsService, inject: [PrismaService, AuditService, TenantContextService],
        useFactory: (prisma: PrismaService, audit: AuditService, tenant: TenantContextService) =>
          new RfqsService({} as never, prisma, audit, { createAlert: jest.fn() } as never, tenant, {} as never),
      }],
    }).compile();
    db = testing.get(PrismaService);
    context = testing.get(TenantContextService);
    const requestContext = testing.get(RequestContextService);
    const auth = testing.get(AuthService);
    const rfqs = testing.get(RfqsService);
    const audit = testing.get(AuditService);
    await db.connectIfConfigured();

    for (const id of [tenantId, foreignTenantId]) {
      await db.tenant.create({ data: { id, slug: id, name: 'Synthetic correction tenant', isTestTenant: true, trialEndsAt: new Date('2036-01-01') } });
    }
    async function pat(id: string, organization: string, grants: PermissionCode[], restricted = false) {
      const code = `correction_${id}`;
      const secret = 'tpl_pat_' + randomUUID().replaceAll('-', '');
      await db.authRole.create({ data: { tenantId: organization, code, displayName: 'Synthetic RFQ permissions', description: 'Test role',
        isSystem: false, permissionsJson: grants } });
      await db.authUser.create({ data: { id, tenantId: organization, login: `rfq-${id}@example.test`, displayName: actor.displayName,
        principalType: 'human', rolesJson: restricted ? [code, 'sales_manager'] : [code], permissionsJson: grants } });
      await db.apiToken.create({ data: { tenantId: organization, userId: id, name: 'Synthetic RFQ PAT', prefix: secret.slice(0, 16),
        expiresAt: new Date(Date.now() + 3600_000), tokenHash: createHash('sha256').update(secret).digest('hex') } });
      return secret;
    }
    staffToken = await pat(staffId, tenantId, permissions);
    restrictedToken = await pat(restrictedId, tenantId, permissions, true);
    onlyRfqToken = await pat(randomUUID(), tenantId, ['rfq.read', 'companies.read']);
    foreignToken = await pat(randomUUID(), foreignTenantId, permissions);
    writeOnlyToken = await pat(randomUUID(), tenantId, ['rfq.write', 'companies.read']);
    for (const [id, name, taxId, managerUserId, organization] of [
      [original, 'Synthetic Original Buyer', 'TAX-OLD', restrictedId, tenantId],
      [replacement, 'Synthetic Replacement Buyer', 'TAX-NEW', restrictedId, tenantId],
      [second, 'Synthetic Second Buyer', 'TAX-NEW', restrictedId, tenantId],
      [hidden, 'Synthetic Hidden Buyer', 'TAX-NEW', null, tenantId],
      [foreignCard, 'Synthetic Foreign Buyer', 'TAX-NEW', null, foreignTenantId],
      [dealer, 'Synthetic Dealer', 'TAX-DEALER', restrictedId, tenantId],
    ] as const) await db.crmCompany.create({ data: { id, tenantId: organization, taxId, displayName: name, legalName: name, managerUserId } });

    quotes = new QuotationsService(rfqs, db, {} as never, audit,
      { getMinimumMarginPct: () => 10 } as never, {} as never, context, {} as never,
      {} as never, new VatService(db, context));
    orders = new SalesOrdersService(db, quotes, audit, {} as never, {} as never, context, {} as never, {} as never);
    attachments = new AttachmentsService(db, audit, context);
    portal = new PortalService(db, {} as never, quotes, attachments, context, {} as never);
    app = testing.createNestApplication();
    const middleware = new TenantInjectionMiddleware(auth, context, db, profile);
    app.use((req: never, res: never, next: never) => requestContext.run({ requestId: randomUUID() }, () => middleware.use(req, res, next)));
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
    else await db?.$disconnect();
    if (uploadsDir) rmSync(uploadsDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  const path = (id: string) => `/rfqs/${id}/participant-correction`;
  const impact = (id: string, token = staffToken) => request(app.getHttpServer()).get(`${path(id)}/impact`).auth(token, { type: 'bearer' });
  const patch = (id: string, body: object, key = randomUUID(), token = staffToken) =>
    request(app.getHttpServer()).patch(path(id)).auth(token, { type: 'bearer' }).set('Idempotency-Key', key).send(body);
  const body = (role: 'requester' | 'endCustomer', expectedVersion: number, companyId = replacement, taxId = 'TAX-NEW') =>
    ({ role, expectedVersion, companyId, taxId, reason: 'Original purchase correspondence was reconciled' });
  const portalPrincipal = (companyId: string) => ({ portalUserId: randomUUID(), companyId, activeTenantId: tenantId,
    companyName: 'Synthetic portal company', allTenantIds: [tenantId], canPlaceOrders: true, email: 'buyer@example.test', name: 'Synthetic buyer', lang: 'en' }) as PortalPrincipal;
  async function makeRfq(status = 'new', requesterCompanyId: string | null = original, participants = false) {
    const old = { companyId: original, name: 'Synthetic Original Buyer' };
    const separate = { companyId: dealer, name: 'Synthetic Dealer' };
    return db.salesRfq.create({ data: {
      tenantId, rfqNo: `RFQ-SYN-${randomUUID().slice(0, 8)}`, status,
      requesterCompanyId, requesterCompanyName: requesterCompanyId ? old.name : 'Unbound requester',
      requesterContactName: requesterCompanyId ? 'Former contact' : null,
      endCustomerCompanyName: 'Literal unknown end customer', dealerCompanyId: dealer, dealerCompanyName: separate.name,
      receivedAt: new Date(), responsibleUserName: actor.displayName, timelineJson: [],
      lines: { create: [{ requestedText: 'Synthetic old line', lineNo: 1, quantity: 2, uomCode: 'pcs' }] },
      ...(participants ? { participantsJson: { schemaVersion: 1, scheme: 'customer_quote_dealer_order',
        dealer: separate, endCustomer: old, quoteRecipient: old, buyerPayer: separate, shipTo: old, pricingParty: separate } } : {}),
    } });
  }
  async function quote(rfq: Awaited<ReturnType<typeof makeRfq>>, status: 'draft' | 'sent', companyId: string, legacy: boolean) {
    const id = randomUUID();
    const revision: QuotationRevision = { revisionId: `${id}-1`, revisionNo: 1, status, createdAt: new Date().toISOString(),
      sentAt: status === 'sent' ? new Date().toISOString() : null, currencyCode: 'ILS', exchangeRateAtQuote: '1', validUntil: '2031-03-01',
      incoterm: '', paymentTerms: '', totalAmount: 'ILS 25', subtotal: 'ILS 25',
      vat: { basis: 'domestic', ruleId: null, label: 'VAT', ratePct: 0, resolvedAt: '2026-11-01' }, lines: [] };
    return db.salesQuotation.create({ data: { id, tenantId, quotationNo: `QT-SYN-${id.slice(0, 8)}`, status,
      linkedRfqId: legacy ? null : rfq.id, linkedRfqNo: rfq.rfqNo, requesterCompanyId: companyId, requesterCompanyName: 'Original stored quote buyer',
      responsibleUserName: actor.displayName, currencyCode: 'ILS', totalAmount: 'ILS 25', validUntil: revision.validUntil,
      currentRevisionNo: 1, revisionsJson: [revision] as unknown as Prisma.InputJsonValue, timelineJson: [], documentStatusLegal: status } });
  }
  async function order(quotation: Awaited<ReturnType<typeof quote>>, companyId: string, issued: boolean) {
    return db.salesOrder.create({ data: { tenantId, companyId, orderNo: `SO-SYN-${randomUUID().slice(0, 8)}`, status: issued ? 'confirmed' : 'draft',
      customerCompanyName: 'Original stored order buyer', responsibleUserName: actor.displayName,
      totalAmount: 'ILS 25', currencyCode: 'ILS', promisedDate: '', linkedQuotationNo: quotation.quotationNo,
      linkedQuotationId: issued ? quotation.id : null, linkedRfqNo: '', paymentTerms: '', incoterm: '', balanceSummary: '', nextAction: '',
      documentStatusLegal: issued ? 'issued' : 'draft', linesJson: [], fulfillmentJson: {}, linkedQuotationJson: {},
      linkedShipmentsJson: [], timelineJson: [],
    } });
  }

  it('corrects exactly one role on a converted RFQ and preserves the commercial and issued snapshots across live reads', async () => {
    const rfq = await makeRfq('converted', original, true);
    const sent = await quote(rfq, 'sent', original, true);
    const draft = await quote(rfq, 'draft', original, false);
    await quote(rfq, 'sent', hidden, false);
    const reopened = await quote(rfq, 'sent', original, false);
    const previous = (reopened.revisionsJson as Prisma.JsonArray)[0] as Prisma.JsonObject;
    await db.salesQuotation.update({ where: { id: reopened.id }, data: { status: 'partially_revised', documentStatusLegal: 'draft',
      currentRevisionNo: 2, revisionsJson: [previous, { ...previous, revisionId: `${reopened.id}-2`, revisionNo: 2, status: 'draft', sentAt: null }] } });
    const opened = await order(sent, original, true);
    await order(draft, original, false);
    await order(sent, hidden, true);
    await impact(rfq.id, restrictedToken).expect(200).expect(({ body: preview }) => expect(preview).toMatchObject({
      participantsVersion: 0, routingSnapshotUnchanged: true, portalRequesterEffect: 'hide_live_rfq',
      quotations: { draft: 1, issued: 2 }, salesOrders: { draft: 1, issued: 1 },
    }));
    await impact(rfq.id, onlyRfqToken).expect(200).expect(({ body: preview }) => expect(preview).toMatchObject({
      quotations: { status: 'permission_required' }, salesOrders: { status: 'permission_required' },
    }));
    const command = body('requester', 0);
    const key = randomUUID();
    const first = await patch(rfq.id, command, key).expect(200);
    expect(first.body.rfq).toMatchObject({ requesterCompanyId: replacement, requesterCompanyName: 'Synthetic Replacement Buyer',
      requesterContactName: null, endCustomerCompanyId: null, participantsVersion: 1, participants: rfq.participantsJson });
    await patch(rfq.id, command, key).expect(200);
    await patch(rfq.id, { ...command, reason: 'Different reason' }, key).expect(409);
    await patch(rfq.id, body('endCustomer', 1, second)).expect(200).expect(({ body: result }) => expect(result.rfq).toMatchObject({
      requesterCompanyId: replacement, endCustomerCompanyId: second, endCustomerCompanyName: 'Synthetic Second Buyer', participantsVersion: 2,
      participants: rfq.participantsJson,
    }));
    const persisted = await db.salesRfq.findUniqueOrThrow({ where: { id: rfq.id } });
    expect(persisted).toMatchObject({ dealerCompanyId: dealer, portalRequesterBindingJson: { companyId: original }, participantsVersion: 2 });
    expect(persisted.timelineJson).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'RFQ requester company corrected' }), expect.objectContaining({ label: 'RFQ end-customer company corrected' }),
    ]));
    const events = await db.authAuditEvent.findMany({ where: { tenantId, entityId: rfq.id, action: 'rfq.participant_corrected' } });
    expect(events).toHaveLength(2);
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ actorUserId: staffId,
      detailJson: expect.objectContaining({ role: 'requester', before: { id: original, name: 'Synthetic Original Buyer' },
        after: { id: replacement, name: 'Synthetic Replacement Buyer' }, reason: command.reason }),
    })]));
    const [storedQuote, storedOrder] = await Promise.all([
      db.salesQuotation.findUniqueOrThrow({ where: { id: sent.id } }), db.salesOrder.findUniqueOrThrow({ where: { id: opened.id } }),
    ]);
    expect(storedQuote).toEqual(sent);
    expect(storedOrder).toEqual(opened);
    const visible = await context.run(tenantId, async () => ({
      quote: await quotes.getQuotationWorkspace(sent.id, actor),
      order: await orders.getSalesOrderWorkspace(opened.id, actor),
    }));
    expect(visible.quote.quotation).toMatchObject({ requesterCompanyId: original, requesterCompanyName: sent.requesterCompanyName });
    expect(visible.order.order).toMatchObject({ companyId: original, customerCompanyName: opened.customerCompanyName });
  });

  it('denies untrusted cards and concurrent stale writes and keeps legacy PATCH explicit', async () => {
    const rfq = await makeRfq();
    const command = body('endCustomer', 0);
    await request(app.getHttpServer()).get(`${path(rfq.id)}/impact`).expect(401);
    await patch(rfq.id, command, randomUUID(), onlyRfqToken).expect(403);
    await patch(rfq.id, command, randomUUID(), writeOnlyToken).expect(403);
    await patch(rfq.id, command, randomUUID(), foreignToken).expect(404);
    await patch(rfq.id, { ...command, companyId: foreignCard }).expect(404);
    await patch(rfq.id, { ...command, companyId: hidden }, randomUUID(), restrictedToken).expect(404);
    await patch(rfq.id, { ...command, taxId: 'tax-new' }).expect(404);
    await patch(rfq.id, { ...command, reason: '  ' }).expect(400);
    const pending = randomUUID();
    await db.apiIdempotencyKey.create({ data: { tenantId, userId: staffId,
      keyHash: createHash('sha256').update(pending).digest('hex'),
      requestHash: createHash('sha256').update(stableStringify(command)).digest('hex'),
      method: 'PATCH', path: path(rfq.id), statusCode: 0, responseJson: Prisma.JsonNull,
      expiresAt: new Date(Date.now() + 60000), leaseUntil: new Date(Date.now() + 60000),
    } });
    await patch(rfq.id, command, pending).expect(409).expect(({ body: response }) => expect(response).toMatchObject({
      code: 'IDEMPOTENCY_KEY_IN_PROGRESS', suggestedActions: ['retry_later_with_the_same_idempotency_key'],
    }));
    await request(app.getHttpServer()).patch(`/rfqs/${rfq.id}`).auth(staffToken, { type: 'bearer' }).set('Idempotency-Key', randomUUID())
      .send({ endCustomerCompanyId: replacement, notes: 'must not persist' }).expect(400).expect(({ body: rejection }) => {
        expect(rejection).toMatchObject({ code: 'RFQ_PATCH_FIELD_UNSUPPORTED', field: 'endCustomerCompanyId', recovery: {
          routes: expect.arrayContaining([{ method: 'PATCH', path: path(rfq.id) }]),
        } });
      });
    const results = await Promise.all([patch(rfq.id, command), patch(rfq.id, body('endCustomer', 0, second))]);
    expect(results.map(response => response.status).sort()).toEqual([200, 409]);
    expect(results.find(response => response.status === 409)?.body.code).toBe('RFQ_PARTICIPANT_VERSION_CHANGED');
    const correctedEndCustomer = results.find(response => response.status === 200)?.body.rfq.endCustomerCompanyId;
    await request(app.getHttpServer()).patch(`/rfqs/${rfq.id}/participants`).auth(staffToken, { type: 'bearer' }).set('Idempotency-Key', randomUUID())
      .send({ expectedVersion: 0, participants: {
        scheme: 'direct_customer', dealer, endCustomer: original, quoteRecipient: original,
        buyerPayer: original, shipTo: original, pricingParty: original,
      } }).expect(409).expect(({ body: rejection }) => expect(rejection.code).toBe('RFQ_PARTICIPANT_VERSION_CHANGED'));
    const saved = await db.salesRfq.findUniqueOrThrow({ where: { id: rfq.id } });
    expect(saved).toMatchObject({ requesterCompanyId: original, endCustomerCompanyId: correctedEndCustomer,
      participantsJson: rfq.participantsJson, notes: null, participantsVersion: 1, portalRequesterBindingJson: null });
    expect(await db.authAuditEvent.count({ where: { tenantId, entityId: rfq.id, action: 'rfq.participant_corrected' } })).toBe(1);
    await request(app.getHttpServer()).patch(`/rfqs/${rfq.id}`).auth(staffToken, { type: 'bearer' }).set('Idempotency-Key', randomUUID())
      .send({ endCustomerCompanyName: 'Incorrect replacement literal' }).expect(409);
  });

  it('fences live portal detail, lists, overview and attachments for both buyers without moving issued document rights', async () => {
    const rfq = await makeRfq();
    const sent = await quote(rfq, 'sent', original, false);
    const opened = await order(sent, original, true);
    const pdf = Buffer.from('%PDF-1.4\n%%EOF\n');
    const published = await db.docGeneratedDocument.create({ data: {
      tenantId, entityType: 'quotation', entityId: sent.id, documentType: 'quotation', language: 'en', title: 'Synthetic issued quotation',
      htmlContent: '<p>Original quotation</p>', sendStatus: 'sent', sentAt: new Date(), createdByLogin: actor.login,
      renderSnapshotJson: { counterpartyName: 'Original stored quote buyer', referenceNo: sent.quotationNo },
      sourceRevisionNo: 1, sourceRevisionId: `${sent.id}-1`, pdfContent: pdf, artifactSha256: createHash('sha256').update(pdf).digest('hex'), artifactSize: pdf.length,
    } });
    const oldBuyer = portalPrincipal(original), newBuyer = portalPrincipal(replacement);
    const file = { buffer: Buffer.from('fixture'), originalname: 'synthetic.txt', mimetype: 'text/plain', size: 7 } as Express.Multer.File;
    expect((await portal.getMyRfqs(oldBuyer)).items).toEqual(expect.arrayContaining([expect.objectContaining({ id: rfq.id })]));
    expect(await portal.getMyRfq(rfq.id, oldBuyer)).toMatchObject({ lines: [{ requestedText: 'Synthetic old line' }] });
    const issuedView = await portal.getMyQuotation(sent.id, oldBuyer);
    expect(issuedView).toMatchObject({ id: sent.id, currencyCode: 'ILS' });
    const originalUpload = await portal.uploadRfqAttachment(rfq.id, file, oldBuyer);
    expect(originalUpload.fileSize).toBe(7);
    await patch(rfq.id, body('endCustomer', 0)).expect(200);
    expect(await portal.getMyRfq(rfq.id, oldBuyer)).toMatchObject({ id: rfq.id });
    const oldOpenRfqs = (await portal.getMyOverview(oldBuyer)).summary.openRfqs;
    const newOpenRfqs = (await portal.getMyOverview(newBuyer)).summary.openRfqs;
    expect(oldOpenRfqs).toBeGreaterThan(0);
    await patch(rfq.id, body('requester', 1)).expect(200);
    for (const [buyer, expectedOpenRfqs] of [[oldBuyer, oldOpenRfqs - 1], [newBuyer, newOpenRfqs]] as const) {
      expect((await portal.getMyRfqs(buyer)).items).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: rfq.id })]));
      const overview = await portal.getMyOverview(buyer);
      expect(overview.summary.openRfqs).toBe(expectedOpenRfqs);
      expect(JSON.stringify(overview)).not.toContain(rfq.rfqNo);
      await expect(portal.getMyRfq(rfq.id, buyer)).rejects.toMatchObject({ status: 404 });
      await expect(portal.uploadRfqAttachment(rfq.id, file, buyer)).rejects.toMatchObject({ status: 404 });
      await expect(portal.getMyDocumentArtifact('rfq', rfq.id, buyer)).rejects.toMatchObject({ status: 400 });
    }
    const attachmentsForRfq = await db.attachment.findMany({ where: { tenantId, entityType: 'rfq', entityId: rfq.id } });
    expect(attachmentsForRfq.map(row => row.id)).toEqual([originalUpload.id]);
    expect(await portal.getMyQuotation(sent.id, oldBuyer)).toEqual(issuedView);
    expect(await portal.getMyQuotation(sent.id, newBuyer)).toBeNull();
    expect(await portal.getMyDocumentArtifact('generated_document', published.id, oldBuyer)).toEqual(pdf);
    await expect(portal.getMyDocumentArtifact('generated_document', published.id, newBuyer)).rejects.toMatchObject({ status: 404 });
    expect((await portal.getMyOrders(oldBuyer)).items).toEqual(expect.arrayContaining([expect.objectContaining({ id: opened.id })]));
    expect((await portal.getMyOrders(newBuyer)).items).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: opened.id })]));
    await patch(rfq.id, body('requester', 2, original, 'TAX-OLD')).expect(200);
    await expect(portal.getMyRfq(rfq.id, oldBuyer)).rejects.toMatchObject({ status: 404 });
    await impact(rfq.id).expect(200).expect(({ body: preview }) => expect(preview.portalRequesterEffect).toBe('live_rfq_hidden'));
    await expect(db.salesRfq.update({ where: { id: rfq.id }, data: { portalRequesterBindingJson: Prisma.DbNull } })).rejects.toThrow();
  });

  it('cleans up a staged portal upload when requester correction wins the persistence race', async () => {
    const rfq = await makeRfq();
    const originalStorage = (await db.tenant.findUniqueOrThrow({ where: { id: tenantId } })).storageUsedBytes;
    const persistence = attachments as unknown as { persistAttachmentAndReserveQuota: (...args: unknown[]) => Promise<void> };
    const actual = persistence.persistAttachmentAndReserveQuota.bind(persistence);
    let staged!: () => void;
    let resume!: () => void;
    const entered = new Promise<void>(resolve => { staged = resolve; });
    const proceed = new Promise<void>(resolve => { resume = resolve; });
    const interception = jest.spyOn(persistence, 'persistAttachmentAndReserveQuota').mockImplementationOnce(async (...args) => {
      staged();
      await proceed;
      return actual(...args);
    });
    const file = { buffer: Buffer.from('staged attachment'), originalname: 'racing.txt', mimetype: 'text/plain', size: 17 } as Express.Multer.File;
    const outcome = portal.uploadRfqAttachment(rfq.id, file, portalPrincipal(original)).then(data => ({ data }), error => ({ error }));
    const uploadPath = join(uploadsDir, 'attachments', tenantId, 'rfq', rfq.id);
    try {
      await Promise.race([entered, outcome.then(() => { throw new Error('Upload settled before durable reservation'); })]);
      expect(readdirSync(uploadPath)).toHaveLength(1);
      await patch(rfq.id, body('requester', 0)).expect(200);
    } finally {
      resume();
      interception.mockRestore();
    }
    expect(await outcome).toMatchObject({ error: { status: 404 } });
    expect(readdirSync(uploadPath)).toHaveLength(0);
    expect(await db.attachment.count({ where: { tenantId, entityType: 'rfq', entityId: rfq.id } })).toBe(0);
    expect((await db.tenant.findUniqueOrThrow({ where: { id: tenantId } })).storageUsedBytes).toBe(originalStorage);
  });

  it('does not grant ordinary portal access to a formerly unbound RFQ', async () => {
    const rfq = await makeRfq('new', null);
    await patch(rfq.id, body('requester', 0, replacement, '  TAX-NEW  ')).expect(200);
    await expect(portal.getMyRfq(rfq.id, portalPrincipal(replacement))).rejects.toMatchObject({ status: 404 });
    expect(await db.salesRfq.findUniqueOrThrow({ where: { id: rfq.id } })).toMatchObject({ portalRequesterBindingJson: { companyId: null } });
  });
});

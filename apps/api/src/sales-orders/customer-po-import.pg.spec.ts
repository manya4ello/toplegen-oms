import { Test } from '@nestjs/testing';
import http from 'supertest';
import type { Request, Response, NextFunction } from 'express';
import { RequestContextService } from '../common/request-context.service';
import { TenantInjectionMiddleware } from '../common/tenant-injection.middleware';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { AuthService } from '../auth/auth.service';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { DocumentGenerationService } from '../document-generation/document-generation.service';
import { DocumentGenerationController } from '../document-generation/document-generation.controller';
import { LogisticsMovementService } from '../logistics/logistics-movement.service';
import { LogisticsService } from '../logistics/logistics.service';
import { ShipmentWorkspaceBuilder } from '../logistics/shipment-workspace-builder.service';
import { CustomerPoBuyerController } from './customer-po-buyer.controller';
import { randomUUID, createHash } from 'node:crypto';
import fs = require('node:fs');
import * as os from 'node:os';
import * as path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { AuditService } from '../users/audit.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { ExternalIntakeService } from '../external-intake/external-intake.service';
import { SalesOrdersService } from './sales-orders.service';
import { directOrderLockKey } from './sales-order-direct-operation';
import { CustomerPoBuyerService } from './customer-po-buyer.service';
import { CustomerPoImportService } from './customer-po-import.service';
import { CustomerPoImportController } from './customer-po-import.controller';
import { SalesOrderDocumentaryLinksService } from './sales-order-documentary-links.service';
import { CompaniesService } from '../companies/companies.service';
import { ReportsService } from '../reports/reports.service';
import { PortalService } from '../portal/portal.service';
import type { AuthUser } from '../auth/auth.types';
import type {
  IntakeApplyRequest,
  IntakeMultipartSource,
  IntakeReceipt,
} from '../external-intake/external-intake.types';
import type {
  CustomerPoImportInput,
  CustomerPoImportPreview,
} from './customer-po-import.types';

jest.setTimeout(120_000);
const enabled = process.env.FEAT136_CUSTOMER_PO_PG_TESTS === 'true';
const describePg = enabled ? describe : describe.skip;

describePg('customer PO import on real PostgreSQL', () => {
  const tenantId = randomUUID();
  const foreignTenantId = randomUUID();
  const customerId = randomUUID();
  const productId = randomUUID();
  const foreignProductId = randomUUID();
  const foreignCustomerId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: `synthetic-${randomUUID()}`,
    displayName: 'Synthetic importer',
    roles: ['commercial_director'],
    permissions: ['sales_order.read', 'sales_order.manage'],
  };
  const otherActor: AuthUser = {
    ...actor,
    id: randomUUID(),
    login: `synthetic-other-${randomUUID()}`,
    displayName: 'Synthetic other',
  };
  const originalEnv = Object.fromEntries(
    [
      'DATABASE_URL',
      'DATABASE_AUTO_CONNECT',
      'DATABASE_BASELINE_SEED',
      'TENANT_GUARD_GLOBAL',
      'UPLOADS_DIR',
    ].map((key) => [key, process.env[key]]),
  );
  let prisma: PrismaService;
  let tenant: TenantContextService;
  let uploadsDir: string;
  let sales: SalesOrdersService;
  let attachments: AttachmentsService;
  let intake: ExternalIntakeService;
  let service: CustomerPoImportService;
  let buyers: CustomerPoBuyerService;
  const scoped = <T>(work: () => Promise<T>) => tenant.run(tenantId, work);
  const file = (
    text = 'Synthetic original',
    name = 'original.txt',
    mime = 'text/plain',
  ): Express.Multer.File => {
    const buffer = Buffer.from(text);
    return {
      originalname: name,
      mimetype: mime,
      size: buffer.length,
      buffer,
    } as Express.Multer.File;
  };
  const sources = (): IntakeMultipartSource[] => [
    { fileId: 'original', file: file() },
  ];
  const input = (uploads = sources()): CustomerPoImportInput => ({
    customerCompanyId: customerId,
    customerTaxId: "9900262",
    sourceReference: `SYNTHETIC-${randomUUID()}`,
    sourceIssuedAt: '2026-09-20',
    executionAssessment: 'not_executed',
    currencyCode: 'USD',
    paymentTerms: 'Net 30',
    incoterm: 'DAP Haifa',
    lines: [
      {
        lineId: 'unknown-1',
        productId: null,
        requestedText: 'Synthetic unmatched original SKU',
        quantity: 4,
        unitPrice: 12.5,
      },
    ],
    files: uploads.map(({ fileId, file: original }) => ({
      fileId,
      fileName: original.originalname,
      mimeType: original.mimetype,
      fileSize: original.size,
      contentHash: createHash('sha256').update(original.buffer).digest('hex'),
    })),
  });
  const request = (
    preview: CustomerPoImportPreview,
    operationKey = randomUUID(),
  ): IntakeApplyRequest => ({
    previewId: preview.previewId,
    previewHash: preview.previewHash,
    operationKey,
    acknowledgedLineIds: preview.unmatchedLines.map((line) => line.lineId),
  });
  const preview = (body: CustomerPoImportInput, user = actor) =>
    scoped(() => service.preview(body, user));
  const apply = (body: IntakeApplyRequest, uploads = sources(), user = actor) =>
    scoped(() => service.apply(body, uploads, user));
  const lookup = (id: string, user = actor) =>
    scoped(() => service.lookup(id, user));
  const expireLease = (id: string) =>
    scoped(() =>
      prisma.externalIntakePreview.updateMany({
        where: { tenantId, id },
        data: { leaseUntil: new Date(Date.now() - 1) },
      }),
    );

  // Only collaborators with no bearing on the import are stubbed.
  function composeServices(db: PrismaService, context: TenantContextService) {
    const audit = new AuditService(db, context, { get: () => null } as never);
    const sales = new SalesOrdersService(
      db,
      {} as never,
      audit,
      { refreshOrderMargins: async () => undefined } as never,
      {
        createAlert: async () => undefined,
        resolveByEntity: async () => undefined,
      } as never,
      context,
      { notifyOrderStatusChange: async () => undefined } as never,
      {
        createHandoff: async () => null,
        cancelPendingForEntity: async () => 0,
      } as never,
    );
    const attachments = new AttachmentsService(db, audit, context);
    const intake = new ExternalIntakeService(db, context, attachments);
    const service = new CustomerPoImportService(sales, db, attachments, intake, new SalesOrderDocumentaryLinksService(db, context, audit));
    const buyers = new CustomerPoBuyerService(db,context,attachments,new CompaniesService(db,audit,context),sales,audit);
    return { sales, attachments, intake, service, buyers };
  }
  async function restart() {
    ({ sales, attachments, intake, service, buyers } = composeServices(prisma, tenant));
    await scoped(() => sales.onModuleInit());
    await scoped(() => attachments.onModuleInit());
  }
  const ordersWithSource = (sourceReference: string) =>
    scoped(() =>
      prisma.salesOrder.count({ where: { tenantId, sourceReference } }),
    );
  const ordersWithSourceIdentity = (sourceReferenceNormalized: string | null) =>
    scoped(() =>
      prisma.salesOrder.count({
        where: { tenantId, companyId: customerId, sourceReferenceNormalized },
      }),
    );
  const originalsOn = (entityId: string) =>
    scoped(() =>
      prisma.attachment.count({
        where: { tenantId, entityType: 'sales_order', entityId },
      }),
    );
  const historicalInput = (body = input()): CustomerPoImportInput => ({
    ...body,
    executionAssessment: 'executed',
  });
  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }
  // A loser of a race either gets a busy 409 or converges by itself; after its
  // lease runs out it must land on the same canonical order.
  async function raceToReceipts(
    previews: CustomerPoImportPreview[],
    users: AuthUser[],
  ) {
    const commands = previews.map((p) => request(p));
    const raced = await Promise.allSettled(
      commands.map((command, index) =>
        apply(command, sources(), users[index]!),
      ),
    );
    const receipts: IntakeReceipt[] = [];
    for (const [index, result] of raced.entries()) {
      if (result.status === 'fulfilled') receipts.push(result.value);
      else {
        expect(result.reason).toMatchObject({ status: 409 });
        await expireLease(previews[index]!.previewId);
        receipts.push(await apply(commands[index]!, sources(), users[index]!));
      }
    }
    return { receipts, commands };
  }
  async function createTenant(
    id: string,
    data: { name: string; storageQuotaBytes?: bigint },
  ) {
    await tenant.run(id, () =>
      prisma.tenant.create({
        data: {
          id,
          slug: `customer-po-${id}`,
          isTestTenant: true,
          trialEndsAt: new Date('2030-01-01'),
          ...data,
        },
      }),
    );
  }
  const customerCompany = (id: string, owner: string, name: string) => ({
    id,
    tenantId: owner,
    legalName: name,
    taxId: "9900262",
    displayName: name,
    roles: { create: { roleType: 'customer' } },
  });
  const activeProduct = (id: string, owner: string, name: string) => ({
    id,
    tenantId: owner,
    defaultName: name,
    baseUomCode: 'pcs',
    isActive: true,
  });
  async function assertOne(receipt: IntakeReceipt, expectedFiles = 1) {
    const id = receipt.canonicalEntities[0]!.entityId;
    const order = await scoped(() =>
      prisma.salesOrder.findFirst({ where: { tenantId, id } }),
    );
    expect(order).toMatchObject({
      status: 'draft',
      sourceType: 'customer_purchase_order',
    });
    expect(
      await scoped(() =>
        prisma.salesOrder.count({
          where: {
            tenantId,
            companyId: customerId,
            sourceReferenceNormalized: order!.sourceReferenceNormalized,
          },
        }),
      ),
    ).toBe(1);
    const stored = await scoped(() =>
      prisma.attachment.findMany({
        where: {
          tenantId,
          entityType: 'sales_order',
          entityId: id,
          uploadState: 'ready',
        },
      }),
    );
    expect(stored).toHaveLength(expectedFiles);
    for (const original of stored)
      expect(
        createHash('sha256')
          .update(fs.readFileSync(original.storageKey!))
          .digest('hex'),
      ).toBe(original.contentHash);
    expect(
      await scoped(() =>
        prisma.procDemandGroup.count({
          where: { tenantId, sourceSalesOrderId: id },
        }),
      ),
    ).toBe(0);
    expect(
      await scoped(() =>
        prisma.finBalanceEntry.count({
          where: { tenantId, sourceSalesOrderId: id },
        }),
      ),
    ).toBe(0);
  }

  beforeAll(async () => {
    if (!process.env.TEST_POSTGRES_URL)
      throw new Error(
        'FEAT136_CUSTOMER_PO_PG_TESTS requires TEST_POSTGRES_URL',
      );
    process.env.DATABASE_URL = process.env.TEST_POSTGRES_URL;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    process.env.DATABASE_BASELINE_SEED = 'false';
    process.env.TENANT_GUARD_GLOBAL = 'true';
    uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'customer-po-'));
    process.env.UPLOADS_DIR = uploadsDir;
    tenant = new TenantContextService();
    prisma = wrapPrismaServiceWithTenantGuard(new PrismaService(tenant));
    await prisma.connectIfConfigured();
    await createTenant(tenantId, {
      name: 'Disposable proof',
      storageQuotaBytes: 10_000_000n,
    });
    await createTenant(foreignTenantId, { name: 'Disposable foreign proof' });
    await scoped(() =>
      prisma.authUser.createMany({
        data: [actor, otherActor].map((user) => ({
          id: user.id,
          tenantId,
          login: user.login,
          displayName: user.displayName,
          rolesJson: user.roles,
          permissionsJson: user.permissions,
        })),
      }),
    );
    await scoped(() =>
      prisma.crmCompany.create({
        data: customerCompany(customerId, tenantId, 'Synthetic customer'),
      }),
    );
    await tenant.run(foreignTenantId, () =>
      prisma.crmCompany.create({
        data: customerCompany(
          foreignCustomerId,
          foreignTenantId,
          'Synthetic foreign customer',
        ),
      }),
    );
    await scoped(() =>
      prisma.catalogProduct.create({
        data: activeProduct(productId, tenantId, 'Synthetic mapped product'),
      }),
    );
    await tenant.run(foreignTenantId, () =>
      prisma.catalogProduct.create({
        data: activeProduct(
          foreignProductId,
          foreignTenantId,
          'Synthetic foreign product',
        ),
      }),
    );
    await restart();
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    if (prisma) {
      await scoped(() =>
        prisma.crmCompany.updateMany({
          where: { tenantId, id: customerId },
          data: { isActive: true },
        }),
      );
      await scoped(() =>
        prisma.catalogProduct.updateMany({
          where: { tenantId, id: productId },
          data: { isActive: true },
        }),
      );
    }
  });
  afterAll(async () => {
    // Source rows and receipts are append-only. The caller destroys this owned
    // disposable DB, rather than bypassing their triggers or deleting evidence.
    if (prisma) await prisma.$disconnect();
    if (uploadsDir) fs.rmSync(uploadsDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  describe('review before any write', () => {
    it('keeps a missing promise blank, records an explicit import-day promise and projects retained defaults safely', async () =>
      scoped(async () => {
        const legacyDay = '2025-12-05';
        const body = input();
        await expect(preview({ ...body, promisedDate: '2026-02-30' })).rejects.toThrow('valid calendar date');
        const noPromise = await preview(body);
        expect(noPromise.deliveryPromiseRequiresConfirmation).toBe(true);
        expect(noPromise.input).not.toHaveProperty('promisedDate');
        const missing = await apply(request(noPromise));
        const id = missing.canonicalEntities[0]!.entityId;
        expect(await prisma.salesOrder.findFirstOrThrow({ where: { tenantId, id } }))
          .toMatchObject({ promisedDate: '', promisedDateConfirmed: false });

        const explicit = { ...input(), promisedDate: new Date().toISOString().slice(0, 10) };
        const reviewed = await preview(explicit);
        expect(reviewed.deliveryPromiseRequiresConfirmation).toBe(false);
        const sameDay = await apply(request(reviewed));
        const sameDayId = sameDay.canonicalEntities[0]!.entityId;
        expect((await sales.getSalesOrderWorkspace(sameDayId, actor)).order)
          .toMatchObject({
            promisedDate: explicit.promisedDate, promisedDateConfirmed: true,
            approvalContext: { reason: 'Customer PO import creates a draft only; the delivery promise was confirmed from the reviewed source.' },
          });
        const originalId = sameDay.files[0]!.attachmentId;
        const originalWhere = { tenantId, id: originalId };
        expect(await prisma.attachment.findFirstOrThrow({ where: originalWhere })).toMatchObject({
          notes: 'Original customer-issued purchase order. Delivery promise confirmed from the reviewed source.',
          contentHash: explicit.files[0]!.contentHash,
        });
        expect(await lookup(reviewed.previewId)).toMatchObject({
          deliveryPromiseRequiresConfirmation: false, receipt: sameDay,
        });
        expect(await apply(request(reviewed))).toEqual(sameDay);

        // A stored original from before the explanatory text change remains the same evidence.
        const oldNotes = 'Original customer-issued purchase order. Delivery promise requires separate confirmation.';
        await prisma.attachment.updateMany({ where: originalWhere, data: { notes: oldNotes } });
        const retryPreview = await preview(explicit);
        const retried = await apply(request(retryPreview));
        expect(retried.canonicalEntities).toEqual(sameDay.canonicalEntities);
        expect(retried.files[0]).toMatchObject({ attachmentId: originalId, contentHash: explicit.files[0]!.contentHash });
        expect(await prisma.attachment.findFirstOrThrow({ where: originalWhere })).toMatchObject({ notes: oldNotes });
        expect(await originalsOn(sameDayId)).toBe(1);
        expect((await preview({ ...explicit, promisedDate: legacyDay })).status).toBe('conflict');

        await prisma.salesOrder.updateMany({ where: { tenantId, id }, data: {
          createdAt: new Date(`${legacyDay}T12:00:00Z`), promisedDate: legacyDay, promisedDateConfirmed: null,
          timelineJson: [{ at: `${legacyDay}T12:00:00Z`, label: 'Sales order created directly', actor: 'Synthetic importer' }],
        } });
        await restart();
        expect((await sales.getSalesOrderWorkspace(id, actor)).order)
          .toMatchObject({ promisedDate: '', promisedDateConfirmed: false });
        expect((await sales.listSalesOrders(undefined, 'draft_overdue')).map(order => order.id)).not.toContain(id);
        const reports = new ReportsService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, prisma, tenant);
        const retained = await prisma.salesOrder.findFirstOrThrow({ where: { tenantId, id } });
        expect((await reports.getShipmentDelayReport()).lines.map(line => line.orderNo)).not.toContain(retained.orderNo);
        expect(await prisma.salesOrder.findFirstOrThrow({ where: { tenantId, id } })).toEqual(retained);
        expect((await apply(request(noPromise))).canonicalEntities[0]?.entityId).toBe(id);
        await prisma.salesOrder.updateMany({ where: { tenantId, id }, data: { timelineJson: [
          { at: `${legacyDay}T13:00:00Z`, label: `Promised date updated to ${legacyDay}`, actor: 'Synthetic staff' },
          ...(retained.timelineJson as Prisma.JsonArray),
        ] } });
        expect((await sales.getSalesOrderWorkspace(id, actor)).order)
          .toMatchObject({ promisedDate: legacyDay, promisedDateConfirmed: true });
        expect(await prisma.salesOrder.findFirstOrThrow({ where: { tenantId, id } }))
          .toMatchObject({ promisedDateConfirmed: null });
        await sales.updatePromisedDate(id, { promisedDate: legacyDay }, actor);
        expect((await sales.getSalesOrderWorkspace(id, actor)).order)
          .toMatchObject({ promisedDate: legacyDay, promisedDateConfirmed: true });
        expect((await reports.getShipmentDelayReport()).lines.map(line => line.orderNo)).toContain(retained.orderNo);
        expect((await sales.listSalesOrders(undefined, 'draft_overdue')).map(order => order.id)).toContain(id);
      }));

    it('keeps staff notes private and commits one audited update for competing editors', async () =>
      scoped(async () => {
        const imported = await apply(request(await preview(input())));
        const id = imported.canonicalEntities[0]!.entityId;
        const initial = await sales.getSalesOrderWorkspace(id, actor);
        const reader = { ...actor, permissions: ['sales_order.read'] } as AuthUser;
        expect((await sales.getSalesOrderWorkspace(id, reader)).order).toMatchObject({ notes: '', canEditNotes: false });
        const expectedUpdatedAt = initial.order.notesUpdatedAt!;
        await expect(sales.updateNotes(id, { notes: 'Forbidden', expectedUpdatedAt }, reader)).rejects.toThrow(/sales_order.manage/);
        await expect(sales.updateNotes(id, { notes: 'Over limit'.repeat(3001), expectedUpdatedAt }, actor)).rejects.toThrow(/30000/);
        const attempts = await Promise.allSettled(['Internal note one', 'Internal note two'].map(notes =>
          sales.updateNotes(id, { notes, expectedUpdatedAt }, actor)));
        const accepted = attempts.find(attempt => attempt.status === 'fulfilled');
        expect(accepted).toBeDefined();
        expect(attempts.filter(attempt => attempt.status === 'fulfilled')).toHaveLength(1);
        expect(attempts.find(attempt => attempt.status === 'rejected')).toMatchObject({ reason: { response: { code: 'SALES_ORDER_CHANGED' } } });
        if (accepted?.status !== 'fulfilled') throw new Error('No notes update committed');
        await restart();
        const current = await sales.getSalesOrderWorkspace(id, reader);
        expect(current.order).toMatchObject({ notes: accepted.value.notes, notesUpdatedAt: accepted.value.updatedAt,
          nextAction: initial.order.nextAction });
        expect(current.timeline.filter(event => event.label === 'Sales order notes updated')).toHaveLength(1);
        expect(await prisma.authAuditEvent.findMany({ where: { tenantId, entityId: id, action: 'sales_order.notes_updated' } })).toEqual([
          expect.objectContaining({ detailJson: { before: '', after: accepted.value.notes }, actorUserId: actor.id }),
        ]);
        expect((await sales.getSalesOrderWorkspace(id, { ...reader, principalType: 'service' })).order).not.toHaveProperty('notes');
        expect((await sales.getSalesOrderWorkspace(id)).order).not.toHaveProperty('notes');
        const portal = new PortalService(prisma, {} as never, {} as never, {} as never, tenant, {} as never);
        const principal = { companyId: customerId, activeTenantId: tenantId } as Parameters<PortalService['getMyOrders']>[0];
        expect(JSON.stringify(await portal.getMyOrders(principal))).not.toContain(accepted.value.notes);
        expect(await sales.updateNotes(id, { notes: '   ', expectedUpdatedAt: accepted.value.updatedAt }, actor))
          .toMatchObject({ notes: '' });
      }));

    it('restores an unmatched editable customer PO with its original, literal buyer and prices after restart', async () =>
      scoped(async () => {
        const body = { ...input(), customerCompanyId: null, sourceFacts: { customerParty: 'BUYER FROM PDF' } }; delete body.customerTaxId;
        const p = await preview(body);
        const receipt = await apply(request(p));
        const id = receipt.canonicalEntities[0]!.entityId;
        await restart();
        expect(await prisma.salesOrder.findFirstOrThrow({where: {tenantId, id}})).toMatchObject({
          companyId: null, poBuyerName: 'BUYER FROM PDF', poBuyerTaxId: null, status: 'draft',
          linesJson: [expect.objectContaining({quantity: 4, unitPrice: 'USD 12.50'})],
        });
        expect(await originalsOn(id)).toBe(1);
        expect(await apply(request(p), [])).toEqual(receipt);
      }));

    it('verifies an independent document before binding, fences side effects, and replays exactly once after restart', async () =>
      scoped(async () => {
        const buyerActor: AuthUser = {...actor,permissions:[...actor.permissions,'companies.read','companies.write']};
        const body = {...input(),customerCompanyId:null,sourceFacts:{customerParty:'Synthetic unmatched Co.'}};
        delete body.customerTaxId;
        const reviewed = await preview(body);
        const receipt = await apply(request(reviewed));
        const id = receipt.canonicalEntities[0]!.entityId;
        await expect(sales.confirmOrder(id,buyerActor)).rejects.toMatchObject({response:{code:'CUSTOMER_PO_BUYER_UNRESOLVED'}});
        await expect(sales.updateDocumentLegalStatus(id,{documentStatusLegal:'issued'} as never,buyerActor)).rejects.toMatchObject({response:{code:'CUSTOMER_PO_BUYER_UNRESOLVED'}});
        expect(await prisma.finBalanceEntry.count({where:{tenantId,sourceSalesOrderId:id}})).toBe(0);
        const bind = {mode:'bind' as const,companyId:customerId};
        await expect(buyers.resolve(id,bind,buyerActor,randomUUID())).rejects.toThrow('separate document');
        const same = await buyers.uploadEvidence(id,file(),buyerActor,randomUUID());
        const proof = {...bind,confirmedTaxId:'9900262',reason:'Buyer confirmation identifies the legal entity',supportingAttachmentId:same.id};
        await expect(buyers.resolve(id,proof,buyerActor,randomUUID())).rejects.toThrow('separate document');
        proof.supportingAttachmentId = (await buyers.uploadEvidence(id,file('Buyer confirmation. Tax ID 9900262','confirmation.txt'),buyerActor,randomUUID())).id;
        await expect(buyers.resolve(id,{...proof,confirmedTaxId:'99002620'},buyerActor,randomUUID())).rejects.toThrow('differs');
        await expect(buyers.resolve(id,{...proof,companyId:foreignCustomerId},buyerActor,randomUUID())).rejects.toThrow('not found');
        await expect(buyers.resolve(id,proof,{...buyerActor,permissions:['sales_order.manage','sales_order.read']},randomUUID())).rejects.toThrow('Forbidden');
        const key=randomUUID();
        const bound=await buyers.resolve(id,proof,buyerActor,key);
        await restart();
        expect(await buyers.resolve(id,proof,buyerActor,key)).toEqual(bound);
        await expect(buyers.resolve(id,{...proof,reason:'changed'},buyerActor,key)).rejects.toThrow('already');
        expect((await sales.getSalesOrderWorkspace(id)).order).toMatchObject({companyId:customerId,poBuyer:{name:'Synthetic unmatched Co.',taxId:null}});
        expect(await prisma.authAuditEvent.count({where:{tenantId,entityId:id,action:'sales_order.buyer_resolved'}})).toBe(1);
        await expect(attachments.deleteAttachment(proof.supportingAttachmentId,buyerActor)).rejects.toThrow('evidence');
        await expect(prisma.attachment.delete({where:{id:proof.supportingAttachmentId}})).rejects.toThrow();
        expect(await apply(request(reviewed),[])).toEqual(receipt);
        const newReview=await preview(body);
        expect(newReview.status).toBe('existing_draft');
        expect((await apply(request(newReview))).canonicalEntities[0]!.entityId).toBe(id);
      }));

    it('creates a customer from the literal PO once with its exact tax ID, current permissions and no financial effects', async () =>
      scoped(async () => {
        const buyerActor: AuthUser = {...actor,permissions:[...actor.permissions,'companies.read','companies.write']};
        const taxId='000-SYNTH-'+randomUUID();
        const body = {...input(),customerCompanyId:null,customerTaxId:taxId,sourceFacts:{customerParty:'Synthetic documentary buyer'}};
        await expect(preview({...body,customerCompanyId:customerId})).rejects.toThrow('exact tax ID');
        const receipt=await apply(request(await preview(body)));
        const id=receipt.canonicalEntities[0]!.entityId;
        await expect(buyers.resolve(id,{mode:'create'},{...buyerActor,permissions:['companies.read','sales_order.read','sales_order.manage']},randomUUID())).rejects.toThrow('Forbidden');
        const key=randomUUID();
        const [a,b] = await Promise.all([buyers.resolve(id,{mode:'create'},buyerActor,key),buyers.resolve(id,{mode:'create'},buyerActor,key)]);
        expect(a).toEqual(b);
        expect(await prisma.crmCompany.findFirstOrThrow({where:{tenantId,id:a.companyId}})).toMatchObject({legalName:'Synthetic documentary buyer',taxId,managerUserId:actor.id});
        expect(await prisma.crmCompany.count({where:{tenantId,taxId}})).toBe(1);
        expect(await prisma.finBalanceEntry.count({where:{tenantId,sourceSalesOrderId:id}})).toBe(0);
      }));

    it('keeps stock and outgoing shipments unchanged until the buyer is resolved, then permits the native allocation and shipment on the same draft', async () =>
      tenant.run(randomUUID(),async () => {
        const tenantId=tenant.getTenantId();
        const customerId=randomUUID(),productId=randomUUID();
        await createTenant(tenantId,{name:'Isolated buyer stock proof'});
        const localActor={...actor,id:randomUUID(),tenantId,login:randomUUID()};
        await prisma.authUser.create({data:{id:localActor.id,tenantId,login:localActor.login,displayName:localActor.displayName,rolesJson:localActor.roles,permissionsJson:localActor.permissions}});
        await prisma.crmCompany.create({data:customerCompany(customerId,tenantId,'Isolated stock customer')});
        await prisma.catalogProduct.create({data:activeProduct(productId,tenantId,'Synthetic stock')});
        const {sales,service,buyers}=composeServices(prisma,tenant);
        const operator: AuthUser={...localActor,permissions:[...actor.permissions,'companies.read','inventory.read','inventory.write','shipment.read','shipment.write']};
        const audit=new AuditService(prisma,tenant,new RequestContextService());
        const moves=new LogisticsMovementService(prisma,tenant,audit,{} as never,{} as never,{invalidateCache:()=>undefined} as never);
        const builder=new ShipmentWorkspaceBuilder({} as never,sales);
        const logistics=new LogisticsService(builder,{} as never,sales,{} as never,{} as never,{} as never,prisma,audit,{} as never,{} as never,tenant,{} as never);
        const source={...input(),customerCompanyId:null,sourceFacts:{customerParty:'Buyer pending fulfilment'}};
        source.lines[0]!.productId=productId;
        const receipt=await service.apply(request(await service.preview(source,operator)),sources(),operator);
        const id=receipt.canonicalEntities[0]!.entityId;
        const so=await sales.getSalesOrderWorkspace(id);
        await prisma.logInventoryMovement.create({data:{tenantId,movementNo:'TEST-'+randomUUID(),movementType:'opening_balance',productId,productName:'Synthetic stock',quantity:3,uom:'pcs',fromBucket:'supplier',toBucket:'main_warehouse_on_hand',effectiveAt:new Date(),referenceLabel:'Synthetic proof stock',note:'',actor:actor.displayName,inventoryEffect:'',productBalanceJson:{},timelineJson:[]}});
        const body={salesOrderId:id,salesOrderLineId:so.lines[0]!.id,productId,quantity:1,uom:'pcs'};
        const command={direction:'outgoing' as const, linkedSalesOrderId:id};
        const blocked={response:{code:'CUSTOMER_PO_BUYER_UNRESOLVED'}};
        await expect(moves.allocateInventory(body,operator,randomUUID())).rejects.toMatchObject(blocked);
        await expect(logistics.createShipment(command,operator)).rejects.toMatchObject(blocked);
        expect(await prisma.logInventoryAllocation.count({where:{tenantId,salesOrderId:id}})).toBe(0);
        expect(await prisma.logInventoryMovement.count({where:{tenantId,salesOrderId:id}})).toBe(0);
        expect(await prisma.logShipment.count({where:{tenantId,linkedSalesOrderNo:so.order.orderNo}})).toBe(0);
        await buyers.resolve(id,{mode:'bind',companyId:customerId},operator,randomUUID());
        expect(await moves.allocateInventory(body,operator,randomUUID())).toMatchObject({quantity:1,status:'allocated'});
        expect((await logistics.createShipment(command,operator)).shipment.linkedSalesOrderNo).toBe(so.order.orderNo);
        expect(await prisma.logInventoryAllocation.count({where:{tenantId,salesOrderId:id}})).toBe(1);
        expect(await prisma.logShipment.count({where:{tenantId,linkedSalesOrderNo:so.order.orderNo}})).toBe(1);
      }));

    it('resumes a saved pre-buyer review with the original identity and receipt after restart', async () =>
      scoped(async () => {
        const source = input();
        const review = await preview(source);
        const snapshot = await intake.lookup('customer_po',actor,review.previewId);
        const legacyInput = {...snapshot.input,literalSource:{...snapshot.input.literalSource as Record<string,string>}};
        delete (legacyInput as Record<string,unknown>).buyerReviewed;
        delete (legacyInput as Record<string,unknown>).customerTaxId;
        delete legacyInput.literalSource.customerTaxId;
        const legacy = await intake.createPreview('customer_po',actor,{input:legacyInput,reconciliation:snapshot.reconciliation,files:source.files});
        const req={previewId:legacy.id,previewHash:legacy.previewHash,operationKey:randomUUID(),acknowledgedLineIds:legacy.reconciliation.unmatchedLineIds};
        await restart();
        const receipt=await apply(req);
        const order=await prisma.salesOrder.findFirstOrThrow({where:{tenantId,id:receipt.canonicalEntities[0]!.entityId}});
        expect(order.companyId).toBe(customerId);
        expect(order.poBuyerKey).toBeNull();
        expect(await apply(req,[])).toEqual(receipt);
      }));

    it('refuses linking a differently transcribed draft over the same existing customer PO reference', async () =>
      scoped(async () => {
        const primary=input();
        await apply(request(await preview(primary)));
        const sources2=[{fileId:'source2',file:file('Additional PO bytes from synthetic customer','second.txt')}];
        const second = {...input(sources2),sourceReference:primary.sourceReference,customerCompanyId:null,sourceFacts:{customerParty:'Different spelling'}};
        delete second.customerTaxId;
        const receipt=await apply(request(await preview(second)),sources2);
        const id=receipt.canonicalEntities[0]!.entityId;
        const operator:AuthUser={...actor,permissions:[...actor.permissions,'companies.read']};
        const supporting = await buyers.uploadEvidence(id,file('Separate buyer ID 9900262','buyer-id.txt'),operator,randomUUID());
        await expect(buyers.resolve(id,{mode:'bind',companyId:customerId,confirmedTaxId:'9900262',supportingAttachmentId:supporting.id,reason:'Cross-check legal owner'},operator,randomUUID())).rejects.toThrow('already has');
        expect(await prisma.salesOrder.findFirstOrThrow({where:{tenantId,id}})).toMatchObject({companyId:null,status:'draft'});
      }));

    it.each([true, false])(
      'serializes CRM binding and another native import under one company/reference fence (binding first: %s)',
      async (bindingFirst) =>
        scoped(async () => {
          const operator: AuthUser = {
            ...actor,
            permissions: [...actor.permissions, 'companies.read'],
          };
          const body = {
            ...input(),
            customerCompanyId: null,
            sourceFacts: { customerParty: 'Pending buyer spelling' },
          };
          delete body.customerTaxId;
          const id = (await apply(request(await preview(body))))
            .canonicalEntities[0]!.entityId;
          const proof = await buyers.uploadEvidence(
            id,
            file('Buyer confirmation Tax ID 9900262', 'proof.txt'),
            operator,
            randomUUID(),
          );
          const data = {
            mode: 'bind' as const,
            companyId: customerId,
            confirmedTaxId: '9900262',
            supportingAttachmentId: proof.id,
            reason: 'Independent identification',
          };
          const bindKey = randomUUID();
          const secondSources = [
            {
              fileId: 'other-po',
              file: file(
                'Independent order under same customer reference',
                'different.txt',
              ),
            },
          ];
          const second = {
            ...input(secondSources),
            sourceReference: body.sourceReference,
          };
          const reviewed = await preview(second);
          const req = request(reviewed);
          const key = directOrderLockKey(
            tenantId,
            customerId,
            body.sourceReference.toLowerCase(),
          );
          const bind = () => buyers.resolve(id, data, operator, bindKey);
          const normal = () => apply(req, secondSources);
          const resolveOrError = (fn: () => Promise<unknown>) =>
            fn().then(
              (value) => ({ value }),
              (error) => ({ error }),
            );
          const attempts: ReturnType<typeof resolveOrError>[] = [];
          // Hold and observe the fixture lock on one independent session. The
          // two commands use the ordinary application pool even on a one-core runner.
          const controlUrl = new URL(process.env.TEST_POSTGRES_URL!);
          controlUrl.searchParams.set('connection_limit', '1');
          const control = new PrismaClient({ datasourceUrl: controlUrl.toString() });
          try {
            await control.$transaction(async (tx) => {
              await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
              for (const command of bindingFirst ? [bind, normal] : [normal, bind]) {
                attempts.push(resolveOrError(command));
                const until = Date.now() + 5000;
                for (;;) {
                  const [row] = await tx.$queryRaw<Array<{ n: number }>>`
                    SELECT count(*)::int AS n
                    FROM pg_locks holder
                    JOIN pg_locks waiter USING (locktype, database, classid, objid, objsubid)
                    WHERE holder.pid = pg_backend_pid() AND holder.locktype = 'advisory'
                      AND holder.granted AND NOT waiter.granted`;
                  if (row!.n === attempts.length) break;
                  if (Date.now() >= until)
                    throw new Error(`Timed out waiting for ${attempts.length} buyer/reference lock waiter(s)`);
                  await new Promise((done) => setTimeout(done, 10));
                }
              }
            }, { timeout: 20000 });
          } catch (error) {
            // Rollback releases the fixture lock before draining any command
            // already started, so a failed barrier cannot leak into the next case.
            await Promise.all(attempts);
            throw error;
          } finally {
            await control.$disconnect();
          }
          const [winner, loser] = await Promise.all(attempts);
          expect(winner).toHaveProperty('value');
          expect(loser).toMatchObject({ error: { status: 409 } });
          expect(
            await prisma.salesOrder.count({
              where: {
                tenantId,
                companyId: customerId,
                sourceReferenceNormalized: body.sourceReference.toLowerCase(),
              },
            }),
          ).toBe(1);
          if (bindingFirst)
            expect(await bind()).toEqual((winner as { value: unknown }).value);
          else
            expect(await apply(req, [])).toEqual(
              (winner as { value: unknown }).value,
            );
        }),
    );

    it('serves the public aliases through real employee PAT, tenant middleware, service-principal denial and native multipart receipts', async () => {
      const context = new RequestContextService();
      const audit = new AuditService(prisma,tenant,context);
      const profile = new DeploymentProfileService({NODE_ENV:'test',DEPLOYMENT_PROFILE:'legacy_saas'});
      const auth = new AuthService(prisma,audit,{} as never,tenant,{} as never,{} as never,undefined,profile);
      const user = {...actor,id:randomUUID(),roles:['director'],permissions:['sales_order.read','sales_order.manage','companies.read','companies.write'] as AuthUser['permissions']};
      async function credential(principal: 'human'|'service', perms:AuthUser['permissions'], owner=tenantId) {
        const token='tpl_pat_'+randomUUID().replaceAll('-','');
        await tenant.run(owner,async()=>{
          const account = await prisma.authUser.create({data:{tenantId:owner, login:randomUUID(), displayName:'Synthetic HTTP buyer', rolesJson:principal==='service'?['service_agent']:perms.includes('sales_order.manage')?['director']:[], permissionsJson:perms, principalType:principal}});
          await prisma.apiToken.create({data:{tenantId:owner,userId:account.id,name:'Synthetic isolated test',tokenHash:createHash('sha256').update(token).digest('hex'),prefix:token.slice(0,16),expiresAt:new Date(Date.now()+86400_000)}});
        });
        return token;
      }
      const operator = await credential('human',user.permissions);
      const reader = await credential('human',['sales_order.read']);
      const foreign = await credential('human',user.permissions,foreignTenantId);
      const agent = await credential('service',['sales_order.read']);
      const docs = new DocumentGenerationService(prisma,{} as never,sales,{} as never,audit,{} as never,tenant,{} as never,{} as never,{} as never);
      const module = await Test.createTestingModule({controllers:[CustomerPoBuyerController,CustomerPoImportController,DocumentGenerationController],providers:[
        {provide:DocumentGenerationService,useValue:{generateDocument:docs.generateDocument.bind(docs)}},
        AuthGuard,PermissionsGuard,{provide:AuthService,useValue:{authenticateBearerToken:auth.authenticateBearerToken.bind(auth)}},
        {provide:RequestContextService,useValue:context},{provide:CustomerPoImportService,useValue:service},{provide:CustomerPoBuyerService,useValue:buyers},
      ]}).compile();
      const app = module.createNestApplication();
      const middleware=new TenantInjectionMiddleware(auth,tenant,prisma,profile);
      app.use((req:Request,res:Response,next:NextFunction)=>context.run({requestId:randomUUID()},()=>middleware.use(req,res,next)));
      await app.init();
      try {
        const server=app.getHttpServer();
        const path='/api/v1/sales-orders/customer-po-import';
        const source={...input(),customerCompanyId:null, sourceFacts:{customerParty:'HTTP documentary buyer'}};
        delete source.customerTaxId;
        await http(server).post(path+'/preview').send(source).expect(401);
        await http(server).post(path+'/preview').auth(agent,{type:'bearer'}).send(source).expect(403).expect(r=>expect(r.body.code).toBe('SERVICE_PRINCIPAL_ROUTE_FORBIDDEN'));
        const p=(await http(server).post(path+'/preview').auth(operator,{type:'bearer'}).send(source).expect(201)).body;
        await http(server).get(path+'/preview/'+p.previewId).auth(foreign,{type:'bearer'}).expect(404);
        const payload=JSON.stringify({previewId:p.previewId,previewHash:p.previewHash,acknowledgedLineIds:['unknown-1']});
        await http(server).post(path+'/apply').auth(reader,{type:'bearer'}).field('payload',payload).expect(403);
        const key=randomUUID();
        const applied=await http(server).post(path+'/apply').auth(operator,{type:'bearer'}).set('Idempotency-Key',key).field('payload',payload).field('fileIds','["original"]').attach('files',file().buffer,{filename:'original.txt',contentType:'text/plain'}).expect(201);
        const id=applied.body.canonicalEntities[0].entityId;
        const parent='/api/v1/sales-orders/'+id;
        const shipmentId=randomUUID();
        await scoped(()=>prisma.logShipment.create({data:{id:shipmentId,tenantId,shipmentNo:'LEGACY-'+randomUUID(),status:'planned',routeLabel:'Synthetic',logisticsOwner:'Fixture',
          trackingRef:'',mode:'road',carrierName:'',fromLocation:'Warehouse',toLocation:'Buyer',customsState:'',completionSummary:'',nextAction:'',
          linkedSalesOrderJson:{id},milestonesJson:[],loadsJson:[],receiptsJson:[],summaryJson:{},timelineJson:[]}}));
        try {
          for (const [suffix,body] of [['generate',{documentType:'packing_list'}],['generate-package',{documentTypes:['invoice','packing_list']}]] as const) {
            await http(server).post('/document-generation/entity/shipment/'+shipmentId+'/'+suffix).auth(operator,{type:'bearer'}).send(body).expect(409).expect(r=>expect(r.body.code).toBe('CUSTOMER_PO_BUYER_UNRESOLVED'));
          }
          expect(await scoped(()=>prisma.docGeneratedDocument.count({where:{tenantId,entityId:shipmentId}}))).toBe(0);
        } finally {await scoped(()=>prisma.logShipment.delete({where:{id:shipmentId}}));}
        const upload=await http(server).post(parent+'/customer-evidence').auth(operator,{type:'bearer'}).set('Idempotency-Key',randomUUID()).attach('file',Buffer.from('Buyer HTTP confirmation tax 9900262'),{filename:'proof.txt',contentType:'text/plain'}).expect(201);
        const bind={mode:'bind',companyId:customerId,confirmedTaxId:'9900262',supportingAttachmentId:upload.body.id,reason:'Separate buyer confirmation'};
        const resolutionKey=randomUUID();
        await http(server).post(parent+'/customer-resolution').auth(agent,{type:'bearer'}).set('Idempotency-Key',resolutionKey).send(bind).expect(403);
        await http(server).post(parent+'/customer-resolution').auth(foreign,{type:'bearer'}).set('Idempotency-Key',resolutionKey).send(bind).expect(404);
        for (const prefix of [parent,parent.replace('/api/v1','')]) {
          await http(server).post(prefix+'/customer-resolution').auth(operator,{type:'bearer'}).set('Idempotency-Key',resolutionKey).send(bind).expect(201).expect(r=>expect(r.body.companyId).toBe(customerId));
        }
        await http(server).post(path+'/apply').auth(operator,{type:'bearer'}).set('Idempotency-Key',key).field('payload',payload).expect(201).expect(r=>expect(r.body).toEqual(applied.body));
      } finally {await app.close();}
    });
    it('stores the reviewed source literally and immutably, then one native draft with its original bytes and no business projections', async () =>
      scoped(async () => {
        const body = input();
        body.sourceFacts = {
          customerParty: 'Literal party',
          declaredGoodsTotal: '50.000',
          declaredTotal: '60.00',
          taxAmount: '10.00',
          paymentAssessment: 'paid',
        };
        const p = await preview(body);
        const stored = await prisma.externalIntakePreview.findFirst({
          where: { id: p.previewId, tenantId },
        });
        body.sourceFacts.customerParty = 'Changed caller object';
        expect(stored!.inputJson).toMatchObject({
          sourceFacts: {
            customerParty: 'Literal party',
            paymentAssessment: 'paid',
          },
          lines: [
            expect.objectContaining({ productId: null, lineId: 'unknown-1' }),
          ],
        });
        const receipt = await apply(request(p));
        expect(receipt.counts).toEqual({
          created: 1,
          found: 0,
          unmatched: 1,
          skipped: 0,
        });
        expect(receipt.files[0]!.contentHash).toBe(body.files[0]!.contentHash);
        await assertOne(receipt);
        expect((await lookup(p.previewId)).receipt).toEqual(receipt);
      }));
    it('keeps review read-only: applying needs write permission, a reviewed request and every named acknowledgement, and another actor cannot read the preview', async () =>
      scoped(async () => {
        const reader = {
          ...actor,
          permissions: ['sales_order.read'] as AuthUser['permissions'],
        };
        const body = input();
        const p = await preview(body, reader);
        await expect(
          apply(request(p), sources(), reader),
        ).rejects.toMatchObject({
          status: 403,
        });
        await expect(apply(body as any)).rejects.toMatchObject({ status: 400 });
        await expect(
          apply({ ...request(p), acknowledgedLineIds: [] }),
        ).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'INTAKE_UNMATCHED_ACK_REQUIRED',
          }),
        });
        expect(await ordersWithSource(body.sourceReference)).toBe(0);
        await expect(lookup(p.previewId, otherActor)).rejects.toMatchObject({
          status: 404,
        });
      }));
    it('rejects a foreign customer, a foreign product and a currently inactive product before any order exists', async () =>
      scoped(async () => {
        const body = input();
        await expect(
          preview({ ...body, customerCompanyId: foreignCustomerId }),
        ).rejects.toMatchObject({ status: 404 });
        body.lines[0]!.productId = foreignProductId;
        await expect(preview(body)).rejects.toMatchObject({ status: 404 });
        body.lines[0]!.productId = productId;
        await prisma.catalogProduct.update({
          where: { id: productId },
          data: { isActive: false },
        });
        await expect(preview(body)).rejects.toMatchObject({ status: 404 });
        expect(await ordersWithSource(body.sourceReference)).toBe(0);
      }));
    it('checks live product state again inside the source lock, after an earlier review passed', async () =>
      scoped(async () => {
        const body = input();
        body.lines[0]!.productId = productId;
        const p = await preview(body);
        const create = sales.createCustomerPoImportDraft.bind(sales);
        jest
          .spyOn(sales, 'createCustomerPoImportDraft')
          .mockImplementationOnce(async (...args) => {
            await prisma.catalogProduct.update({
              where: { id: productId },
              data: { isActive: false },
            });
            return create(...args);
          });
        await expect(apply(request(p))).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'CUSTOMER_PO_IMPORT_PREVIEW_STALE',
          }),
        });
        expect(await ordersWithSource(body.sourceReference)).toBe(0);
      }));
    it('rejects a preview gone stale against the stored order, and an unproved legacy source, without repairing stored data', async () =>
      scoped(async () => {
        const body = input();
        const first = await preview(body);
        const receipt = await apply(request(first));
        const p = await preview(body);
        const id = receipt.canonicalEntities[0]!.entityId;
        await prisma.salesOrder.update({
          where: { id },
          data: { status: 'confirmed' },
        });
        await expect(apply(request(p))).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'CUSTOMER_PO_IMPORT_PREVIEW_STALE',
          }),
        });
        await prisma.salesOrder.update({
          where: { id },
          data: { status: 'draft' },
        });
        await prisma.salesOrderDirectOperation.deleteMany({
          where: { tenantId, salesOrderId: id },
        });
        const legacy = await preview(body);
        expect(legacy).toMatchObject({
          canApply: false,
          reconciliation: {
            mismatches: expect.arrayContaining(['unproved_legacy_facts']),
          },
        });
        expect(await prisma.salesOrder.count({ where: { tenantId, id } })).toBe(
          1,
        );
      }));
    it('keeps the controller on the same service: multipart apply, no-file replay, and a raw body rejected', async () =>
      scoped(async () => {
        const p = await preview(input());
        const controller = new CustomerPoImportController(service);
        const key = randomUUID();
        const payload = JSON.stringify({
          previewId: p.previewId,
          previewHash: p.previewHash,
          acknowledgedLineIds: ['unknown-1'],
        });
        const first = await controller.apply(
          payload,
          [file()],
          actor,
          key,
          '["original"]',
        );
        expect(await controller.apply(payload, undefined, actor, key)).toEqual(
          first,
        );
        await expect(
          controller.apply(
            JSON.stringify(input()),
            [file()],
            actor,
            randomUUID(),
            '["original"]',
          ),
        ).rejects.toMatchObject({ status: 400 });
        await assertOne(first);
      }));
  });

  describe('one source converges on one order', () => {
    it('different actors, previews and keys racing converge on one draft and one original', async () =>
      scoped(async () => {
        const body = input();
        const first = await preview(body);
        const second = await preview(body, otherActor);
        const { receipts } = await raceToReceipts(
          [first, second],
          [actor, otherActor],
        );
        expect(receipts[0]!.canonicalEntities).toEqual(
          receipts[1]!.canonicalEntities,
        );
        await assertOne(receipts[0]!);
        const found = await preview(body, otherActor);
        expect(found).toMatchObject({
          status: 'existing_draft',
          canApply: true,
        });
        const foundReceipt = await apply(request(found), sources(), otherActor);
        expect(foundReceipt.counts.found).toBe(1);
        await assertOne(foundReceipt);
      }));
    it('a preview rejected while applying cannot poison the committed source facts once its lease expires', async () =>
      scoped(async () => {
        const original = input();
        original.sourceFacts = {
          customerParty: 'Committed literal customer party',
          paymentAssessment: 'paid',
        };
        const rejectedFacts = {
          ...original,
          sourceFacts: {
            customerParty: 'Conflicting literal customer party',
            paymentAssessment: 'unpaid' as const,
          },
        };
        const first = await preview(original);
        const second = await preview(rejectedFacts, otherActor);
        expect(first.canApply).toBe(true);
        expect(second.canApply).toBe(true);

        const loserAtNative = deferred();
        const winnerCommitted = deferred();
        const create = sales.createCustomerPoImportDraft.bind(sales);
        jest
          .spyOn(sales, 'createCustomerPoImportDraft')
          .mockImplementation(async (...args) => {
            if (args[1].id === otherActor.id) {
              loserAtNative.resolve();
              await winnerCommitted.promise;
              return create(...args);
            }
            try {
              await loserAtNative.promise;
              const claimed = await prisma.externalIntakePreview.findMany({
                where: {
                  tenantId,
                  id: { in: [first.previewId, second.previewId] },
                },
                select: { id: true, status: true },
              });
              expect(claimed).toHaveLength(2);
              expect(claimed.every((row) => row.status === 'applying')).toBe(
                true,
              );
              return await create(...args);
            } finally {
              winnerCommitted.resolve();
            }
          });
        const [winner, loser] = await Promise.allSettled([
          apply(request(first)),
          apply(request(second), sources(), otherActor),
        ]);
        if (winner?.status !== 'fulfilled')
          throw winner?.status === 'rejected'
            ? winner.reason
            : new Error('Missing winner outcome');
        expect(loser?.status).toBe('rejected');
        if (loser?.status !== 'rejected')
          throw new Error('Conflicting preview unexpectedly applied');
        expect(loser.reason).toMatchObject({ status: 409 });
        expect(await lookup(second.previewId, otherActor)).toMatchObject({
          ledgerStatus: 'applying',
          canonicalEntities: [],
          receipt: null,
        });
        await assertOne(winner.value);
        await expireLease(second.previewId);
        jest.restoreAllMocks();

        const correct = await preview(original);
        expect(correct).toMatchObject({
          status: 'existing_draft',
          canApply: true,
        });
        const reused = await apply(request(correct));
        expect(reused.counts.found).toBe(1);
        expect(reused.canonicalEntities).toEqual(
          winner.value.canonicalEntities,
        );
        expect(reused.files.map((source) => source.attachmentId)).toEqual(
          winner.value.files.map((source) => source.attachmentId),
        );
        await assertOne(reused);
      }));
    it('returns the immutable receipt after a lost response, expired review, deactivated customer, new key and cold restart, with no files', async () =>
      scoped(async () => {
        const p = await preview(input());
        const body = request(p, randomUUID());
        const first = await apply(body);
        await restart();
        await prisma.crmCompany.update({
          where: { id: customerId },
          data: { isActive: false },
        });
        const now = Date.now();
        const future = jest
          .spyOn(Date, 'now')
          .mockReturnValue(now + 16 * 60_000);
        try {
          expect(await apply(body, [])).toEqual(first);
          expect(
            await apply({ ...body, operationKey: randomUUID() }, []),
          ).toEqual(first);
          expect((await lookup(p.previewId)).receipt).toEqual(first);
        } finally {
          future.mockRestore();
        }
        await assertOne(first);
      }));
    it('binds a key to its body permanently and rejects changed files or facts for the same source before writing', async () =>
      scoped(async () => {
        const original = input();
        const p = await preview(original);
        const key = randomUUID();
        await apply(request(p, key));
        const found = await preview(original);
        await expect(apply(request(found, key))).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'INTAKE_OPERATION_KEY_REUSED',
          }),
        });
        // Keep the wire fixture in this Jest realm, as an ordinary JSON object.
        const facts = {
          ...original,
          lines: original.lines.map((line) => ({ ...line, quantity: 5 })),
        };
        expect(await preview(facts)).toMatchObject({
          canApply: false,
          reconciliation: {
            mismatches: expect.arrayContaining(['source_facts', 'lines']),
          },
        });
        const changedFile = input([{ fileId: 'other', file: file('changed') }]);
        changedFile.sourceReference = original.sourceReference;
        expect(await preview(changedFile)).toMatchObject({
          canApply: false,
          reconciliation: {
            mismatches: expect.arrayContaining(['source_files']),
          },
        });
        expect(await ordersWithSource(original.sourceReference)).toBe(1);
      }));
    it('accepts empty MIME and identical bytes under distinct names, and matches them when reselected in reverse', async () =>
      scoped(async () => {
        const uploads = [
          { fileId: 'a', file: file('same original bytes', 'first.txt', '') },
          { fileId: 'b', file: file('same original bytes', 'second.txt', '') },
        ];
        const body = input(uploads);
        const p = await preview(body);
        const receipt = await apply(request(p), uploads);
        expect(
          receipt.files.map((original) => ({
            name: original.fileName,
            mime: original.mimeType,
          })),
        ).toEqual([
          { name: 'first.txt', mime: '' },
          { name: 'second.txt', mime: '' },
        ]);
        await assertOne(receipt, 2);
        const reselected = [...uploads]
          .reverse()
          .map((original) => ({ ...original, fileId: randomUUID() }));
        const nextBody = input(reselected);
        nextBody.sourceReference = body.sourceReference;
        const next = await preview(nextBody, otherActor);
        const found = await apply(request(next), reselected, otherActor);
        expect(found.counts.found).toBe(1);
        expect(found.canonicalEntities).toEqual(receipt.canonicalEntities);
        await assertOne(found, 2);
      }));
    it('works on a single database connection: create, lost response and replay, reusing the package under fresh IDs and reversed order', async () =>
      scoped(async () => {
        const savedDatabaseUrl = process.env.DATABASE_URL;
        const singleConnectionUrl = new URL(process.env.TEST_POSTGRES_URL!);
        singleConnectionUrl.searchParams.set('connection_limit', '1');
        singleConnectionUrl.searchParams.set('pool_timeout', '1');
        const singleTenant = new TenantContextService();
        const singleScope = <T>(work: () => Promise<T>) =>
          singleTenant.run(tenantId, work);
        let singlePrisma: PrismaService | undefined;
        try {
          process.env.DATABASE_URL = singleConnectionUrl.toString();
          singlePrisma = wrapPrismaServiceWithTenantGuard(
            new PrismaService(singleTenant),
          );
          await singlePrisma.connectIfConfigured();
          const db = singlePrisma;
          const {
            sales: singleSales,
            attachments: singleAttachments,
            service: singleService,
          } = composeServices(db, singleTenant);
          await singleScope(() => singleSales.onModuleInit());
          await singleScope(() => singleAttachments.onModuleInit());
          const uploads = [
            { fileId: 'one', file: file('one', 'one.txt') },
            { fileId: 'two', file: file('two', 'two.txt') },
          ];
          const original = input(uploads);
          original.sourceFacts = {
            customerParty: 'Literal single-connection customer',
            paymentAssessment: 'paid',
          };
          const first = await singleScope(() =>
            singleService.preview(original, actor),
          );
          const firstBody = request(first);
          const create =
            singleSales.createCustomerPoImportDraft.bind(singleSales);
          let committedId = '';
          jest
            .spyOn(singleSales, 'createCustomerPoImportDraft')
            .mockImplementationOnce(async (...args) => {
              const created = await create(...args);
              committedId = created.order.id;
              throw new Error(
                'synthetic response loss after single-connection native commit',
              );
            });
          await expect(
            singleScope(() => singleService.apply(firstBody, uploads, actor)),
          ).rejects.toThrow('synthetic response loss');
          expect(committedId).not.toBe('');
          expect(
            await singleScope(() =>
              db.attachment.count({
                where: {
                  tenantId,
                  entityType: 'sales_order',
                  entityId: committedId,
                },
              }),
            ),
          ).toBe(0);
          expect(
            (
              await singleScope(() =>
                singleService.lookup(first.previewId, actor),
              )
            ).canonicalEntities,
          ).toEqual([
            {
              slot: 'order',
              entityType: 'sales_order',
              entityId: committedId,
              externalReference: original.sourceReference,
            },
          ]);
          jest.restoreAllMocks();
          const reselected = [...uploads]
            .reverse()
            .map((source) => ({ ...source, fileId: randomUUID() }));
          const secondBody = { ...original, files: input(reselected).files };
          const second = await singleScope(() =>
            singleService.preview(secondBody, otherActor),
          );
          expect(second).toMatchObject({
            canApply: true,
            status: 'existing_draft',
          });
          const found = await singleScope(() =>
            singleService.apply(request(second), reselected, otherActor),
          );
          expect(found.counts.found).toBe(1);
          expect(found.canonicalEntities[0]!.entityId).toBe(committedId);
          await assertOne(found, 2);
          await singleScope(() =>
            db.externalIntakePreview.updateMany({
              where: { tenantId, id: first.previewId },
              data: { leaseUntil: new Date(Date.now() - 1) },
            }),
          );
          const recovered = await singleScope(() =>
            singleService.apply(firstBody, uploads, actor),
          );
          expect(recovered.canonicalEntities).toEqual(found.canonicalEntities);
          expect(
            recovered.files.map((source) => source.attachmentId).sort(),
          ).toEqual(found.files.map((source) => source.attachmentId).sort());
          await assertOne(recovered, 2);
        } finally {
          if (singlePrisma) await singlePrisma.$disconnect();
          if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
          else process.env.DATABASE_URL = savedDatabaseUrl;
        }
      }));
  });

  describe('recovery after interruption', () => {
    it('rolls back the native order when the reviewed checkpoint fails before originals, then recovers', async () =>
      scoped(async () => {
        const original = input();
        const p = await preview(original);
        const body = request(p);
        jest
          .spyOn(intake, 'checkpointCanonical')
          .mockRejectedValueOnce(
            new Error('synthetic atomic checkpoint failure'),
          );
        await expect(apply(body)).rejects.toThrow(
          'synthetic atomic checkpoint failure',
        );
        const existing = await prisma.salesOrder.findFirst({
          where: { tenantId, sourceReference: original.sourceReference },
        });
        expect(existing).toBeNull();
        expect(await lookup(p.previewId)).toMatchObject({
          ledgerStatus: 'applying',
          canonicalEntities: [],
          receipt: null,
        });
        await expireLease(p.previewId);
        jest.restoreAllMocks();
        await restart();
        const receipt = await apply(body);
        expect(receipt.counts.created).toBe(1);
        await assertOne(receipt);
      }));
    it('binds file descriptors at native commit so a renamed same-byte preview cannot take over an interrupted recovery', async () =>
      scoped(async () => {
        const uploads = sources();
        const original = input(uploads);
        const first = await preview(original);
        const body = request(first);
        const create = sales.createCustomerPoImportDraft.bind(sales);
        let committedOrderId = '';
        let originalCountAtResponseLoss: number | undefined;
        jest
          .spyOn(sales, 'createCustomerPoImportDraft')
          .mockImplementationOnce(async (...args) => {
            const created = await create(...args);
            committedOrderId = created.order.id;
            originalCountAtResponseLoss = await originalsOn(committedOrderId);
            throw new Error('synthetic response loss after real native commit');
          });
        await expect(apply(body, uploads)).rejects.toThrow();
        expect(committedOrderId).not.toBe('');
        expect(originalCountAtResponseLoss).toBe(0);
        expect(
          await prisma.salesOrder.findFirst({
            where: { tenantId, id: committedOrderId },
          }),
        ).toMatchObject({
          id: committedOrderId,
          sourceReference: original.sourceReference,
          status: 'draft',
        });
        expect(await originalsOn(committedOrderId)).toBe(0);
        jest.restoreAllMocks();

        const renamedUploads = [
          {
            fileId: randomUUID(),
            file: file('Synthetic original', 'renamed.txt'),
          },
        ];
        const renamed = { ...original, files: input(renamedUploads).files };
        const second = await preview(renamed, otherActor);
        expect(second).toMatchObject({ status: 'conflict', canApply: false });
        await expect(
          apply(request(second), renamedUploads, otherActor),
        ).rejects.toMatchObject({ status: 409 });
        expect(await originalsOn(committedOrderId)).toBe(0);

        await expireLease(first.previewId);
        await restart();
        const recovering = await lookup(first.previewId);
        expect(recovering).toMatchObject({
          ledgerStatus: 'applying',
          receipt: null,
        });
        expect(recovering.input.files).toEqual(original.files);
        const receipt = await apply(body, uploads);
        expect(receipt.canonicalEntities[0]!.entityId).toBe(committedOrderId);
        expect(receipt.files[0]).toMatchObject(original.files[0]!);
        await assertOne(receipt);
      }));
    it('resumes partial file storage after a cold restart on the same draft with the exact package', async () =>
      scoped(async () => {
        const uploads = [
          { fileId: 'one', file: file('one', 'one.txt') },
          { fileId: 'two', file: file('two', 'two.txt') },
        ];
        const original = input(uploads);
        const p = await preview(original);
        const body = request(p);
        const actualWrite = fs.writeFileSync;
        let interrupted = false;
        jest.spyOn(fs, 'writeFileSync').mockImplementation(((
          target: fs.PathOrFileDescriptor,
          bytes: any,
          options?: any,
        ) => {
          if (
            !interrupted &&
            Buffer.isBuffer(bytes) &&
            bytes.equals(Buffer.from('two'))
          ) {
            interrupted = true;
            throw new Error('synthetic filesystem interruption');
          }
          return actualWrite(target, bytes, options);
        }) as typeof fs.writeFileSync);
        await expect(apply(body, uploads)).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'CUSTOMER_PO_IMPORT_SOURCE_ATTACHMENT_PENDING',
            previewId: p.previewId,
          }),
        });
        const recovering = await lookup(p.previewId);
        expect(recovering.receipt).toBeNull();
        const row = await prisma.externalIntakePreview.findFirst({
          where: { tenantId, id: p.previewId },
        });
        expect(row!.canonicalJson).toHaveLength(1);
        expect(recovering.canonicalEntities).toEqual(row!.canonicalJson);
        jest.restoreAllMocks();
        await expireLease(p.previewId);
        await restart();
        const receipt = await apply(body, uploads);
        await assertOne(receipt, 2);
        expect(receipt.canonicalEntities).toEqual(row!.canonicalJson);
      }));
    it('refuses a final receipt while stored bytes are corrupt, then recovers the same originals', async () =>
      scoped(async () => {
        const p = await preview(input());
        const body = request(p);
        const complete = intake.completeApply.bind(intake);
        let corruptedPath = '';
        jest
          .spyOn(intake, 'completeApply')
          .mockImplementationOnce(async (...args) => {
            const original = await prisma.attachment.findFirst({
              where: { tenantId, id: args[2].sourceFiles[0]!.attachmentId },
            });
            corruptedPath = original!.storageKey!;
            fs.writeFileSync(
              corruptedPath,
              Buffer.alloc(original!.fileSize, 0),
            );
            return complete(...args);
          });
        await expect(apply(body)).rejects.toThrow();
        expect((await lookup(p.previewId)).receipt).toBeNull();
        fs.writeFileSync(corruptedPath, file().buffer);
        jest.restoreAllMocks();
        await expireLease(p.previewId);
        await restart();
        const receipt = await apply(body);
        await assertOne(receipt);
      }));
  });

  describe('executed sources become read-only history', () => {
    it('archives an executed source as one visible historical order with immutable evidence and no current projections, and refuses unknown execution', async () =>
      scoped(async () => {
        const uploads = [
          {
            fileId: 'original',
            file: file(
              'Synthetic executed PO: 4 pcs at USD 12.50; paid',
              'executed.txt',
            ),
          },
        ];
        const body = input(uploads);
        body.executionAssessment = 'executed';
        body.sourceIssuedAt = '2020-02-29';
        body.sourceFacts = {
          customerParty: 'Literal historical customer',
          supplierParty: 'Literal historical supplier',
          declaredGoodsTotal: '50.000',
          declaredTotal: '60.00',
          taxAmount: '10.00',
          paymentAssessment: 'paid',
        };
        const expectedInput = JSON.parse(JSON.stringify(body));
        const p = await preview(body);
        expect(p).toMatchObject({ status: 'ready', canApply: true });
        const applyRequest = request(p);
        const receipt = await apply(applyRequest, uploads);
        expect(receipt.counts).toEqual({
          created: 1,
          found: 0,
          unmatched: 1,
          skipped: 0,
        });
        expect(receipt.canonicalEntities).toHaveLength(1);
        const id = receipt.canonicalEntities[0]!.entityId;
        expect(receipt.canonicalEntities[0]).toMatchObject({
          entityType: 'sales_order',
          externalReference: body.sourceReference,
        });
        expect(receipt.links).toEqual([
          expect.objectContaining({ entityId: id, href: expect.any(String) }),
        ]);
        // Exercise SQL -> native cache loading as well as the initial command.
        await restart();
        const order = await prisma.salesOrder.findFirstOrThrow({
          where: { tenantId, id },
        });
        expect(order).toMatchObject({
          origin: 'external_history',
          status: 'historical_executed',
          companyId: customerId,
          sourceType: 'customer_purchase_order',
          sourceReference: body.sourceReference,
          sourceIssuedAt: new Date('2020-02-29T00:00:00.000Z'),
          promisedDate: '',
          confirmedAt: null,
          confirmedByUserId: null,
          lockedPricesJson: null,
          pricesLockedAt: null,
          linkedQuotationId: null,
          linkedQuotationNo: '',
          linkedRfqNo: '',
          sourceQuotationRevisionId: null,
          sourceQuotationRevisionNo: null,
          qbId: null,
          plannedMarginPct: null,
          actualMarginPct: null,
        });
        const workspace = await sales.getSalesOrderWorkspace(id, actor);
        expect(workspace.order).toMatchObject({
          id,
          origin: 'external_history',
          status: 'historical_executed',
        });
        expect(workspace.lines).toEqual([
          expect.objectContaining({
            productId: null,
            requestedText: 'Synthetic unmatched original SKU',
            quantity: 4,
            unitPrice: 'USD 12.50',
            reservedQty: 0,
            procuredQty: 0,
            shippedQty: 0,
            deliveredQty: 0,
            openQty: 0,
            backOrderQty: 0,
          }),
        ]);
        expect(workspace.fulfillment).toEqual({
          reservedQty: 0,
          procuredQty: 0,
          deliveredQty: 0,
          openQty: 0,
        });
        expect(order.linesJson).toEqual(workspace.lines);
        expect(order.fulfillmentJson).toEqual(workspace.fulfillment);
        expect(workspace.linkedQuotation).toBeNull();
        expect(workspace.linkedShipments).toEqual([]);
        expect(await sales.listSalesOrders(order.orderNo)).toEqual([
          expect.objectContaining({
            id,
            origin: 'external_history',
            status: 'historical_executed',
          }),
        ]);
        const saved = await prisma.externalIntakePreview.findFirstOrThrow({
          where: { tenantId, id: p.previewId },
        });
        expect(saved.inputJson).toMatchObject(expectedInput);
        expect(saved.receiptJson).toEqual(receipt);
        expect(saved.canonicalJson).toEqual(receipt.canonicalEntities);
        await expect(
          prisma.externalIntakePreview.updateMany({
            where: { tenantId, id: p.previewId },
            data: { inputJson: { altered: true } },
          }),
        ).rejects.toThrow();
        await expect(
          prisma.externalIntakePreview.updateMany({
            where: { tenantId, id: p.previewId },
            data: { receiptJson: { altered: true } },
          }),
        ).rejects.toThrow();
        expect(await apply(applyRequest, [])).toEqual(receipt);
        expect((await lookup(p.previewId)).receipt).toEqual(receipt);
        const originals = await prisma.attachment.findMany({
          where: { tenantId, entityType: 'sales_order', entityId: id },
        });
        expect(originals).toHaveLength(1);
        expect(originals[0]).toMatchObject({
          id: receipt.files[0]!.attachmentId,
          uploadState: 'ready',
          fileName: 'executed.txt',
          mimeType: 'text/plain',
          fileSize: uploads[0]!.file.size,
          contentHash: body.files[0]!.contentHash,
        });
        expect(fs.readFileSync(originals[0]!.storageKey!)).toEqual(
          uploads[0]!.file.buffer,
        );
        expect(
          await ordersWithSourceIdentity(order.sourceReferenceNormalized),
        ).toBe(1);
        // Existing downstream collaborators in restart() are fixtures. These are
        // real DB absence checks, not full HTTP/provider/consumer coverage.
        const projections = await scoped(async () => ({
          demand: await prisma.procDemandGroup.count({ where: { tenantId } }),
          balances: await prisma.finBalanceEntry.count({ where: { tenantId } }),
          tasks: await prisma.task.count({ where: { tenantId } }),
          allocations: await prisma.logInventoryAllocation.count({
            where: { tenantId },
          }),
          movements: await prisma.logInventoryMovement.count({
            where: { tenantId },
          }),
          shipments: await prisma.logShipment.count({ where: { tenantId } }),
          mail: await prisma.emailSentLog.count({ where: { tenantId } }),
          fiscal: await prisma.fiscalDocumentOperation.count({
            where: { tenantId },
          }),
          margins: await prisma.finMarginSnapshot.count({
            where: { tenantId },
          }),
          rfqs: await prisma.salesRfq.count({ where: { tenantId } }),
          quotations: await prisma.salesQuotation.count({
            where: { tenantId },
          }),
          offers: await prisma.procSupplierOffer.count({ where: { tenantId } }),
          awards: await prisma.procDemandAward.count({ where: { tenantId } }),
        }));
        expect(projections).toEqual({
          demand: 0,
          balances: 0,
          tasks: 0,
          allocations: 0,
          movements: 0,
          shipments: 0,
          mail: 0,
          fiscal: 0,
          margins: 0,
          rfqs: 0,
          quotations: 0,
          offers: 0,
          awards: 0,
        });

        const unknown = await preview({
          ...input(),
          executionAssessment: 'unknown',
        });
        expect(unknown).toMatchObject({
          status: 'unsupported',
          canApply: false,
        });
        await expect(apply(request(unknown))).rejects.toMatchObject({
          status: 409,
        });
        expect(await ordersWithSource(unknown.purchaseOrder.number)).toBe(0);
      }));
    it('conflicts a historical intent with another actor active draft under the same normalized identity, without converting or duplicating it', async () =>
      scoped(async () => {
        const body = input();
        const activePreview = await preview(body);
        const activeReceipt = await apply(request(activePreview));
        const id = activeReceipt.canonicalEntities[0]!.entityId;
        const before = await prisma.salesOrder.findFirstOrThrow({
          where: { tenantId, id },
        });
        const history = await preview(
          {
            ...body,
            sourceReference: `  ${body.sourceReference.toLowerCase()}  `,
            executionAssessment: 'executed',
          },
          otherActor,
        );
        expect(history).toMatchObject({
          status: 'conflict',
          canApply: false,
          existingOrder: { id, status: 'draft' },
        });
        await expect(
          apply(request(history), sources(), otherActor),
        ).rejects.toMatchObject({ status: 409 });
        await restart();
        expect(
          await prisma.salesOrder.findMany({
            where: {
              tenantId,
              companyId: customerId,
              sourceType: 'customer_purchase_order',
              sourceReferenceNormalized: before.sourceReferenceNormalized,
            },
          }),
        ).toEqual([before]);
        expect(
          (await sales.getSalesOrderWorkspace(id, actor)).order,
        ).toMatchObject({
          id,
          origin: 'direct',
          status: 'draft',
        });
        expect((await lookup(activePreview.previewId)).receipt).toEqual(
          activeReceipt,
        );
        expect(
          (await lookup(history.previewId, otherActor)).receipt,
        ).toBeNull();
        await assertOne(activeReceipt);
      }));
    it('converges racing actors on one history with immutable facts, refuses ordinary attachments, and hides it from current reports and portal lists while keeping price history', async () =>
      scoped(async () => {
        const body = historicalInput();
        body.sourceFacts = {
          paymentAssessment: 'paid',
          deliveryAssessment: 'delivered',
        };
        const first = await preview(body);
        const second = await preview(body, otherActor);
        const { receipts, commands } = await raceToReceipts(
          [first, second],
          [actor, otherActor],
        );
        expect(receipts[0]!.canonicalEntities).toEqual(
          receipts[1]!.canonicalEntities,
        );
        const id = receipts[0]!.canonicalEntities[0]!.entityId;
        const row = await prisma.salesOrder.findFirstOrThrow({
          where: { tenantId, id },
        });
        expect(row.historicalFactsJson).toMatchObject({
          executionAssessment: 'executed',
          paymentAssessment: 'paid',
          deliveryAssessment: 'delivered',
          source: { sourceIssuedAt: body.sourceIssuedAt },
        });
        await expect(
          prisma.salesOrder.update({
            where: { id },
            data: { historicalFactsJson: { altered: true } },
          }),
        ).rejects.toThrow();
        await expect(
          prisma.salesOrder.update({
            where: { id },
            data: { origin: 'direct', status: 'draft' },
          }),
        ).rejects.toThrow();
        expect(
          await ordersWithSourceIdentity(row.sourceReferenceNormalized),
        ).toBe(1);
        await restart();
        expect(await apply(commands[0]!, [])).toEqual(receipts[0]);
        const changed = await preview(
          {
            ...body,
            sourceFacts: { ...body.sourceFacts, paymentAssessment: 'unpaid' },
          },
          otherActor,
        );
        expect(changed).toMatchObject({ status: 'conflict', canApply: false });
        const active = await preview({
          ...body,
          executionAssessment: 'not_executed',
        });
        expect(active).toMatchObject({ status: 'conflict', canApply: false });
        await expect(
          attachments.uploadBinary(
            { entityType: 'sales_order', entityId: id },
            file(),
            actor,
          ),
        ).rejects.toMatchObject({ status: 409 });
        await expect(
          attachments.deleteAttachment(
            receipts[0]!.files[0]!.attachmentId,
            actor,
          ),
        ).rejects.toMatchObject({ status: 409 });
        const sourceRow = await prisma.attachment.findFirstOrThrow({
          where: { tenantId, id: receipts[0]!.files[0]!.attachmentId },
        });
        expect(fs.readFileSync(sourceRow.storageKey!)).toEqual(
          sources()[0]!.file.buffer,
        );
        const reports = new ReportsService(
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          prisma,
          tenant,
        );
        const companies = new CompaniesService(prisma, {} as never, tenant);
        const portal = new PortalService(
          prisma,
          {} as never,
          {} as never,
          {} as never,
          tenant,
          {} as never,
        );
        const principal = {
          companyId: customerId,
          activeTenantId: tenantId,
        } as Parameters<PortalService['getMyOrders']>[0];
        expect((await reports.getSalesReport({})).lines).not.toEqual(
          expect.arrayContaining([
            expect.objectContaining({ orderNo: row.orderNo }),
          ]),
        );
        expect((await reports.getOpenObligationsReport()).lines).not.toEqual(
          expect.arrayContaining([
            expect.objectContaining({ orderNo: row.orderNo }),
          ]),
        );
        expect(
          (await companies.getCompanyPriceHistory(customerId)).items,
        ).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              orderNo: row.orderNo,
              date: row.sourceIssuedAt!.toISOString(),
              origin: 'external_history',
              sourceReference: body.sourceReference,
            }),
          ]),
        );
        expect((await portal.getMyOrders(principal)).items).not.toEqual(
          expect.arrayContaining([expect.objectContaining({ id })]),
        );
        expect(await portal.getMyOrder(id, principal)).toMatchObject({
          origin: 'external_history',
          pipeline: [],
          paymentSummary: { state: 'unavailable', source: null },
        });
      }));
    it('rolls a history back with its failed checkpoint and recovers pending originals after a cold restart', async () =>
      scoped(async () => {
        const body = historicalInput();
        const p = await preview(body);
        const req = request(p);
        jest
          .spyOn(intake, 'checkpointCanonical')
          .mockRejectedValueOnce(
            new Error('synthetic history checkpoint failure'),
          );
        await expect(apply(req)).rejects.toThrow(
          'synthetic history checkpoint failure',
        );
        expect(await ordersWithSource(body.sourceReference)).toBe(0);
        jest.restoreAllMocks();
        await expireLease(p.previewId);
        jest
          .spyOn(attachments, 'uploadBinary')
          .mockRejectedValueOnce(new Error('synthetic original interruption'));
        await expect(apply(req)).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'CUSTOMER_PO_IMPORT_SOURCE_ATTACHMENT_PENDING',
          }),
        });
        const pending = await lookup(p.previewId);
        expect(pending.receipt).toBeNull();
        expect(pending.canonicalEntities).toHaveLength(1);
        jest.restoreAllMocks();
        await expireLease(p.previewId);
        await restart();
        const receipt = await apply(req);
        expect(receipt.canonicalEntities).toEqual(pending.canonicalEntities);
        expect(receipt.files).toHaveLength(1);
        expect(await apply(req, [])).toEqual(receipt);
        expect(await ordersWithSource(body.sourceReference)).toBe(1);
      }));
    it('active and historical intents racing under one normalized identity leave exactly one order, never a conversion', async () =>
      scoped(async () => {
        const body = input();
        const active = await preview(body);
        const historical = await preview(
          {
            ...body,
            sourceReference: `  ${body.sourceReference.toLowerCase()}  `,
            executionAssessment: 'executed',
          },
          otherActor,
        );
        expect(active.canApply).toBe(true);
        expect(historical.canApply).toBe(true);
        const results = await Promise.allSettled([
          apply(request(active)),
          apply(request(historical), sources(), otherActor),
        ]);
        expect(
          results.filter((result) => result.status === 'fulfilled'),
        ).toHaveLength(1);
        const rejected = results.find((result) => result.status === 'rejected');
        expect(rejected).toMatchObject({
          status: 'rejected',
          reason: { status: 409 },
        });
        const winner = results.find((result) => result.status === 'fulfilled');
        if (!winner || winner.status !== 'fulfilled')
          throw new Error('Expected one canonical winner');
        const row = await prisma.salesOrder.findFirstOrThrow({
          where: { tenantId, id: winner.value.canonicalEntities[0]!.entityId },
        });
        expect(row).toMatchObject(
          results[0]!.status === 'fulfilled'
            ? { origin: 'direct', status: 'draft' }
            : { origin: 'external_history', status: 'historical_executed' },
        );
        expect(
          await ordersWithSourceIdentity(row.sourceReferenceNormalized),
        ).toBe(1);
      }));
    it('database checks accept valid active snapshots and refuse malformed snapshots and historical commitments on direct INSERT', async () =>
      scoped(async () => {
        const active = await apply(request(await preview(input())));
        const historical = await apply(
          request(await preview(historicalInput())),
        );
        const activeId = active.canonicalEntities[0]!.entityId;
        const historyId = historical.canonicalEntities[0]!.entityId;
        const template = await prisma.salesOrder.findFirstOrThrow({
          where: { tenantId, id: activeId },
        });
        // Fresh INSERTs exercise SQL checks, not the historical UPDATE trigger.
        // Identifiers come exclusively from the generated Prisma row.
        const columns = Object.keys(template);
        const insert = (
          sourceId: string,
          snapshot: string | null,
          overrides: Record<string, unknown> = {},
        ) => {
          const id = randomUUID();
          const reference = `SQL-${id}`;
          const changes = {
            ...overrides,
            id,
            orderNo: reference,
            sourceReference: reference,
            sourceReferenceNormalized: reference,
          };
          const data = JSON.stringify(changes);
          // Copy untouched columns physically: populate_record converts JSON null to SQL NULL.
          const values = columns.map((column) =>
            column === 'commitmentSnapshotJson'
              ? Prisma.sql`${snapshot}::jsonb`
              : Prisma.raw(
                  `${Object.prototype.hasOwnProperty.call(changes, column) ? 'candidate' : 'source'}."${column}"`,
                ),
          );
          return {
            id,
            operation: prisma.$executeRaw(Prisma.sql`
          INSERT INTO "sales_orders" (${Prisma.join(columns.map((column) => Prisma.raw(`"${column}"`)))})
          SELECT ${Prisma.join(values)}
          FROM "sales_orders" AS source
          CROSS JOIN LATERAL jsonb_populate_record(NULL::"sales_orders", to_jsonb(source) || ${data}::jsonb) AS candidate
          WHERE source."tenantId" = ${tenantId}::text AND source.id = ${sourceId}::uuid
        `),
          };
        };
        for (const snapshot of [null, '{}']) {
          const attempt = insert(activeId, snapshot);
          await expect(attempt.operation).resolves.toBe(1);
          expect(
            await prisma.salesOrder.count({
              where: { tenantId, id: attempt.id },
            }),
          ).toBe(1);
        }
        const denied = [
          {
            source: activeId,
            snapshot: 'null',
            overrides: {},
            constraint: 'sales_orders_commitment_snapshot_shape_check',
          },
          {
            source: activeId,
            snapshot: '[]',
            overrides: {},
            constraint: 'sales_orders_commitment_snapshot_shape_check',
          },
          {
            source: activeId,
            snapshot: '1',
            overrides: {},
            constraint: 'sales_orders_commitment_snapshot_shape_check',
          },
          {
            source: activeId,
            snapshot: '{}',
            overrides: { origin: 'unsupported_origin' },
            constraint: 'sales_orders_origin_check',
          },
          {
            source: historyId,
            snapshot: '{}',
            overrides: {},
            constraint: 'sales_orders_commitment_snapshot_shape_check',
          },
          {
            source: historyId,
            snapshot: 'null',
            overrides: { confirmedAt: '2026-10-01T00:00:00.000Z' },
            constraint: 'sales_order_history_source',
          },
          {
            source: historyId,
            snapshot: 'null',
            overrides: { confirmedByUserId: actor.id },
            constraint: 'sales_order_history_source',
          },
          {
            source: historyId,
            snapshot: 'null',
            overrides: { origin: 'direct' },
            constraint: 'sales_order_history_pair',
          },
          {
            source: historyId,
            snapshot: 'null',
            overrides: { status: 'draft' },
            constraint: 'sales_order_history_pair',
          },
        ];
        for (const example of denied) {
          const attempt = insert(
            example.source,
            example.snapshot,
            example.overrides,
          );
          await expect(attempt.operation).rejects.toThrow(example.constraint);
          expect(
            await prisma.salesOrder.count({
              where: { tenantId, id: attempt.id },
            }),
          ).toBe(0);
        }
        const absentHistorySnapshot = insert(historyId, null);
        await expect(absentHistorySnapshot.operation).resolves.toBe(1);
      }));
    it('replays a history with fresh line and file IDs across actors after a cold restart, changing nothing', async () =>
      scoped(async () => {
        const originals = sources();
        const body = historicalInput(input(originals));
        body.sourceFacts = {
          paymentAssessment: 'paid',
          deliveryAssessment: 'delivered',
        };
        const firstPreview = await preview(body);
        const firstRequest = request(firstPreview);
        const first = await apply(firstRequest, originals);
        const id = first.canonicalEntities[0]!.entityId;
        const before = await prisma.salesOrder.findFirstOrThrow({
          where: { tenantId, id },
        });
        const attachmentsBefore = await prisma.attachment.findMany({
          where: { tenantId, entityType: 'sales_order', entityId: id },
          orderBy: { id: 'asc' },
        });
        expect(before.historicalFactsJson).toMatchObject({
          source: { lines: body.lines },
        });
        await restart();
        const reselected = originals.map((original) => ({
          ...original,
          fileId: randomUUID(),
        }));
        const retry = {
          ...JSON.parse(JSON.stringify(body)),
          lines: body.lines.map((line) => ({ ...line, lineId: randomUUID() })),
          files: input(reselected).files,
        };
        expect(retry.lines[0]!.lineId).not.toBe(body.lines[0]!.lineId);
        expect(retry.files[0]!.fileId).not.toBe(body.files[0]!.fileId);
        const secondPreview = await preview(retry, otherActor);
        expect(secondPreview.canApply).toBe(true);
        const secondRequest = request(secondPreview);
        expect(secondRequest.operationKey).not.toBe(firstRequest.operationKey);
        const second = await apply(secondRequest, reselected, otherActor);
        expect(second.counts.found).toBe(1);
        expect(second.canonicalEntities).toEqual(first.canonicalEntities);
        expect(second.files.map((entry) => entry.attachmentId).sort()).toEqual(
          first.files.map((entry) => entry.attachmentId).sort(),
        );
        expect(
          await ordersWithSourceIdentity(before.sourceReferenceNormalized),
        ).toBe(1);
        expect(
          await prisma.salesOrder.findFirstOrThrow({ where: { tenantId, id } }),
        ).toEqual(before);
        const attachmentsAfter = await prisma.attachment.findMany({
          where: { tenantId, entityType: 'sales_order', entityId: id },
          orderBy: { id: 'asc' },
        });
        expect(attachmentsAfter).toEqual(attachmentsBefore);
        for (const attachment of attachmentsAfter) {
          expect(attachment.uploadState).toBe('ready');
          expect(fs.readFileSync(attachment.storageKey!)).toEqual(
            originals[0]!.file.buffer,
          );
        }
        await restart();
        expect(await apply(secondRequest, [], otherActor)).toEqual(second);
        expect(await apply(firstRequest, [])).toEqual(first);
      }));
  });

  it('binds only a selected documentary source, preserves reciprocal history and retries without changing native conversion', async () => {
    const editor: AuthUser = { ...actor, permissions: [
      ...actor.permissions, 'rfq.read', 'rfq.write', 'quotation.read', 'quotation.manage',
    ] };
    const links = new SalesOrderDocumentaryLinksService(prisma, tenant, new AuditService(prisma, tenant, { get: () => null } as never));
    const rfq = await scoped(() => prisma.salesRfq.create({ data: {
      tenantId, rfqNo: 'RFQ-DOCUMENTARY-1', requesterCompanyId: customerId, requesterCompanyName: 'Synthetic customer',
      responsibleUserName: editor.displayName, status: 'quoted', receivedAt: new Date(),
      lines: { create: { lineNo: 1, requestedText: 'Synthetic insert', productId, quantity: 4, uomCode: 'pcs' } },
    } }));
    const quote = await scoped(() => prisma.salesQuotation.create({ data: {
      tenantId, quotationNo: 'QT-2099-3104', linkedRfqId: rfq.id, linkedRfqNo: rfq.rfqNo,
      requesterCompanyId: customerId, requesterCompanyName: 'Synthetic customer', responsibleUserName: editor.displayName,
      status: 'draft', currentRevisionNo: 1, currencyCode: 'USD', totalAmount: '50', validUntil: '2099-11-10',
      revisionsJson: [], timelineJson: [],
    } }));
    const standaloneQuote = await scoped(() => prisma.salesQuotation.create({ data: {
      tenantId, quotationNo: 'QT-2099-3105', requesterCompanyId: customerId, requesterCompanyName: 'Synthetic customer',
      responsibleUserName: editor.displayName, status: 'draft', currentRevisionNo: 1, currencyCode: 'USD', totalAmount: '50',
      validUntil: '2099-11-10', revisionsJson: [], timelineJson: [],
    } }));
    expect(await scoped(() => links.suggest(editor, customerId, [], ['QT-2099-3105']))).toEqual([{
      quotationId: standaloneQuote.id, quotationNo: 'QT-2099-3105', eligible: false, evidence: 'quotation_reference', unavailable: 'quotation_without_rfq',
    }]);
    const source = input();
    source.lines = [{ ...source.lines[0]!, productId, uom: 'pcs' }];
    const matches = await preview(source, editor);
    expect(matches.reconciliation.documentaryCandidates).toEqual([
      expect.objectContaining({ rfqId: rfq.id, evidence: 'customer_and_lines' }),
    ]);
    const suggested = await preview({ ...source, documentaryQuoteReferences: ['QT-2099-3104'] }, editor);
    expect(suggested.reconciliation.documentaryCandidates).toEqual([
      expect.objectContaining({ rfqId: rfq.id, quotationId: quote.id, evidence: 'quotation_reference' }),
    ]);
    expect(await scoped(() => links.suggest(editor, null, source.lines, ['QT-2099-3104']))).toEqual([
      expect.objectContaining({ quotationId: quote.id, eligible: false }),
    ]);
    const unlinked = await apply(request(suggested), sources(), editor);
    const orderId = unlinked.canonicalEntities[0]!.entityId;
    expect(await scoped(() => links.getOrder(orderId, editor))).toMatchObject({ revision: 0, rfq: null });
    const pick = { rfqId: rfq.id, quotationId: quote.id };
    const reviewed = await preview({ ...source, documentaryQuoteReferences: ['QT-2099-3104'], documentaryLink: pick }, editor);
    const applyKey = request(reviewed);
    const linked = await apply(applyKey, sources(), editor);
    expect(linked.canonicalEntities[0]!.entityId).toBe(orderId);
    expect(await apply(applyKey, [], editor)).toEqual(linked);
    expect(await scoped(() => links.getOrder(orderId, editor))).toMatchObject({
      revision: 1, rfq: { id: rfq.id }, quotation: { id: quote.id }, history: [{ reason: 'Confirmed during customer PO import' }],
    });
    for (const [kind, id] of [['rfq', rfq.id], ['quotation', quote.id]] as const) {
      expect(await scoped(() => links.getRelatedOrders(kind, id, editor))).toEqual({ items: [expect.objectContaining({ id: orderId })] });
    }
    expect(await scoped(() => prisma.salesOrder.findFirstOrThrow({ where: { tenantId, id: orderId } }))).toMatchObject({
      companyId: customerId, origin: 'direct', linkedQuotationId: null, linkedRfqNo: '',
      sourceQuotationRevisionId: null, status: 'draft',
    });
    expect((await scoped(() => prisma.salesQuotation.findFirstOrThrow({ where: { tenantId, id: quote.id } }))).linkedSalesOrderJson).toBeNull();

    const another = await preview({
      ...source, sourceReference: `${source.sourceReference}-second`,
      documentaryQuoteReferences: ['QT-2099-3104'], documentaryLink: pick,
    }, editor);
    const anotherId = (await apply(request(another), sources(), editor)).canonicalEntities[0]!.entityId;
    expect(anotherId).not.toBe(orderId);
    expect((await scoped(() => links.getRelatedOrders('quotation', quote.id, editor))).items.map(order => order.id))
      .toEqual(expect.arrayContaining([orderId, anotherId]));

    const stale = await preview({
      ...source, sourceReference: `${source.sourceReference}-third`,
      documentaryQuoteReferences: ['QT-2099-3104'], documentaryLink: pick,
    }, editor);
    const reviewerWithoutQuoteAccess = { ...editor, permissions: editor.permissions.filter(p => !p.startsWith('quotation.')) };
    const staleReceipt = await apply(request(stale), sources(), reviewerWithoutQuoteAccess);
    expect(staleReceipt.entries).toContainEqual(expect.objectContaining({ outcome: 'skipped', reason: 'documentaryLinkReviewChanged' }));
    expect(staleReceipt.reconciliation.details.documentaryCandidates).toEqual([]);
    expect(await scoped(() => links.getOrder(staleReceipt.canonicalEntities[0]!.entityId, editor))).toMatchObject({ revision: 0, rfq: null });

    const rep: AuthUser = { ...editor, id: randomUUID(), roles: ['sales_manager'] };
    await scoped(() => prisma.crmCompany.updateMany({ where: { tenantId, id: customerId }, data: { managerUserId: rep.id } }));
    const otherBuyer = await scoped(() => prisma.crmCompany.create({ data: customerCompany(randomUUID(), tenantId, 'Synthetic buyer moved outside scope') }));
    const setQuoteBuyer = (companyId: string | null) => scoped(() => prisma.salesQuotation.updateMany({
      where: { tenantId, id: quote.id },
      data: { acceptedRevisionJson: companyId ? { revision: { participants: { buyerPayer: { companyId } } } } : Prisma.DbNull },
    }));
    try {
      expect(await scoped(() => links.getOrder(orderId, rep))).toMatchObject({ quotation: { id: quote.id }, history: [{ quotationId: quote.id }] });
      await setQuoteBuyer(otherBuyer.id);
      expect(await scoped(() => links.getOrder(orderId, rep))).toMatchObject({ quotation: null, canEdit: false, history: [] });
      expect(await scoped(() => links.getRelatedOrders('rfq', rfq.id, rep))).toEqual({ items: [] });
      await expect(scoped(() => links.getRelatedOrders('quotation', quote.id, rep))).rejects.toMatchObject({ status: 404 });
      // An actor with a newly restricted role retains access to their own import receipt but not to the now out-of-scope quote.
      await scoped(() => prisma.crmCompany.updateMany({ where: { tenantId, id: customerId }, data: { managerUserId: editor.id } }));
      const restrictedEditor: AuthUser = { ...editor, roles: ['sales_manager'] };
      expect((await lookup(reviewed.previewId, restrictedEditor)).receipt?.reconciliation.details.documentaryCandidates).toEqual([]);
      await scoped(() => prisma.crmCompany.updateMany({ where: { tenantId, id: customerId }, data: { managerUserId: rep.id } }));
    } finally {
      await setQuoteBuyer(null);
    }
    expect(await scoped(() => links.getOrder(orderId, rep))).toMatchObject({ quotation: { id: quote.id } });
    expect((await scoped(() => links.getRelatedOrders('quotation', quote.id, rep))).items).toHaveLength(2);
    const beforeNoOp = await scoped(() => links.getOrder(orderId, editor));
    const noOpKey = randomUUID();
    const noOp = { expectedRevision: 1, ...pick, reason: 'Already attached' };
    await expect(scoped(() => links.update(orderId, noOp, noOpKey, editor))).rejects.toMatchObject({
      status: 409, response: { code: 'DOCUMENTARY_LINK_UNCHANGED' },
    });
    await expect(scoped(() => links.update(orderId, noOp, noOpKey, editor))).rejects.toMatchObject({
      status: 409, response: { code: 'DOCUMENTARY_LINK_UNCHANGED' },
    });
    expect(await scoped(() => links.getOrder(orderId, editor))).toEqual(beforeNoOp);
    const detach = { expectedRevision: 1, rfqId: null, reason: 'Corrected source annotation' };
    const detachKey = randomUUID();
    await expect(scoped(() => links.update(orderId, detach, detachKey, actor))).rejects.toMatchObject({ status: 403 });
    await scoped(() => links.update(orderId, detach, detachKey, editor));
    const replay = await scoped(() => links.update(orderId, detach, detachKey, editor));
    await expect(scoped(() => links.update(orderId, noOp, noOpKey, editor))).rejects.toMatchObject({ status: 409 });
    await expect(scoped(() => links.update(orderId, { ...detach, reason: 'Different request' }, detachKey, editor)))
      .rejects.toMatchObject({ status: 409 });
    await setQuoteBuyer(otherBuyer.id);
    try {
      expect((await scoped(() => links.getOrder(orderId, rep))).history).toEqual([]);
      await scoped(() => prisma.crmCompany.updateMany({ where: { tenantId, id: customerId }, data: { managerUserId: editor.id } }));
      const restrictedEditor: AuthUser = { ...editor, roles: ['sales_manager'] };
      await expect(scoped(() => links.update(orderId, detach, detachKey, restrictedEditor))).rejects.toMatchObject({ status: 404 });
    } finally { await setQuoteBuyer(null); }
    const restrictedEditor: AuthUser = { ...editor, roles: ['sales_manager'] };
    expect((await scoped(() => links.update(orderId, detach, detachKey, restrictedEditor))).history).toHaveLength(2);
    expect(replay).toMatchObject({ revision: 2, rfq: null, history: [{ reason: detach.reason }, { revision: 1 }] });
    await expect(scoped(() => links.update(orderId, { ...detach, ...pick }, randomUUID(), editor))).rejects.toMatchObject({ status: 409 });
    const foreign = await tenant.run(foreignTenantId, () => prisma.salesRfq.create({ data: {
      tenantId: foreignTenantId, rfqNo: 'RFQ-DOCUMENTARY-FOREIGN', requesterCompanyId: foreignCustomerId,
      requesterCompanyName: 'Synthetic foreign customer', responsibleUserName: editor.displayName, status: 'quoted', receivedAt: new Date(),
    } }));
    await expect(scoped(() => links.update(orderId, { ...detach, expectedRevision: 2, rfqId: foreign.id }, randomUUID(), editor)))
      .rejects.toMatchObject({ status: 404 });
    expect(await scoped(() => links.getRelatedOrders('rfq', rfq.id, editor))).toEqual({ items: [expect.objectContaining({ id: anotherId })] });
    expect(await scoped(() => prisma.authAuditEvent.findMany({
      where: { tenantId, entityType: 'sales_order', entityId: orderId, action: { startsWith: 'sales_order.documentary_link_' } },
    }))).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'sales_order.documentary_link_attached' }),
      expect.objectContaining({ action: 'sales_order.documentary_link_detached' }),
    ]));
  });

});

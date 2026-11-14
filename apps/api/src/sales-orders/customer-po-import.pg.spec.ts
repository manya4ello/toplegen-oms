import { randomUUID, createHash } from 'node:crypto';
import fs = require('node:fs');
import * as os from 'node:os';
import * as path from 'node:path';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { AuditService } from '../users/audit.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { ExternalIntakeService } from '../external-intake/external-intake.service';
import { SalesOrdersService } from './sales-orders.service';
import { CustomerPoImportService } from './customer-po-import.service';
import { CustomerPoImportController } from './customer-po-import.controller';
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
    const service = new CustomerPoImportService(sales, db, attachments, intake);
    return { sales, attachments, intake, service };
  }
  async function restart() {
    ({ sales, attachments, intake, service } = composeServices(prisma, tenant));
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
});

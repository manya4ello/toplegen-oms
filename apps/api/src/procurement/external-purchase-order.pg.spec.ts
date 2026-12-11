import { DirectTradeDraftService } from './direct-trade-draft.service';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { AuditService } from '../users/audit.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import { TasksService } from '../tasks/tasks.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { ExternalIntakeService } from '../external-intake/external-intake.service';
import type {
  IntakeApplyRequest,
  IntakeMultipartSource,
} from '../external-intake/external-intake.types';
import { Test } from '@nestjs/testing';
import { Type, UnauthorizedException } from '@nestjs/common';
import http from 'supertest';
import { AuthService } from '../auth/auth.service';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequestContextService } from '../common/request-context.service';
import { EmailConnectionService } from '../email/email-connection.service';
import { ProcurementService } from './procurement.service';
import { ProcurementController } from './procurement.controller';
import { PurchaseOrderCommitmentService } from './purchase-order-commitment.service';
import { ExternalPurchaseOrderService } from './external-purchase-order.service';
import type { ExternalPurchaseOrderInput } from './external-purchase-order.types';

// Required suite: a missing flag/URL is a harness failure, never a required skip.
// Root supplies and destroys the disposable PG database. Immutable evidence stays.
describe('external supplier purchase order import on real PostgreSQL', () => {
  jest.setTimeout(120_000);
  const tenant = new TenantContextService();
  const tenantId = randomUUID();
  const foreignTenantId = randomUUID();
  const supplierId = randomUUID();
  const productId = randomUUID();
  const foreignSupplierId = randomUUID();
  const scoped = <T>(work: () => Promise<T>) => tenant.run(tenantId, work);
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: `supplier-po-${randomUUID()}`,
    displayName: 'Synthetic purchaser',
    roles: ['purchaser'],
    permissions: [
      'inbox.read',
      'purchase_order.read',
      'purchase_order.write',
      'tasks.read',
      'tasks.write',
      'inventory.read',
      'inventory.write',
      'pricing.cost.read',
      'pricing.supplier_terms.read',
    ],
  };
  const otherActor: AuthUser = {
    ...actor,
    id: randomUUID(),
    login: `supplier-po-${randomUUID()}`,
  };
  const savedEnv = Object.fromEntries(
    [
      'DATABASE_URL',
      'DATABASE_AUTO_CONNECT',
      'DATABASE_BASELINE_SEED',
      'TENANT_GUARD_GLOBAL',
      'UPLOADS_DIR',
    ].map((key) => [key, process.env[key]]),
  );
  let prisma: PrismaService;
  let uploadsDir: string;
  let audit: AuditService;
  let attachments: AttachmentsService;
  let intake: ExternalIntakeService;
  let procurement: ProcurementService;
  let commitment: PurchaseOrderCommitmentService;
  let service: ExternalPurchaseOrderService;
  const alerts = {
    createAlert: jest.fn().mockResolvedValue(undefined),
    resolveByEntity: jest.fn().mockResolvedValue(undefined),
  };
  function restart() {
    audit = new AuditService(prisma, tenant, { get: () => undefined } as never);
    const handoffs = new HandoffsService(prisma, tenant, audit);
    const tasks = new TasksService(prisma, tenant, audit, handoffs);
    attachments = new AttachmentsService(
      prisma,
      audit,
      tenant,
      undefined,
      new EmailConnectorAccessService(prisma),
    );
    intake = new ExternalIntakeService(prisma, tenant, attachments);
    procurement = new ProcurementService(
      {} as never,
      prisma,
      audit,
      alerts as never,
      tenant,
      handoffs,
      {} as never,
    );
    commitment = new PurchaseOrderCommitmentService(
      prisma,
      tenant,
      audit,
      tasks,
      alerts as never,
    );
    service = new ExternalPurchaseOrderService(
      prisma,
      tenant,
      intake,
      attachments,
      procurement,
      commitment,
      audit,
    );
  }
  function uploads(
    text = 'Synthetic original supplier issued PO',
    fileName = 'original.txt',
  ): IntakeMultipartSource[] {
    const buffer = Buffer.from(text);
    return [
      {
        fileId: 'original',
        file: {
          originalname: fileName,
          mimetype: 'text/plain',
          size: buffer.length,
          buffer,
        } as Express.Multer.File,
      },
    ];
  }
  function input(files = uploads()): ExternalPurchaseOrderInput {
    return {
      supplierCompanyId: supplierId,
      sourceReference: `SUPPLIER / ${randomUUID()}`,
      sourceIssuedAt: '2026-09-07',
      executionAssessment: 'issued',
      currencyCode: 'EUR',
      paymentTerms: 'Net 30',
      incoterm: 'EXW',
      promisedDate: '2026-11-15',
      assertions: {
        paid: true,
        invoiceNumber: 'Literal invoice assertion; not settlement',
      },
      lines: [
        {
          lineId: 'unknown',
          requestedText: 'Unknown source SKU',
          productId: null,
          quantity: '2.000000',
          unitPrice: '1.123456',
          uom: 'pcs',
        },
      ],
      files: files.map((source) => ({
        fileId: source.fileId,
        fileName: source.file.originalname,
        mimeType: source.file.mimetype,
        fileSize: source.file.size,
        contentHash: createHash('sha256')
          .update(source.file.buffer)
          .digest('hex'),
      })),
    };
  }
  type Preview = Awaited<ReturnType<ExternalPurchaseOrderService['preview']>>;
  function request(
    preview: Preview,
    operationKey = randomUUID(),
  ): IntakeApplyRequest {
    return {
      previewId: preview.previewId,
      previewHash: preview.previewHash,
      operationKey,
      acknowledgedLineIds: preview.unmatchedLines.map((line) => line.lineId),
    };
  }
  const preview = (body: ExternalPurchaseOrderInput, user = actor) =>
    scoped(() => service.preview(body, user));
  const apply = (body: IntakeApplyRequest, files = uploads(), user = actor) =>
    scoped(() => service.apply(body, files, user));
  async function create(body = input(), files = uploads()) {
    const reviewed = await preview(body);
    const command = request(reviewed);
    const receipt = await apply(command, files);
    return {
      reviewed,
      command,
      receipt,
      id: receipt.canonicalEntities[0].entityId,
    };
  }
  const order = (id: string) =>
    scoped(() =>
      prisma.procPurchaseOrder.findFirstOrThrow({
        where: { tenantId, id },
        include: { lines: true },
      }),
    );
  const expireLease = (id: string) =>
    scoped(() =>
      prisma.externalIntakePreview.updateMany({
        where: { tenantId, id },
        data: { leaseUntil: new Date(Date.now() - 1) },
      }),
    );
  async function effects(id: string) {
    return scoped(async () => ({
      tasks: await prisma.task.count({
        where: { tenantId, sourceType: 'purchase_order', sourceId: id },
      }),
      payables: await prisma.finBalanceEntry.count({
        where: { tenantId, sourcePurchaseOrderId: id },
      }),
      financeEvents: await prisma.finBalanceEvent.count({
        where: { tenantId, sourceId: id },
      }),
      communications: await prisma.procPurchaseOrderCommunication.count({
        where: { tenantId, purchaseOrderId: id },
      }),
      shipments: await prisma.logShipment.count({
        where: { tenantId, sourcePurchaseOrderId: id },
      }),
      movements: await prisma.logInventoryMovement.count({
        where: { tenantId },
      }),
      offers: await prisma.procSupplierOffer.count({ where: { tenantId } }),
      demands: await prisma.procDemandGroup.count({ where: { tenantId } }),
    }));
  }
  beforeAll(async () => {
    if (
      process.env.FEAT136_SUPPLIER_PO_PG_TESTS !== 'true' ||
      !process.env.TEST_POSTGRES_URL
    )
      throw new Error(
        'Requires FEAT136_SUPPLIER_PO_PG_TESTS=true and disposable TEST_POSTGRES_URL',
      );
    const url = new URL(process.env.TEST_POSTGRES_URL);
    url.searchParams.set('connection_limit', '1');
    url.searchParams.set('pool_timeout', '2');
    process.env.DATABASE_URL = url.toString();
    process.env.DATABASE_AUTO_CONNECT = 'true';
    process.env.DATABASE_BASELINE_SEED = 'false';
    process.env.TENANT_GUARD_GLOBAL = 'true';
    uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'external-po-'));
    process.env.UPLOADS_DIR = uploadsDir;
    prisma = wrapPrismaServiceWithTenantGuard(new PrismaService(tenant));
    expect(await prisma.connectIfConfigured()).toBe(true);
    for (const id of [tenantId, foreignTenantId])
      await tenant.run(id, () =>
        prisma.tenant.create({
          data: {
            id,
            name: 'Disposable synthetic tenant',
            slug: `external-po-${id}`,
            trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
            isTestTenant: true,
            storageQuotaBytes: 100_000_000n,
          },
        }),
      );
    await scoped(async () => {
      await prisma.authUser.createMany({
        data: [actor, otherActor].map((user) => ({
          id: user.id,
          tenantId,
          login: user.login,
          displayName: user.displayName,
          rolesJson: user.roles,
          permissionsJson: user.permissions,
          isActive: true,
        })),
      });
      await prisma.crmCompany.create({
        data: {
          id: supplierId,
          tenantId,
          legalName: 'Synthetic supplier',
          displayName: 'Synthetic supplier',
          isActive: true,
          roles: { create: { roleType: 'supplier' } },
        },
      });
      await prisma.catalogProduct.create({
        data: {
          id: productId,
          tenantId,
          defaultName: 'Canonical part',
          baseUomCode: 'pcs',
          lifecycleStatus: 'active',
          isActive: true,
        },
      });
    });
    await tenant.run(foreignTenantId, () =>
      prisma.crmCompany.create({
        data: {
          id: foreignSupplierId,
          tenantId: foreignTenantId,
          legalName: 'Foreign supplier',
          displayName: 'Foreign supplier',
          roles: { create: { roleType: 'supplier' } },
        },
      }),
    );
    restart();
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    if (prisma)
      await scoped(async () => {
        await prisma.crmCompany.updateMany({
          where: { id: supplierId, tenantId },
          data: { isActive: true, managerUserId: null },
        });
        await prisma.catalogProduct.updateMany({
          where: { id: productId, tenantId },
          data: { isActive: true },
        });
        await prisma.authUser.updateMany({
          where: { id: actor.id, tenantId },
          data: { isActive: true, rolesJson: actor.roles },
        });
      });
  });
  afterAll(async () => {
    if (prisma) await prisma.$disconnect();
    // Only the owned mkdtemp directory is removed. Durable DB proof belongs to root.
    if (
      uploadsDir &&
      path.dirname(uploadsDir) === os.tmpdir() &&
      path.basename(uploadsDir).startsWith('external-po-')
    )
      fs.rmSync(uploadsDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const copyOf = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const ordersWithSource = (externalSourceReference: string) =>
    scoped(() =>
      prisma.procPurchaseOrder.count({
        where: { tenantId, externalSourceReference },
      }),
    );
  const filesOn = (entityId: string) =>
    scoped(() => prisma.attachment.count({ where: { tenantId, entityId } }));
  const setActorActive = (isActive: boolean) =>
    scoped(() =>
      prisma.authUser.update({ where: { id: actor.id }, data: { isActive } }),
    );
  const setSupplierActive = (isActive: boolean) =>
    scoped(() =>
      prisma.crmCompany.update({
        where: { id: supplierId },
        data: { isActive },
      }),
    );
  const noEffects = {
    tasks: 0,
    payables: 0,
    financeEvents: 0,
    communications: 0,
    shipments: 0,
    movements: 0,
    offers: 0,
    demands: 0,
  };
  const legacyPurchaseOrder = (
    poNo: string,
    terms: {
      totalAmount: string;
      currencyCode: string;
      paymentTerms: string;
      incoterm: string;
      nextAction: string;
    },
  ) =>
    scoped(() =>
      prisma.procPurchaseOrder.create({
        data: {
          tenantId,
          poNo,
          origin: 'external_document',
          status: 'sent',
          supplierCompanyId: supplierId,
          supplierCompanyName: 'Synthetic supplier',
          responsibleUser: actor.displayName,
          linkedOrderNo: '',
          etaDate: '',
          linesJson: [],
          linkedSalesOrderJson: Prisma.JsonNull,
          sourceOfferJson: Prisma.JsonNull,
          linkedShipmentsJson: [],
          timelineJson: [],
          ...terms,
        },
      }),
    );
  const confirmation = (lineId: string, quantity = 2) => ({
    expectedRevision: 1,
    paymentTerms: 'Net 30',
    incoterm: 'EXW',
    channel: 'email' as const,
    counterparty: 'supplier@example.test',
    occurredAt: '2026-10-08T12:00:00Z',
    externalRef: 'Explicit supplier confirmation',
    lines: [{ lineId, confirmedQty: quantity }],
  });
  // A real inbound email original: connector, thread, message, stored bytes and sealed manifest.
  async function seedMailboxOriginal(
    file: Express.Multer.File,
    contentHash: string,
    mailbox: { organizationGrantee?: AuthUser },
  ) {
    const owner = mailbox.organizationGrantee ?? actor;
    const attachmentId = randomUUID();
    const manifestId = randomUUID();
    const threadId = randomUUID();
    const messageId = randomUUID();
    const sourcePath = path.join(uploadsDir, `${attachmentId}.txt`);
    fs.writeFileSync(sourcePath, file.buffer);
    const connector = await scoped(() =>
      prisma.emailConnector.create({
        data: {
          tenantId,
          provider: 'GOOGLE',
          providerMailboxId: randomUUID(),
          ...(mailbox.organizationGrantee
            ? {
                canonicalEmail: 'organization@example.test',
                ownership: 'ORGANIZATION',
              }
            : {
                providerTenantId: 'synthetic-tenant',
                canonicalEmail: 'synthetic@example.test',
                ownership: 'PERSONAL',
                personalOwnerUserId: actor.id,
              }),
        },
      }),
    );
    const grant = mailbox.organizationGrantee
      ? await scoped(() =>
          prisma.emailConnectorGrant.create({
            data: {
              tenantId,
              connectorId: connector.id,
              userId: owner.id,
              canRead: true,
              isActive: true,
            },
          }),
        )
      : null;
    await scoped(() =>
      prisma.$transaction(async (tx) => {
        await tx.salesIntakeThread.create({
          data: {
            id: threadId,
            tenantId,
            sourceType: 'email',
            subject: 'Synthetic original',
            status: 'new',
            ownerUserId: owner.id,
          },
        });
        await tx.salesIntakeMessage.create({
          data: {
            id: messageId,
            threadId,
            direction: 'incoming',
            bodyText: 'Original attached',
            receivedAt: new Date(),
            channel: 'email',
            connectorId: connector.id,
            emailAttachmentDescriptorHash: contentHash,
            emailAttachmentDescriptorCount: 1,
            emailAttachmentDeclaredTotalSize: BigInt(file.size),
            emailAttachmentDescriptorSealedAt: new Date(),
            emailAttachmentDescriptorStatus: 'accepted',
          },
        });
        await tx.attachment.create({
          data: {
            id: attachmentId,
            tenantId,
            entityType: 'sales_intake_message',
            entityId: messageId,
            fileName: file.originalname,
            fileSize: file.size,
            mimeType: file.mimetype,
            uploadedBy: 'Synthetic mailbox',
            uploadedByUserId: owner.id,
            storageKey: sourcePath,
            contentHash,
            inboundEmailOperationKeyHash: createHash('sha256')
              .update(attachmentId)
              .digest('hex'),
            uploadState: 'ready',
          },
        });
        await tx.salesIntakeEmailAttachment.create({
          data: {
            id: manifestId,
            tenantId,
            threadId,
            messageId,
            provider: 'gmail',
            connectorId: connector.id,
            providerMessageId: `synthetic:${messageId}`,
            providerAttachmentId: attachmentId,
            providerPartPath: 'gmail-part:0',
            ordinal: 0,
            fileName: file.originalname,
            mimeType: file.mimetype,
            declaredSize: file.size,
            status: 'observed',
            processingLeaseToken: randomUUID(),
            processingLeaseUntil: new Date(Date.now() + 60_000),
          },
        });
        await tx.salesIntakeEmailAttachment.update({
          where: { id: manifestId },
          data: {
            status: 'stored',
            attachmentId,
            actualSize: file.size,
            contentHash,
            processingLeaseToken: null,
            processingLeaseUntil: null,
          },
        });
      }),
    );
    return {
      attachmentId,
      manifestId,
      messageId,
      sourcePath,
      connector,
      grant: grant as NonNullable<typeof grant>,
    };
  }
  type LatchPoint = { tx: Prisma.TransactionClient; pid: number };
  function latch() {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let arrive!: (point: LatchPoint) => void;
    const arrived = new Promise<LatchPoint>((resolve) => {
      arrive = resolve;
    });
    return { release, released, arrive, arrived };
  }
  const backendPid = (client: { $queryRaw: PrismaService['$queryRaw'] }) =>
    client.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
  // The deadline only bounds a broken harness. Passing requires a PostgreSQL lock edge
  // from the writer to this exact native backend, never elapsed time without a commit.
  async function watchWriterBlockedBy(
    point: LatchPoint,
    writerPid: number,
    writerSettled: () => boolean,
  ) {
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      await scoped(() => point.tx.$executeRaw`SELECT pg_stat_clear_snapshot()`);
      const [activity] = await scoped(
        () => point.tx.$queryRaw<
          Array<{ blockers: number[]; waitType: string | null }>
        >`
        SELECT pg_blocking_pids(pid) AS blockers, wait_event_type AS "waitType"
        FROM pg_stat_activity WHERE pid = ${writerPid}`,
      );
      if (
        activity?.waitType === 'Lock' &&
        activity.blockers.includes(point.pid)
      )
        return { state: 'blocked-by-native', ...activity };
      if (writerSettled())
        return {
          state: 'writer-settled-inside-fence',
          blockers: activity?.blockers ?? [],
          waitType: activity?.waitType ?? null,
        };
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return undefined;
  }

  describe('importing a supplier document', () => {
    it('records a literal sent PO with no product, ready bytes and exactly one waiting task, without sending or financial or stock projections', async () =>
      scoped(async () => {
        await procurement.listPurchaseOrders(); // warm the real cache before import
        const send = jest.spyOn(commitment, 'send');
        const body = input();
        const created = await create(body);
        const po = await order(created.id);
        expect(po).toMatchObject({
          origin: 'external_document',
          status: 'sent',
          externalSourceReference: body.sourceReference,
          externalSourceIssuedAt: '2026-09-07',
          currencyCode: 'EUR',
          paymentTerms: 'Net 30',
          expectedShipDate: '2026-11-15',
          totalAmount: '2.246912',
          sourceOfferId: null,
          sourceDemandGroupId: null,
          supplierConfirmedAt: null,
          sentAt: null,
        });
        expect(po.poNo).not.toBe(body.sourceReference);
        expect(po.externalSourceJson).toMatchObject({ input: body });
        expect(po.lines).toHaveLength(1);
        expect(po.lines[0]).toMatchObject({
          productId: null,
          demandAwardId: null,
          demandItemId: null,
          sourceOfferLineId: null,
          sourceSalesOrderLineId: null,
        });
        expect(po.lines[0].unitCost.toString()).toBe('1.123456');
        expect(po.lines[0].confirmedQty.toString()).toBe('0');
        expect(await effects(po.id)).toEqual({ ...noEffects, tasks: 1 });
        expect(send).not.toHaveBeenCalled();
        const task = await prisma.task.findFirstOrThrow({
          where: { tenantId, sourceId: po.id, sourceType: 'purchase_order' },
        });
        expect(task).toMatchObject({
          status: 'waiting',
          waitingPartyType: 'supplier',
          waitingPartyId: supplierId,
          controlVersion: 1,
        });
        expect(task.nextAction).toMatch(/confirmation/i);
        const file = await prisma.attachment.findFirstOrThrow({
          where: { id: created.receipt.files[0].attachmentId, tenantId },
        });
        expect(fs.readFileSync(file.storageKey!)).toEqual(
          uploads()[0].file.buffer,
        );
        expect(file).toMatchObject({
          fileName: 'original.txt',
          mimeType: 'text/plain',
          uploadState: 'ready',
          contentHash: body.files[0].contentHash,
        });
        const warmList = await procurement.listPurchaseOrders();
        expect(warmList.some((row) => row.id === po.id)).toBe(true);
        const detail = await procurement.getPurchaseOrderWorkspace(po.id);
        expect(detail.lines[0].unitCost).toBe('EUR 1.123456');
        expect(created.receipt.counts).toMatchObject({
          created: 1,
          unmatched: 1,
        });
      }));
    it('keeps absent promises and terms absent instead of today or defaults', async () =>
      scoped(async () => {
        const body = input();
        delete body.promisedDate;
        delete body.paymentTerms;
        delete body.incoterm;
        const po = await order((await create(body)).id);
        expect(po).toMatchObject({
          etaDate: '',
          expectedShipDate: null,
          paymentTerms: '',
          incoterm: '',
          supplierConfirmedAt: null,
        });
        expect(
          (po.externalSourceJson as { input: object }).input,
        ).not.toHaveProperty('promisedDate');
      }));
    it('finds the imported PO by its literal source number across a cold cache', async () =>
      scoped(async () => {
        const body = input();
        const created = await create(body);
        const before = await procurement.listPurchaseOrders(
          body.sourceReference,
          actor,
        );
        expect(before.map((item) => item.id)).toEqual([created.id]);
        expect(before[0].externalSource?.reference).toBe(body.sourceReference);
        restart();
        const after = await procurement.listPurchaseOrders(
          body.sourceReference,
          actor,
        );
        expect(after.map((item) => item.id)).toEqual([created.id]);
      }));
    it('refuses a source product the database cannot represent exactly, before any native, file or task effect', async () =>
      scoped(async () => {
        const body = input();
        body.lines[0].quantity = '999999.999999';
        body.lines[0].unitPrice = '999999.000001';
        const totals = () =>
          scoped(async () => ({
            orders: await prisma.procPurchaseOrder.count({
              where: { tenantId },
            }),
            lines: await prisma.procPurchaseOrderLine.count({
              where: { tenantId },
            }),
            tasks: await prisma.task.count({ where: { tenantId } }),
            files: await prisma.attachment.count({ where: { tenantId } }),
            payables: await prisma.finBalanceEntry.count({
              where: { tenantId },
            }),
            movements: await prisma.logInventoryMovement.count({
              where: { tenantId },
            }),
          }));
        const before = await totals();
        let refusal: unknown;
        try {
          const reviewed = await preview(body);
          await apply(request(reviewed));
        } catch (error) {
          refusal = error;
        }
        expect(refusal).toMatchObject({ status: 409 });
        expect(await totals()).toEqual(before);
      }));
    it('keeps exact large values creatable and fully confirmable', async () =>
      scoped(async () => {
        const precision = Prisma.Decimal.precision;
        const body = input();
        body.lines[0].productId = productId;
        body.lines[0].quantity = '999999.999999';
        body.lines[0].unitPrice = '1000000';
        body.declaredTotal = '999999999999';
        const created = await create(body);
        const po = await order(created.id);
        expect(po.lines[0].lineTotal.toString()).toBe('999999999999');
        expect(po.totalAmount).toBe('999999999999');
        expect(po.externalSourceJson).toMatchObject({ input: body });
        expect((await effects(po.id)).payables).toBe(0);
        const command = confirmation(po.lines[0].id, 999999.999999);
        const key = randomUUID();
        await commitment.confirm(po.id, command, actor, key);
        await commitment.confirm(po.id, command, actor, key);
        const payable = await prisma.finBalanceEntry.findFirstOrThrow({
          where: { tenantId, sourcePurchaseOrderId: po.id },
        });
        expect(payable.originalAmount.toString()).toBe('999999999999');
        expect((await effects(po.id)).payables).toBe(1);
        expect(Prisma.Decimal.precision).toBe(precision);
      }));
    it('rejects inactive, missing, foreign and non-supplier parties and a product gone inactive, before native writes', async () =>
      scoped(async () => {
        for (const id of [randomUUID(), foreignSupplierId])
          await expect(
            preview({ ...input(), supplierCompanyId: id }),
          ).rejects.toMatchObject({ status: 404 });
        await setSupplierActive(false);
        await expect(preview(input())).rejects.toMatchObject({ status: 404 });
        await setSupplierActive(true);
        const notSupplier = await prisma.crmCompany.create({
          data: {
            tenantId,
            legalName: 'Customer only',
            displayName: 'Customer only',
            roles: { create: { roleType: 'customer' } },
          },
        });
        await expect(
          preview({ ...input(), supplierCompanyId: notSupplier.id }),
        ).rejects.toMatchObject({ status: 404 });
        const body = input();
        body.lines[0].productId = productId;
        const reviewed = await preview(body);
        await prisma.catalogProduct.update({
          where: { id: productId },
          data: { isActive: false },
        });
        await expect(apply(request(reviewed))).rejects.toMatchObject({
          status: 404,
        });
        expect(await ordersWithSource(body.sourceReference)).toBe(0);
      }));
    it('refuses a drifted actor or supplier after review, and unknown execution stays blocked', async () =>
      scoped(async () => {
        const body = input();
        const reviewed = await preview(body);
        await setActorActive(false);
        await expect(apply(request(reviewed))).rejects.toMatchObject({
          status: 403,
        });
        await setActorActive(true);
        await setSupplierActive(false);
        await expect(apply(request(reviewed))).rejects.toMatchObject({
          status: 404,
        });
        expect(await ordersWithSource(body.sourceReference)).toBe(0);
        await setSupplierActive(true);
        const unknown = await preview({
          ...input(),
          executionAssessment: 'unknown',
        });
        expect(unknown.reconciliation.blockingReasons).toContain(
          'execution_not_confirmed',
        );
        await expect(apply(request(unknown))).rejects.toMatchObject({
          status: 409,
        });
      }));
    it('requires the named unmatched acknowledgement and exact multipart bytes, name and MIME before creation', async () =>
      scoped(async () => {
        const body = input();
        const reviewed = await preview(body);
        await expect(
          apply({ ...request(reviewed), acknowledgedLineIds: [] }),
        ).rejects.toMatchObject({ status: 409 });
        for (const changed of [
          uploads('Changed source'),
          uploads(undefined, 'other.txt'),
          [
            {
              fileId: 'original',
              file: {
                ...uploads()[0].file,
                mimetype: 'application/octet-stream',
              },
            },
          ],
        ])
          await expect(apply(request(reviewed), changed)).rejects.toMatchObject(
            {
              status: 409,
            },
          );
        expect(await ordersWithSource(body.sourceReference)).toBe(0);
      }));
  });

  describe('one supplier source, one native order', () => {
    it('replays after a lost response, cold service and no files, and converges across actors, keys and fresh reordered local IDs', async () =>
      scoped(async () => {
        const files = uploads();
        files.push({
          ...uploads('Second original', 'second.txt')[0],
          fileId: 'second',
        });
        const body = input(files);
        const first = await create(body, files);
        restart();
        expect(await apply(first.command, [])).toEqual(first.receipt);
        expect(
          await apply({ ...first.command, operationKey: randomUUID() }, []),
        ).toEqual(first.receipt);
        const fresh = copyOf(body);
        fresh.lines[0].lineId = 'new-local-line';
        fresh.files.reverse().forEach((file, i) => {
          file.fileId = `new-file-${i}`;
        });
        const newFiles = fresh.files.map((descriptor) => ({
          fileId: descriptor.fileId,
          file: files.find(
            (file) => file.file.originalname === descriptor.fileName,
          )!.file,
        }));
        const secondPreview = await preview(fresh, otherActor);
        expect(secondPreview.reconciliation.blockingReasons).toEqual([]);
        const second = await apply(
          request(secondPreview),
          newFiles,
          otherActor,
        );
        expect(second.canonicalEntities).toEqual(
          first.receipt.canonicalEntities,
        );
        expect(second.counts).toMatchObject({ found: 1, unmatched: 1 });
        const po = await order(first.id);
        expect(po.externalSourceJson).toMatchObject({ input: body });
        expect(await filesOn(first.id)).toBe(2);
        expect((await effects(first.id)).tasks).toBe(1);
      }));
    it('two concurrent reviewed sources converge on one PO, task and original', async () =>
      scoped(async () => {
        const body = input();
        const [a, b] = await Promise.all([
          preview(body),
          preview(body, otherActor),
        ]);
        const commands = [request(a), request(b)];
        const outcomes = await Promise.allSettled([
          apply(commands[0]),
          apply(commands[1], uploads(), otherActor),
        ]);
        for (let i = 0; i < outcomes.length; i++) {
          if (outcomes[i].status === 'rejected') {
            const error = (outcomes[i] as PromiseRejectedResult).reason;
            expect(error).toMatchObject({ status: 409 });
            expect(error.response.code).toMatch(/IN_PROGRESS/);
            await expireLease(commands[i].previewId);
            outcomes[i] = {
              status: 'fulfilled',
              value: await apply(
                commands[i],
                uploads(),
                i === 0 ? actor : otherActor,
              ),
            };
          }
        }
        const ids = outcomes.map(
          (result) =>
            (
              result as PromiseFulfilledResult<
                Awaited<ReturnType<typeof apply>>
              >
            ).value.canonicalEntities[0].entityId,
        );
        expect(ids[0]).toBe(ids[1]);
        expect((await effects(ids[0])).tasks).toBe(1);
        expect(await filesOn(ids[0])).toBe(1);
      }));
    it.each(['facts', 'mode', 'bytes', 'filename', 'mime'] as const)(
      'treats the same supplier reference with changed %s as a conflict, leaving the canonical source untouched',
      async (change) =>
        scoped(async () => {
          const body = input();
          const first = await create(body);
          const before = await order(first.id);
          const changed = copyOf(body);
          if (change === 'facts') changed.paymentTerms = 'Net 60';
          if (change === 'mode') changed.executionAssessment = 'historical';
          if (change === 'bytes') changed.files[0].contentHash = 'f'.repeat(64);
          if (change === 'filename') changed.files[0].fileName = 'renamed.txt';
          if (change === 'mime')
            changed.files[0].mimeType = 'application/octet-stream';
          const reviewed = await preview(changed);
          expect(reviewed.reconciliation.blockingReasons).toContain(
            'source_reference_conflict',
          );
          await expect(apply(request(reviewed))).rejects.toMatchObject({
            status: 409,
          });
          expect(await order(first.id)).toEqual(before);
        }),
    );
    it('keeps an unproven legacy PO and a historical trade record visible as conflict or related evidence, never claimed or duplicated', async () =>
      scoped(async () => {
        const body = input();
        const legacy = await legacyPurchaseOrder(body.sourceReference, {
          totalAmount: '2.246912',
          currencyCode: 'EUR',
          paymentTerms: 'Net 30',
          incoterm: 'EXW',
          nextAction: 'Legacy source unproved',
        });
        const reviewed = await preview(body);
        expect(reviewed.reconciliation.details.canonical).toMatchObject({
          id: legacy.id,
        });
        expect(reviewed.reconciliation.blockingReasons).toContain(
          'source_reference_conflict',
        );
        await expect(apply(request(reviewed))).rejects.toMatchObject({
          status: 409,
        });
        expect((await order(legacy.id)).externalSourceHash).toBeNull();
        const historical = input();
        historical.executionAssessment = 'historical';
        const trade = await prisma.procDirectTradeRecord.create({
          data: {
            tenantId,
            recordNo: `TRD-${randomUUID()}`,
            supplierCompanyId: supplierId,
            supplierCompanyName: 'Synthetic supplier',
            purchaseReference: historical.sourceReference,
            purchaseCurrencyCode: 'EUR',
            linesJson: [],
            createdByUserId: actor.id,
            createdByName: actor.displayName,
            mode: 'historical_completed',
          },
        });
        const related = await preview(historical);
        expect(related.reconciliation.details.canonical).toBeNull();
        expect(related.reconciliation.details.relatedEvidence).toEqual([
          expect.objectContaining({ id: trade.id }),
        ]);
        expect(related.reconciliation.blockingReasons).toContain(
          'related_historical_evidence_requires_review',
        );
        await expect(apply(request(related))).rejects.toMatchObject({
          status: 409,
        });
        expect(await ordersWithSource(historical.sourceReference)).toBe(0);
      }));
    it('shows bounded known differences for a conflicting source without claiming or rewriting it', async () =>
      scoped(async () => {
        const body = input();
        const created = await create(body);
        const saved = await order(created.id);
        const before = await effects(created.id);
        const changed = copyOf(body);
        changed.paymentTerms = 'Net 60';
        changed.sourceIssuedAt = '2026-09-08';
        changed.lines[0].unitPrice = '2.123456';
        changed.files[0].fileName = 'changed-original.txt';
        const reviewed = await preview(changed);
        expect(reviewed.reconciliation.blockingReasons).toContain(
          'source_reference_conflict',
        );
        // Proposed bounded review contract: identities plus authorized known differences,
        // never the full source snapshot or arbitrary assertions/provider internals.
        expect(reviewed.reconciliation.details.candidates).toEqual([
          expect.objectContaining({
            id: created.id,
            proven: true,
            differences: expect.arrayContaining([
              { field: 'paymentTerms', existing: 'Net 30', incoming: 'Net 60' },
              {
                field: 'sourceIssuedAt',
                existing: '2026-09-07',
                incoming: '2026-09-08',
              },
              {
                field: 'lines[0].unitPrice',
                existing: '1.123456',
                incoming: '2.123456',
              },
              {
                field: 'files[0].fileName',
                existing: 'original.txt',
                incoming: 'changed-original.txt',
              },
            ]),
          }),
        ]);
        expect(
          JSON.stringify(reviewed.reconciliation.details.candidates),
        ).not.toContain('invoiceNumber');
        await expect(apply(request(reviewed))).rejects.toMatchObject({
          status: 409,
        });
        expect(await order(created.id)).toEqual(saved);
        expect(await effects(created.id)).toEqual(before);
      }));
    it('keeps absent facts null in the differences and hides stored costs and terms from an actor without those rights', async () =>
      scoped(async () => {
        const body = input();
        delete body.promisedDate;
        const created = await create(body);
        const changed = copyOf(body);
        changed.promisedDate = '2026-12-01';
        changed.paymentTerms = 'Net 60';
        changed.lines[0].unitPrice = '2.123456';
        const restricted: AuthUser = {
          ...actor,
          permissions: actor.permissions.filter(
            (code) =>
              code !== 'pricing.cost.read' &&
              code !== 'pricing.supplier_terms.read',
          ),
        };
        const reviewed = await preview(changed, restricted);
        const candidates = reviewed.reconciliation.details
          .candidates as unknown as Array<{
          id: string;
          differences: Array<{
            field: string;
            existing: unknown;
            incoming: unknown;
          }>;
        }>;
        expect(candidates).toHaveLength(1);
        expect(candidates[0].id).toBe(created.id);
        expect(candidates[0].differences).toContainEqual({
          field: 'promisedDate',
          existing: null,
          incoming: '2026-12-01',
        });
        expect(candidates[0].differences.map((item) => item.field)).not.toEqual(
          expect.arrayContaining(['paymentTerms', 'lines[0].unitPrice']),
        );
        expect(
          candidates[0].differences.some((item) =>
            /unitPrice|lineTotal|totalAmount|paymentTerms/.test(item.field),
          ),
        ).toBe(false);
        expect(JSON.stringify(candidates)).not.toContain('1.123456');
        expect(JSON.stringify(candidates)).not.toContain('Net 30');
      }));
    it('lists every ambiguous legacy identity without claiming source proof or creating a duplicate', async () =>
      scoped(async () => {
        const body = input();
        body.sourceReference = `AMBIGUOUS ${randomUUID()}`;
        const ids: string[] = [];
        for (const poNo of [
          body.sourceReference.toLowerCase(),
          body.sourceReference.toUpperCase(),
        ]) {
          const po = await legacyPurchaseOrder(poNo, {
            totalAmount: '',
            currencyCode: '',
            paymentTerms: '',
            incoterm: '',
            nextAction: '',
          });
          ids.push(po.id);
        }
        const before = await Promise.all(ids.map((id) => order(id)));
        const reviewed = await preview(body);
        expect(reviewed.reconciliation.blockingReasons).toContain(
          'ambiguous_canonical_source',
        );
        const candidates = reviewed.reconciliation.details
          .candidates as unknown as Array<{ id: string; proven: boolean }>;
        expect(candidates).toHaveLength(2);
        expect(candidates.map((item) => item.id).sort()).toEqual(
          [...ids].sort(),
        );
        expect(candidates.every((item) => item.proven === false)).toBe(true);
        await expect(apply(request(reviewed))).rejects.toMatchObject({
          status: 409,
        });
        expect(await Promise.all(ids.map((id) => order(id)))).toEqual(before);
        expect(await ordersWithSource(body.sourceReference)).toBe(0);
      }));
    it('binds a key to its preview and re-checks live actor and company visibility on an applied lookup', async () =>
      scoped(async () => {
        const first = await create();
        const next = await preview(input());
        await expect(
          apply(request(next, first.command.operationKey)),
        ).rejects.toMatchObject({ status: 409 });
        await setActorActive(false);
        await expect(apply(first.command, [])).rejects.toMatchObject({
          status: 403,
        });
        await setActorActive(true);
        // Restricted manager has its own reviewed packet; losing that company scope
        // must hide even an already applied receipt without asking for files again.
        const manager: AuthUser = {
          ...otherActor,
          id: randomUUID(),
          login: `manager-${randomUUID()}`,
          roles: ['sales_manager', 'purchaser'],
          permissions: actor.permissions,
        };
        await prisma.authUser.create({
          data: {
            id: manager.id,
            tenantId,
            login: manager.login,
            displayName: manager.displayName,
            rolesJson: manager.roles,
            permissionsJson: manager.permissions,
          },
        });
        await prisma.crmCompany.update({
          where: { id: supplierId },
          data: { managerUserId: manager.id },
        });
        const body = input();
        const managed = await preview(body, manager);
        const managedCommand = request(managed);
        await apply(managedCommand, uploads(), manager);
        await prisma.crmCompany.update({
          where: { id: supplierId },
          data: { managerUserId: actor.id },
        });
        await expect(
          service.lookup(managed.previewId, manager),
        ).rejects.toMatchObject({ status: 404 });
        await expect(apply(managedCommand, [], manager)).rejects.toMatchObject({
          status: 404,
        });
      }));
  });

  describe('recovery after interruption', () => {
    it('recovers a partial file package after cold restart with the first metadata, one task and a protected pending original', async () =>
      scoped(async () => {
        const files = uploads();
        files.push({
          ...uploads('Second source', 'second.txt')[0],
          fileId: 'second',
        });
        const body = input(files);
        const reviewed = await preview(body);
        const command = request(reviewed);
        const realUpload = attachments.uploadBinary.bind(attachments);
        const failure = jest
          .spyOn(attachments, 'uploadBinary')
          .mockImplementation(async (...args) => {
            if (args[1].originalname === 'second.txt')
              throw new Error('Synthetic source storage outage');
            return realUpload(...args);
          });
        await expect(apply(command, files)).rejects.toMatchObject({
          status: 503,
        });
        failure.mockRestore();
        const pending = await service.lookup(reviewed.previewId, actor);
        expect(pending.ledgerStatus).toBe('applying');
        expect(pending.receipt).toBeNull();
        const id = pending.canonicalEntities[0].entityId;
        expect(
          (await procurement.listPurchaseOrders()).some((po) => po.id === id),
        ).toBe(true);
        const original = await prisma.attachment.findFirstOrThrow({
          where: { tenantId, entityId: id, uploadState: 'ready' },
        });
        await expect(
          attachments.removeStoredBinaryForRetention(
            original.id,
            original.storageKey,
          ),
        ).rejects.toMatchObject({ status: 409 });
        expect(fs.readFileSync(original.storageKey!)).toEqual(
          files[0].file.buffer,
        );
        await expect(
          prisma.attachment.update({
            where: { id: original.id },
            data: { fileName: 'hijacked.txt' },
          }),
        ).rejects.toThrow();
        const hijack = copyOf(body);
        hijack.files[1].fileName = 'hijacked.txt';
        expect(
          (await preview(hijack, otherActor)).reconciliation.blockingReasons,
        ).toContain('source_reference_conflict');
        const snapshot = (await order(id)).externalSourceJson;
        restart();
        await expireLease(reviewed.previewId);
        const recovered = await apply(command, files);
        expect(recovered.canonicalEntities[0].entityId).toBe(id);
        expect((await order(id)).externalSourceJson).toEqual(snapshot);
        expect(await filesOn(id)).toBe(2);
        expect((await effects(id)).tasks).toBe(1);
      }));
    it('corrupt ready bytes block a fresh apply before its checkpoint is written', async () =>
      scoped(async () => {
        const body = input();
        const first = await create(body);
        const reviewed = await preview(body, otherActor);
        const stored = await prisma.attachment.findFirstOrThrow({
          where: { id: first.receipt.files[0].attachmentId, tenantId },
        });
        const saved = fs.readFileSync(stored.storageKey!);
        try {
          fs.writeFileSync(stored.storageKey!, Buffer.alloc(saved.length, 120));
          await expect(
            apply(request(reviewed), uploads(), otherActor),
          ).rejects.toMatchObject({ status: 409 });
          const state = await service.lookup(reviewed.previewId, otherActor);
          expect(state.canonicalEntities).toEqual([]);
          expect((await effects(first.id)).tasks).toBe(1);
        } finally {
          fs.writeFileSync(stored.storageKey!, saved);
        }
      }));
    it.each(['created', 'found'] as const)(
      'keeps durable %s attribution after losing finalization and replaying cold with no files',
      async (outcome) =>
        scoped(async () => {
          const body = input();
          const prior = outcome === 'found' ? await create(body) : null;
          const user = prior ? otherActor : actor;
          const reviewed = await preview(body, user);
          const command = request(reviewed);
          const outage = jest
            .spyOn(intake, 'completeApply')
            .mockRejectedValueOnce(
              new Error(
                'Synthetic finalization outage after actual native/original checkpoint',
              ),
            );
          try {
            await expect(apply(command, uploads(), user)).rejects.toMatchObject(
              { status: 503 },
            );
          } finally {
            outage.mockRestore();
          }
          const pending = await service.lookup(reviewed.previewId, user);
          expect(pending.receipt).toBeNull();
          expect(pending.canonicalEntities).toHaveLength(1);
          const id = pending.canonicalEntities[0].entityId;
          if (prior) expect(id).toBe(prior.id);
          const native = await order(id);
          const before = await effects(id);
          const originalIds = await prisma.attachment.findMany({
            where: { tenantId, entityType: 'purchase_order', entityId: id },
            select: { id: true },
          });
          expect(originalIds).toHaveLength(1);
          restart();
          await expireLease(reviewed.previewId);
          const receipt = await apply(command, uploads(), user);
          expect(receipt.entries.filter((entry) => entry.entity)).toEqual([
            expect.objectContaining({
              outcome,
              entity: expect.objectContaining({ entityId: id }),
            }),
          ]);
          expect(receipt.counts).toMatchObject({
            created: outcome === 'created' ? 1 : 0,
            found: outcome === 'found' ? 1 : 0,
          });
          expect(await apply(command, [], user)).toEqual(receipt);
          expect(
            (await service.lookup(reviewed.previewId, user)).receipt,
          ).toEqual(receipt);
          expect(await order(id)).toEqual(native);
          expect(await effects(id)).toEqual(before);
          expect(
            await prisma.attachment.findMany({
              where: { tenantId, entityType: 'purchase_order', entityId: id },
              select: { id: true },
            }),
          ).toEqual(originalIds);
        }),
    );
  });

  describe('source authority at apply time', () => {
    it('re-verifies mailbox manifest, bytes and provenance on the same single-connection transaction before native effects', async () =>
      scoped(async () => {
        const files = uploads(
          'Actual synthetic inbound original',
          'inbound.txt',
        );
        const body = input(files);
        const { attachmentId, manifestId, messageId, sourcePath, connector } =
          await seedMailboxOriginal(
            files[0].file,
            body.files[0].contentHash,
            {},
          );
        body.files[0].upstreamAttachmentId = attachmentId;
        await expect(preview(body, otherActor)).rejects.toMatchObject({
          status: 404,
        });
        const reviewed = await preview(body);
        expect(reviewed.files[0].origin).toMatchObject({
          kind: 'inbound_email',
          manifestId,
          messageId,
          connectorId: connector.id,
        });
        // Mutate bytes after beginApply's preflight, immediately before the native
        // lease callback: only the in-fence actual-byte read can catch this race.
        const nativeLease = intake.withLease.bind(intake);
        const race = jest
          .spyOn(intake, 'withLease')
          .mockImplementationOnce((lease, work) => {
            fs.writeFileSync(sourcePath, Buffer.alloc(files[0].file.size, 120));
            return nativeLease(lease, work);
          });
        const command = request(reviewed);
        await expect(apply(command, files)).rejects.toMatchObject({
          status: 409,
        });
        race.mockRestore();
        expect(await ordersWithSource(body.sourceReference)).toBe(0);
        fs.writeFileSync(sourcePath, files[0].file.buffer);
        await expireLease(reviewed.previewId);
        const receipt = await apply(command, files);
        expect(receipt.files[0].origin).toMatchObject({
          kind: 'inbound_email',
          attachmentId,
          manifestId,
        });
        const original = await prisma.attachment.findFirstOrThrow({
          where: { tenantId, id: receipt.files[0].attachmentId },
        });
        expect(fs.readFileSync(original.storageKey!)).toEqual(
          files[0].file.buffer,
        );
      }));
    it.each(['native-checkpoint', 'original-ready', 'final-receipt'] as const)(
      'excludes a grant revocation that commits after the last authority read at %s',
      async (cut) =>
        scoped(async () => {
          const files = uploads(
            `Organization source at ${cut}`,
            'organization.txt',
          );
          const body = input(files);
          const { attachmentId, sourcePath, grant } = await seedMailboxOriginal(
            files[0].file,
            body.files[0].contentHash,
            { organizationGrantee: actor },
          );
          body.files[0].upstreamAttachmentId = attachmentId;
          const reviewed = await preview(body);
          const command = request(reviewed);
          // A second real Prisma pool, also bounded to one connection. No worker/process.
          const revoker = wrapPrismaServiceWithTenantGuard(
            new PrismaService(tenant),
          );
          const { release, released, arrive, arrived } = latch();
          let paused = false;
          const pause = async (tx: Prisma.TransactionClient) => {
            if (paused) return;
            paused = true;
            const [row] = await backendPid(tx);
            arrive({ tx, pid: row.pid });
            await released;
          };
          const restore: Array<() => void> = [];
          let applying:
            | Promise<{
                receipt?: Awaited<ReturnType<typeof apply>>;
                error?: unknown;
              }>
            | undefined;
          let revoking:
            | Promise<{ committed: boolean; error?: unknown }>
            | undefined;
          let observation:
            | { state: string; blockers: number[]; waitType: string | null }
            | undefined;
          try {
            expect(await revoker.connectIfConfigured()).toBe(true);
            const [writer] = await backendPid(revoker);
            if (cut === 'native-checkpoint') {
              const real = intake.withLease.bind(intake);
              const spy = jest
                .spyOn(intake, 'withLease')
                .mockImplementation((lease, work) =>
                  real(lease, async (tx) => {
                    const result = await work(tx);
                    await pause(tx);
                    return result;
                  }),
                );
              restore.push(() => spy.mockRestore());
            } else if (cut === 'original-ready') {
              const real = attachments.uploadBinary.bind(attachments);
              const spy = jest
                .spyOn(attachments, 'uploadBinary')
                .mockImplementation((dto, file, user, operation) =>
                  real(dto, file, user, {
                    ...operation!,
                    authorizeInTransaction: async (tx) => {
                      await operation!.authorizeInTransaction!(tx);
                      const row = await tx.attachment.findFirst({
                        where: {
                          tenantId,
                          sharedOperationKeyHash:
                            operation!.sharedOperationKeyHash,
                          uploadState: 'pending',
                        },
                      });
                      if (row?.storageKey && fs.existsSync(row.storageKey))
                        await pause(tx);
                    },
                  }),
                );
              restore.push(() => spy.mockRestore());
            } else {
              const real = intake.completeApply.bind(intake);
              const spy = jest
                .spyOn(intake, 'completeApply')
                .mockImplementation((lease, user, result, authorize) =>
                  real(lease, user, result, async (tx) => {
                    if (!authorize)
                      throw new Error(
                        'Missing production final authority callback',
                      );
                    await authorize(tx);
                    await pause(tx); // LAST callback, inside real completeApply receipt transaction.
                  }),
                );
              restore.push(() => spy.mockRestore());
            }
            applying = apply(command, files).then(
              (receipt) => ({ receipt }),
              (error) => ({ error }),
            );
            const point = await Promise.race([
              arrived,
              applying.then((result) => {
                throw new Error(
                  `Apply ended before authority latch: ${String(result.error)}`,
                );
              }),
            ]);
            expect(point.pid).not.toBe(writer.pid);
            const checkpoint =
              await point.tx.externalIntakePreview.findFirstOrThrow({
                where: { tenantId, id: reviewed.previewId },
              });
            expect(checkpoint.status).toBe('applying');
            expect(checkpoint.canonicalJson).toEqual(
              expect.arrayContaining([
                expect.objectContaining({ entityType: 'purchase_order' }),
              ]),
            );
            let writerSettled = false;
            revoking = revoker
              .$transaction(async (tx) => {
                await tx.$executeRaw`SET LOCAL statement_timeout = '4000ms'`;
                const result = await tx.emailConnectorGrant.updateMany({
                  where: { tenantId, id: grant.id, isActive: true },
                  data: { isActive: false, version: { increment: 1 } },
                });
                expect(result.count).toBe(1);
              })
              .then(
                () => {
                  writerSettled = true;
                  return { committed: true };
                },
                (error) => {
                  writerSettled = true;
                  return { committed: false, error };
                },
              );
            observation = await watchWriterBlockedBy(
              point,
              writer.pid,
              () => writerSettled,
            );
            release();
            const result = await applying;
            const revoked = await revoking;
            expect(revoked).toEqual({ committed: true });
            expect(observation).toMatchObject({
              state: 'blocked-by-native',
              waitType: 'Lock',
            });
            expect(observation!.blockers).toContain(point.pid);
            if (cut === 'final-receipt') {
              expect(result.error).toBeUndefined();
              expect(result.receipt?.counts.created).toBe(1);
            } else {
              // Once the earlier fenced transaction releases, revocation wins the
              // next authority check; no successful final receipt is permitted.
              expect(result.error).toBeDefined();
              expect(result.receipt).toBeUndefined();
            }
          } finally {
            release();
            await Promise.all([applying, revoking]);
            restore.reverse().forEach((fn) => fn());
            await revoker.$disconnect();
            fs.rmSync(sourcePath, { force: true });
          }
        }),
    );
    it.each(['early-denial', 'last-role-phantom'] as const)(
      'stays correct when a role grant is inserted at the final authority read: %s',
      async (cut) =>
        scoped(async () => {
          const roleCode = 'phantom-' + randomUUID();
          const adminRole = 'grant-admin-' + randomUUID();
          const importer: AuthUser = {
            ...actor,
            id: randomUUID(),
            login: randomUUID(),
            roles: [roleCode],
          };
          const admin: AuthUser = {
            ...actor,
            id: randomUUID(),
            login: randomUUID(),
            roles: [adminRole],
            permissions: ['email.connections.organization.manage'],
          };
          await scoped(async () => {
            for (const user of [importer, admin]) {
              await prisma.authRole.create({
                data: {
                  tenantId,
                  code: user.roles[0],
                  displayName: user.login,
                  description: 'Disposable role phantom proof',
                  permissionsJson: user.permissions,
                  isSystem: false,
                },
              });
              await prisma.authUser.create({
                data: {
                  tenantId,
                  id: user.id,
                  login: user.login,
                  displayName: user.displayName,
                  rolesJson: user.roles,
                  permissionsJson: user.permissions,
                  isActive: true,
                },
              });
            }
          });
          const files = uploads(
            'Organization role phantom source',
            'organization.txt',
          );
          const body = input(files);
          const { attachmentId, sourcePath, connector, grant } =
            await seedMailboxOriginal(
              files[0].file,
              body.files[0].contentHash,
              { organizationGrantee: importer },
            );
          body.files[0].upstreamAttachmentId = attachmentId;

          const reviewed = await preview(body, importer);
          const command = request(reviewed);
          const revoker = wrapPrismaServiceWithTenantGuard(
            new PrismaService(tenant),
          );
          const writerAudit = new AuditService(revoker, tenant, {
            get: () => undefined,
          } as never);
          const writerService = new EmailConnectionService(
            revoker,
            writerAudit,
            new EmailConnectorAccessService(revoker),
          );
          const capabilities = {
            canRead: true,
            canSend: false,
            canManage: false,
          };
          const { release, released, arrive, arrived } = latch();
          let applying:
            | Promise<{
                receipt?: Awaited<ReturnType<typeof apply>>;
                error?: unknown;
              }>
            | undefined;
          let revoking:
            | Promise<{ committed: boolean; error?: unknown }>
            | undefined;
          let finalSpy: jest.SpyInstance | undefined;
          let inserted:
            | Awaited<ReturnType<typeof writerService.setGrant>>
            | undefined;
          let queryCutReached = false;
          try {
            expect(await revoker.connectIfConfigured()).toBe(true);
            await revoker.$executeRaw`SET statement_timeout = '4000ms'`;
            expect(
              await revoker.emailConnectorGrant.count({
                where: {
                  tenantId,
                  connectorId: connector.id,
                  roleCode,
                },
              }),
            ).toBe(0);
            const [writer] = await backendPid(revoker);
            const revokeUser = () =>
              writerService.setGrant(admin, connector.id, {
                subject: { userId: importer.id },
                ...capabilities,
                isActive: false,
                expectedVersion: grant.version,
              });
            if (cut === 'early-denial') {
              const totals = () =>
                scoped(async () => ({
                  orders: await prisma.procPurchaseOrder.count({
                    where: { tenantId },
                  }),
                  tasks: await prisma.task.count({ where: { tenantId } }),
                  originals: await prisma.attachment.count({
                    where: { tenantId, entityType: 'purchase_order' },
                  }),
                  payables: await prisma.finBalanceEntry.count({
                    where: { tenantId },
                  }),
                  financeEvents: await prisma.finBalanceEvent.count({
                    where: { tenantId },
                  }),
                  communications:
                    await prisma.procPurchaseOrderCommunication.count({
                      where: { tenantId },
                    }),
                  shipments: await prisma.logShipment.count({
                    where: { tenantId },
                  }),
                  stock: await prisma.logInventoryMovement.count({
                    where: { tenantId },
                  }),
                }));
              const before = await totals();
              await revokeUser();
              await expect(
                apply(command, files, importer),
              ).rejects.toBeDefined();
              expect(await totals()).toEqual(before);
              const pending = await service.lookup(
                reviewed.previewId,
                importer,
              );
              expect(pending.receipt).toBeNull();
              expect(pending.canonicalEntities).toEqual([]);
              return;
            }
            const realComplete = intake.completeApply.bind(intake);
            finalSpy = jest
              .spyOn(intake, 'completeApply')
              .mockImplementation((lease, user, result, authorize) =>
                realComplete(lease, user, result, async (tx) => {
                  if (!authorize)
                    throw new Error('Missing final authority callback');
                  // Only this final transaction is instrumented. Every SQL query and
                  // ORM authority read is real; no permission decision is supplied.
                  const realQuery = tx.$queryRaw.bind(tx);
                  const querySpy = jest
                    .spyOn(tx, '$queryRaw')
                    .mockImplementation((async (
                      ...args: Parameters<typeof tx.$queryRaw>
                    ) => {
                      const query = args[0] as Prisma.Sql;
                      const atGrantLock =
                        !queryCutReached &&
                        typeof query.sql === 'string' &&
                        query.sql.includes('FROM email_connector_grants') &&
                        query.sql.includes('FOR SHARE');
                      if (!atGrantLock) return realQuery(...args);
                      queryCutReached = true;
                      expect(await revokeUser()).toMatchObject({
                        isActive: false,
                      });
                      // The user grant is inactive BEFORE the actual locking query.
                      const rows = await realQuery(...args);
                      expect(rows).toEqual(
                        expect.arrayContaining([{ id: grant.id }]),
                      );
                      inserted = await writerService.setGrant(
                        admin,
                        connector.id,
                        {
                          subject: { roleCode },
                          ...capabilities,
                          expectedVersion: 0,
                        },
                      ); // ROLE FK checks may coexist with connector/role FOR SHARE.
                      return rows; // Separate production include-grants read now sees the role grant.
                    }) as typeof tx.$queryRaw);
                  try {
                    await authorize(tx);
                  } finally {
                    querySpy.mockRestore();
                  }
                  const [point] = await backendPid(tx);
                  arrive({ tx, pid: point.pid });
                  await released;
                }),
              );
            applying = apply(command, files, importer).then(
              (receipt) => ({ receipt }),
              (error) => ({ error }),
            );
            const point = await Promise.race([
              arrived,
              applying.then((result) => {
                throw new Error(
                  'Apply ended before final grant authority latch: ' +
                    String(result.error),
                );
              }),
            ]);
            expect(queryCutReached).toBe(true);
            expect(inserted).toMatchObject({
              roleCode,
              isActive: true,
              canRead: true,
            });
            expect(point.pid).not.toBe(writer.pid);
            const pending =
              await point.tx.externalIntakePreview.findFirstOrThrow({
                where: { tenantId, id: reviewed.previewId },
              });
            expect(pending.status).toBe('applying');
            const canonical = pending.canonicalJson as unknown as Array<{
              entityId: string;
            }>;
            expect(canonical).toHaveLength(1);
            const nativeBefore =
              await point.tx.procPurchaseOrder.findFirstOrThrow({
                where: { tenantId, id: canonical[0].entityId },
              });
            let writerSettled = false;
            revoking = writerService
              .setGrant(admin, connector.id, {
                subject: { roleCode },
                ...capabilities,
                isActive: false,
                expectedVersion: inserted!.version,
              })
              .then(
                () => {
                  writerSettled = true;
                  return { committed: true };
                },
                (error) => {
                  writerSettled = true;
                  return { committed: false, error };
                },
              );
            const observation = await watchWriterBlockedBy(
              point,
              writer.pid,
              () => writerSettled,
            );
            release();
            const result = await applying;
            expect(await revoking).toEqual({ committed: true });
            // A deadline without an exact DB lock edge is never successful proof.
            expect(observation).toMatchObject({
              state: 'blocked-by-native',
              waitType: 'Lock',
            });
            expect(observation!.blockers).toContain(point.pid);
            expect(result.error).toBeUndefined();
            expect(result.receipt?.counts.created).toBe(1);
            expect(
              (await order(canonical[0].entityId)).externalSourceJson,
            ).toEqual(nativeBefore.externalSourceJson);
            expect(
              await prisma.procPurchaseOrder.count({
                where: {
                  tenantId,
                  externalSourceReference: body.sourceReference,
                },
              }),
            ).toBe(1);
            expect(
              await prisma.attachment.count({
                where: {
                  tenantId,
                  entityType: 'purchase_order',
                  entityId: canonical[0].entityId,
                  uploadState: 'ready',
                },
              }),
            ).toBe(1);
          } finally {
            release();
            await Promise.all([applying, revoking]);
            finalSpy?.mockRestore();
            await revoker.$disconnect();
            fs.rmSync(sourcePath, { force: true });
          }
        }),
    );
  });

  describe('confirmation and payable', () => {
    it('rejects product mapping before confirmation and after the target line is received', async () =>
      scoped(async () => {
        const body = input();
        body.lines[0].unitPrice = '1';
        const created = await create(body);
        let po = await order(created.id);
        const lineId = po.lines[0].id;
        const command = {
          expectedRevision: po.revision,
          productId,
          reason: 'Reviewed source match',
        };
        await expect(
          commitment.mapExternalLineProduct(
            po.id,
            lineId,
            command,
            actor,
            randomUUID(),
          ),
        ).rejects.toMatchObject({ status: 409 });
        await commitment.confirm(
          po.id,
          confirmation(lineId),
          actor,
          randomUUID(),
        );
        po = await order(po.id);
        await prisma.procPurchaseOrderLine.update({
          where: { id: lineId },
          data: { receivedQty: new Prisma.Decimal(1) },
        });
        await expect(
          commitment.mapExternalLineProduct(
            po.id,
            lineId,
            { ...command, expectedRevision: po.revision },
            actor,
            randomUUID(),
          ),
        ).rejects.toMatchObject({ status: 409 });
        expect((await order(po.id)).lines[0].productId).toBeNull();
      }));
    it('only explicit full confirmation creates a payable, and replay creates no second one', async () =>
      scoped(async () => {
        const body = input();
        body.lines[0].productId = productId;
        body.lines[0].unitPrice = '12.345000';
        const created = await create(body);
        const po = await order(created.id);
        const command = confirmation(po.lines[0].id);
        const key = randomUUID();
        await commitment.confirm(po.id, command, actor, key);
        await commitment.confirm(po.id, command, actor, key);
        expect((await effects(po.id)).payables).toBe(1);
        const payable = await prisma.finBalanceEntry.findFirstOrThrow({
          where: { tenantId, sourcePurchaseOrderId: po.id },
        });
        expect(payable.originalAmount.toString()).toBe('24.69');
        expect(payable.settledAmount.toString()).toBe('0');
      }));
    it('refuses sub-cent obligations before confirmation rather than silently rounding', async () =>
      scoped(async () => {
        const created = await create();
        const po = await order(created.id);
        const before = await effects(po.id);
        await expect(
          commitment.confirm(
            po.id,
            confirmation(po.lines[0].id),
            actor,
            randomUUID(),
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: { code: 'EXTERNAL_PO_PAYABLE_PRECISION_CONFLICT' },
        });
        expect(await order(po.id)).toEqual(po);
        expect(await effects(po.id)).toEqual(before);
      }));
    it('a partial supplier confirmation creates no payable', async () =>
      scoped(async () => {
        const created = await create();
        const po = await order(created.id);
        await commitment.confirm(
          po.id,
          confirmation(po.lines[0].id, 1),
          actor,
          randomUUID(),
        );
        expect((await order(po.id)).status).toBe('supplier_exception');
        expect((await effects(po.id)).payables).toBe(0);
      }));
  });

  describe('historical source', () => {
    it('archives missing amounts and dates as unknown facts with no active projections or invented prices, and refuses every command on it', async () =>
      scoped(async () => {
        const body = input();
        body.executionAssessment = 'historical';
        delete body.sourceIssuedAt;
        delete body.currencyCode;
        delete body.promisedDate;
        delete body.paymentTerms;
        delete body.incoterm;
        body.lines[0] = {
          ...body.lines[0],
          quantity: null,
          unitPrice: null,
          uom: null,
        };
        const created = await create(body);
        const po = await order(created.id);
        expect(po).toMatchObject({
          origin: 'external_history',
          status: 'historical_executed',
          totalAmount: '',
          currencyCode: '',
          etaDate: '',
          expectedShipDate: null,
          sentAt: null,
          supplierConfirmedAt: null,
          historicalFactsJson: body,
        });
        expect(po.lines).toEqual([]);
        const workspace = await commitment.getWorkspace(po.id, actor);
        expect(workspace.purchaseOrder.externalSource).toMatchObject({
          reference: body.sourceReference,
          issuedAt: null,
          snapshot: { input: body },
        });
        expect(workspace.controlledWork).toBeNull();
        expect(workspace.payableIntent).toBeNull();
        expect(Object.values(workspace.actions)).not.toContain(true);
        expect(await effects(po.id)).toEqual(noEffects);
        const before = await order(po.id);
        const beforeEffects = await effects(po.id);
        const evidence = confirmation(randomUUID());
        const attempts = [
          () => commitment.send(po.id, evidence, actor, randomUUID()),
          () => commitment.confirm(po.id, evidence, actor, randomUUID()),
          () =>
            commitment.cancel(
              po.id,
              { expectedRevision: 1, reason: 'No activation' },
              actor,
              randomUUID(),
            ),
          () =>
            commitment.recordException(
              po.id,
              {
                ...evidence,
                kind: 'non_response' as const,
                detail: 'No authority to activate history',
              },
              actor,
              randomUUID(),
            ),
          () =>
            commitment.amend(
              po.id,
              {
                expectedRevision: 1,
                paymentTerms: 'Net 30',
                incoterm: 'EXW',
                reason: 'No activation',
              },
              actor,
              randomUUID(),
            ),
          () => procurement.updatePurchaseOrderStatus(po.id, 'sent', actor),
          () => procurement.confirmPurchaseOrder(po.id, null, actor),
          () =>
            procurement.setLineSubstitution(
              po.id,
              randomUUID(),
              'invented SKU',
              actor,
            ),
          () =>
            procurement.updateLineLandedCosts(
              po.id,
              randomUUID(),
              { freightCost: 1 },
              actor,
            ),
          () =>
            attachments.uploadBinary(
              { entityType: 'purchase_order', entityId: po.id },
              uploads()[0].file,
              actor,
            ),
        ];
        for (const attempt of attempts)
          await expect(scoped(attempt)).rejects.toMatchObject({ status: 409 });
        await expect(
          prisma.procPurchaseOrder.update({
            where: { id: po.id },
            data: { status: 'sent' },
          }),
        ).rejects.toThrow();
        await expect(
          prisma.procPurchaseOrder.delete({ where: { id: po.id } }),
        ).rejects.toThrow();
        expect(await order(po.id)).toEqual(before);
        expect(await effects(po.id)).toEqual(beforeEffects);
      }));
  });

  describe('commercial rights on source fields', () => {
    it.each([
      ['workspace', 'all'],
      ['workspace', 'neither'],
      ['workspace', 'cost-only'],
      ['workspace', 'terms-only'],
      ['list', 'all'],
      ['list', 'neither'],
      ['list', 'cost-only'],
      ['list', 'terms-only'],
    ] as const)(
      'HTTP %s shows source fields by %s rights across a warm tenant cache',
      async (route, access) =>
        scoped(async () => {
          const body = input();
          body.executionAssessment = 'historical';
          delete body.sourceIssuedAt;
          delete body.promisedDate;
          body.paymentTerms = 'SOURCE-TERMS-SECRET-47';
          body.incoterm = 'EXW';
          body.lines[0] = {
            ...body.lines[0],
            quantity: null,
            unitPrice: '123.456',
            uom: null,
          };
          body.assertions = {
            paid: true,
            invoiceNumber: 'Safe historical evidence',
            opaque: {
              commercial: ['123.456', 'SOURCE-TERMS-SECRET-47'],
              nested: { price: '123.456', terms: 'SOURCE-TERMS-SECRET-47' },
            },
          };
          const created = await create(body);
          const stored = await order(created.id);
          const beforeEffects = await effects(created.id);
          expect(stored.lines).toEqual([]);
          expect(stored.totalAmount).toBe('');
          const identities: Record<string, AuthUser> = {};
          for (const level of [
            'all',
            'neither',
            'cost-only',
            'terms-only',
            'no-po',
          ] as const) {
            identities[level] = {
              ...actor,
              id: randomUUID(),
              login: randomUUID(),
              roles: [],
              permissions:
                level === 'no-po'
                  ? []
                  : [
                      'purchase_order.read',
                      ...(level === 'all' || level === 'cost-only'
                        ? ['pricing.cost.read' as const]
                        : []),
                      ...(level === 'all' || level === 'terms-only'
                        ? ['pricing.supplier_terms.read' as const]
                        : []),
                    ],
            };
          }
          await prisma.authUser.createMany({
            data: Object.values(identities).map((user) => ({
              tenantId,
              id: user.id,
              login: user.login,
              displayName: user.displayName,
              rolesJson: user.roles,
              permissionsJson: user.permissions,
              isActive: true,
            })),
          });
          const requestContext = new RequestContextService();
          // Actual router/controller/guards and real DB-backed read collaborators.
          // Only token identity is synthetic; other controller constructor ports are
          // uninvoked in these GET routes and expose no mocked business response.
          const controllerPorts = Reflect.getMetadata(
            'design:paramtypes',
            ProcurementController,
          ) as Array<Type>;
          const module = await Test.createTestingModule({
            controllers: [ProcurementController],
            providers: [
              { provide: DirectTradeDraftService, useValue: {} },
              ...controllerPorts.map((port) => ({
                provide: port,
                useValue:
                  port === ProcurementService
                    ? procurement
                    : port === PurchaseOrderCommitmentService
                      ? commitment
                      : {},
              })),
              AuthGuard,
              PermissionsGuard,
              { provide: RequestContextService, useValue: requestContext },
              {
                provide: AuthService,
                useValue: {
                  authenticateBearerToken: async (token: string) => {
                    const user = identities[token];
                    if (!user) throw new UnauthorizedException();
                    return {
                      user,
                      auth: { source: 'api_token', tokenId: token },
                    };
                  },
                },
              },
            ],
          }).compile();
          const app = module.createNestApplication();
          app.use((_req: unknown, _res: unknown, next: () => void) =>
            tenant.run(tenantId, () =>
              requestContext.run({ requestId: randomUUID() }, next),
            ),
          );
          try {
            await app.init();
            const url =
              route === 'workspace'
                ? '/purchase-orders/' + created.id + '/workspace'
                : '/purchase-orders?q=' + encodeURIComponent(stored.poNo);
            const read = async (token: string) => {
              const response = await http(app.getHttpServer())
                .get(url)
                .set('Authorization', 'Bearer ' + token)
                .expect(200);
              const po =
                route === 'workspace'
                  ? response.body.purchaseOrder
                  : response.body.items.find(
                      (item: { id: string }) => item.id === created.id,
                    );
              expect(po).toBeDefined();
              return po.externalSource;
            };
            await http(app.getHttpServer()).get(url).expect(401);
            await http(app.getHttpServer())
              .get(url)
              .set('Authorization', 'Bearer no-po')
              .expect(403);
            const warmAuthorized = await read('all');
            const selected = await read(access);
            const authorizedAgain = await read('all');
            const restrictedAgain = await read('neither');
            expect(warmAuthorized.snapshot).toEqual(stored.externalSourceJson);
            expect(warmAuthorized.snapshot.input).toMatchObject(body);
            expect(authorizedAgain).toEqual(warmAuthorized);
            const safe = (source: typeof selected) => {
              expect(source).toMatchObject({
                reference: body.sourceReference,
                issuedAt: null,
                snapshot: {
                  input: {
                    supplierCompanyId: supplierId,
                    sourceReference: body.sourceReference,
                    executionAssessment: 'historical',
                    lines: [
                      expect.objectContaining({
                        lineId: body.lines[0].lineId,
                        requestedText: body.lines[0].requestedText,
                        productId: null,
                        quantity: null,
                        uom: null,
                      }),
                    ],
                  },
                },
              });
            };
            safe(selected);
            safe(restrictedAgain);
            const cost = access === 'all' || access === 'cost-only';
            const terms = access === 'all' || access === 'terms-only';
            if (cost)
              expect(selected.snapshot.input.lines[0].unitPrice).toBe(
                '123.456',
              );
            else expect(JSON.stringify(selected)).not.toContain('123.456');
            if (terms)
              expect(selected.snapshot.input.paymentTerms).toBe(
                body.paymentTerms,
              );
            else {
              expect(JSON.stringify(selected)).not.toContain(body.paymentTerms);
              expect(JSON.stringify(selected)).not.toContain('EXW');
            }
            // Arbitrary nested source assertions must not bypass either field permission.
            if (access !== 'all') {
              expect(JSON.stringify(restrictedAgain)).not.toContain('123.456');
              expect(JSON.stringify(restrictedAgain)).not.toContain(
                body.paymentTerms,
              );
            }
            expect(await order(created.id)).toEqual(stored);
            expect(await effects(created.id)).toEqual(beforeEffects);
          } finally {
            await app.close();
          }
        }),
    );
    // Controller projection over real imports; login and revocation are covered by the browser suite.
    it.each(
      (['issued', 'historical'] as const).flatMap((mode) =>
        (
          ['neither', 'cost', 'terms', 'both', 'wildcard', 'missing'] as const
        ).map((access) => ({ mode, access })),
      ),
    )(
      '$mode workspace protects current $access commercial rights',
      async ({ mode, access }) =>
        scoped(async () => {
          const files = uploads();
          const body = input(files);
          body.executionAssessment = mode;
          body.paymentTerms = 'WORKSPACE-PRIVATE-TERMS';
          body.lines[0].unitPrice = '123.456789';
          const created = await create(body, files);
          const nativeBefore = await commitment.getWorkspace(created.id, actor);
          const storedBefore = await order(created.id);
          const warmBefore = await procurement.listPurchaseOrders(
            nativeBefore.purchaseOrder.poNo,
            actor,
          );
          expect(warmBefore.map((item) => item.id)).toContain(created.id);
          const cost = ['cost', 'both', 'wildcard'].includes(access);
          const terms = ['terms', 'both', 'wildcard'].includes(access);
          const current: AuthUser | undefined =
            access === 'missing'
              ? undefined
              : {
                  ...actor,
                  permissions:
                    access === 'wildcard'
                      ? ['*' as never]
                      : [
                          'purchase_order.read',
                          ...(cost ? ['pricing.cost.read' as const] : []),
                          ...(terms
                            ? ['pricing.supplier_terms.read' as const]
                            : []),
                        ],
                };
          const controller = new ProcurementController(
            procurement,
            undefined as never,
            undefined as never,
            undefined as never,
            commitment,
            undefined as never,
            undefined as never,
            undefined as never,
          );
          const view = await controller.getPurchaseOrderWorkspace(
            created.id,
            current as AuthUser,
          );
          const json = JSON.stringify(view);
          const overview = await controller.getProcurementWorkspace(
            undefined,
            current,
          );
          const page = await controller.listPurchaseOrders(
            nativeBefore.purchaseOrder.poNo,
            undefined,
            '200',
            '0',
            current,
          );
          for (const items of [overview.purchaseOrders, page.items]) {
            const item = items.find((row) => row.id === created.id);
            expect(item).toBeDefined();
            expect(
              JSON.stringify(item).includes('WORKSPACE-PRIVATE-TERMS'),
            ).toBe(terms);
            expect(item!.currencyCode).toBe(cost ? body.currencyCode : null);
            expect(item!.totalAmount).toBe(
              cost ? nativeBefore.purchaseOrder.totalAmount : null,
            );
          }
          expect(
            await procurement.listPurchaseOrders(
              nativeBefore.purchaseOrder.poNo,
              actor,
            ),
          ).toEqual(warmBefore);
          expect(
            (
              await controller.listPurchaseOrders(
                nativeBefore.purchaseOrder.poNo,
                undefined,
                '200',
                '0',
                actor,
              )
            ).items,
          ).toEqual(warmBefore);
          expect(json.includes('WORKSPACE-PRIVATE-TERMS')).toBe(terms);
          expect(json.includes('123.456789')).toBe(cost);
          expect(view.purchaseOrder.paymentTerms).toBe(
            terms ? body.paymentTerms : null,
          );
          expect(view.purchaseOrder.incoterm).toBe(
            terms ? body.incoterm : null,
          );
          expect(view.purchaseOrder.currencyCode).toBe(
            cost ? body.currencyCode : null,
          );
          expect(view.purchaseOrder.totalAmount).toBe(
            cost ? nativeBefore.purchaseOrder.totalAmount : null,
          );
          if (mode === 'issued') {
            expect(view.lines).toHaveLength(1);
            expect(view.lines[0].unitCost).toBe(
              cost ? nativeBefore.lines[0].unitCost : null,
            );
            expect(view.lines[0].lineTotal).toBe(
              cost ? nativeBefore.lines[0].lineTotal : null,
            );
            expect(view.lines[0].quantity).toBe(nativeBefore.lines[0].quantity);
          }
          expect(await order(created.id)).toEqual(storedBefore);
          expect(await commitment.getWorkspace(created.id, actor)).toEqual(
            nativeBefore,
          );
          const internal = await commitment.getWorkspace(created.id);
          expect(internal.purchaseOrder.paymentTerms).toBe(body.paymentTerms);
          if (cost && terms) expect(view).toEqual(nativeBefore);
        }),
    );

    // Current creator permissions at the public lookup boundary.
    it.each([
      ['applying', 'neither'],
      ['applying', 'cost-only'],
      ['applying', 'terms-only'],
      ['applying', 'both'],
      ['applying', 'wildcard'],
      ['applied', 'neither'],
      ['applied', 'cost-only'],
      ['applied', 'terms-only'],
      ['applied', 'both'],
      ['applied', 'wildcard'],
    ] as const)(
      '%s lookup projects current %s commercial rights without changing the source',
      async (state, access) =>
        scoped(async () => {
          const files = uploads();
          const body = input(files);
          body.executionAssessment = 'historical';
          body.paymentTerms = 'LOOKUP-PRIVATE-TERMS-47';
          body.lines[0].unitPrice = '123.456789';
          body.assertions = {
            opaque: {
              extensions: [
                'LOOKUP-OPAQUE-47',
                '123.456789',
                'LOOKUP-PRIVATE-TERMS-47',
              ],
            },
          };
          const reviewed = await preview(body);
          if (state === 'applying') {
            const held = uploadsDir + '-held';
            fs.renameSync(uploadsDir, held);
            try {
              fs.writeFileSync(uploadsDir, 'Synthetic storage fault', {
                flag: 'wx',
              });
              await expect(
                apply(request(reviewed), files),
              ).rejects.toMatchObject({ status: 503 });
            } finally {
              if (
                fs.existsSync(uploadsDir) &&
                fs.lstatSync(uploadsDir).isFile()
              )
                fs.unlinkSync(uploadsDir);
              fs.renameSync(held, uploadsDir);
            }
          } else await apply(request(reviewed), files);
          const stored = await prisma.externalIntakePreview.findFirstOrThrow({
            where: { tenantId, id: reviewed.previewId },
          });
          const canonical = stored.canonicalJson as Array<{ entityId: string }>;
          expect(canonical).toHaveLength(1);
          const nativeBefore = (await order(canonical[0].entityId))
            .externalSourceJson;
          const cost = ['cost-only', 'both', 'wildcard'].includes(access);
          const terms = ['terms-only', 'both', 'wildcard'].includes(access);
          const current: AuthUser = {
            ...actor,
            permissions: [
              ...actor.permissions.filter(
                (code) =>
                  code !== 'pricing.cost.read' &&
                  code !== 'pricing.supplier_terms.read',
              ),
              ...(access === 'wildcard'
                ? ['*' as never]
                : [
                    ...(cost ? ['pricing.cost.read' as const] : []),
                    ...(terms ? ['pricing.supplier_terms.read' as const] : []),
                  ]),
            ],
          };
          // Scoped current actor evidence; not a session/token fabrication claim.
          const response = await service.lookup(reviewed.previewId, current);
          expect(response.ledgerStatus).toBe(state);
          if (state === 'applied')
            expect(response.receipt?.files).toHaveLength(1);
          else expect(response.receipt).toBeNull();
          expect(
            (
              await prisma.externalIntakePreview.findFirstOrThrow({
                where: { tenantId, id: reviewed.previewId },
              })
            ).inputJson,
          ).toEqual(stored.inputJson);
          expect(
            (await order(canonical[0].entityId)).externalSourceJson,
          ).toEqual(nativeBefore);
          const json = JSON.stringify(response);
          expect(json).toContain(body.sourceReference);
          if (cost)
            expect(JSON.stringify(response.input)).toContain('123.456789');
          else {
            expect(json).not.toContain('123.456789');
            expect(json).not.toContain('"currencyCode":"EUR"');
          }
          if (terms)
            expect(JSON.stringify(response.input)).toContain(
              'LOOKUP-PRIVATE-TERMS-47',
            );
          else {
            expect(json).not.toContain('LOOKUP-PRIVATE-TERMS-47');
            expect(json).not.toContain('"incoterm":"EXW"');
          }
          if (cost && terms)
            expect(JSON.stringify(response.input)).toContain(
              'LOOKUP-OPAQUE-47',
            );
          else expect(json).not.toContain('LOOKUP-OPAQUE-47');
        }),
    );
  });
});

import { DirectTradeDraftService } from '../procurement/direct-trade-draft.service';
import { ExternalInboundService } from './external-inbound.service';
import type { ExternalInboundInput } from './external-inbound.types';
import { LogisticsMovementService } from './logistics-movement.service';
import { LogisticsService } from './logistics.service';
import { ShipmentWorkspaceBuilder } from './shipment-workspace-builder.service';
import { InventoryService } from '../inventory/inventory.service';
import { inventoryQuantity } from '../inventory/inventory-quantity';
import { ProductsService } from '../products/products.service';
import { CompaniesService } from '../companies/companies.service';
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
import { ProcurementService } from '../procurement/procurement.service';
import { PurchaseOrderCommitmentService } from '../procurement/purchase-order-commitment.service';
import { ExternalPurchaseOrderService } from '../procurement/external-purchase-order.service';
import type { ExternalPurchaseOrderInput } from '../procurement/external-purchase-order.types';

import { Test } from '@nestjs/testing';
import {
  Type,
  UnauthorizedException,
  type INestApplication,
} from '@nestjs/common';
import http from 'supertest';
import { LogisticsController } from './logistics.controller';
import { OperationalApiController } from '../public-api/operational-api.controller';
import { IdempotencyService } from '../common/idempotency.service';
import { AuthService } from '../auth/auth.service';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequestContextService } from '../common/request-context.service';
import { EmailConnectionService } from '../email/email-connection.service';

// Required suite: a missing flag/URL is a harness failure, never a required skip.
// Root supplies and destroys the disposable PG database. Immutable evidence stays.
describe('external inbound import on real PostgreSQL', () => {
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
    login: `inbound-${randomUUID()}`,
    displayName: 'Synthetic purchaser',
    roles: ['purchaser', 'logistician'],
    permissions: [
      'inbox.read',
      'shipment.read',
      'shipment.write',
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
    login: `inbound-${randomUUID()}`,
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
  let inbound: ExternalInboundService;
  let movement: LogisticsMovementService;
  let logistics: LogisticsService;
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
    const inventory = new InventoryService(
      {} as never,
      procurement,
      {} as never,
      prisma,
      audit,
      tenant,
    );
    const products = new ProductsService(prisma, audit, tenant);
    const companies = new CompaniesService(prisma, audit, tenant);
    logistics = new LogisticsService(
      new ShipmentWorkspaceBuilder(procurement, {} as never),
      procurement,
      {} as never,
      products,
      companies,
      inventory,
      prisma,
      audit,
      alerts as never,
      {} as never,
      tenant,
      {} as never,
    );
    movement = new LogisticsMovementService(
      prisma,
      tenant,
      audit,
      tasks,
      alerts as never,
      inventory,
    );
    inbound = new ExternalInboundService(
      prisma,
      tenant,
      intake,
      attachments,
      movement,
      logistics,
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
  async function parent(
    mode: 'active' | 'historical' | 'unconfirmed' = 'active',
  ) {
    const body = input();
    body.lines = [0, 1, 2].map((index) => ({
      lineId: `po-line-${index}`,
      productId,
      requestedText: `Actual synthetic PO line ${index}`,
      quantity: '10',
      unitPrice: '1',
      uom: 'pcs',
    }));
    if (mode === 'historical') {
      body.executionAssessment = 'historical';
      body.lines = [
        {
          lineId: 'archival-unknown',
          productId: null,
          requestedText: 'Literal unknown archival SKU',
          quantity: null,
          unitPrice: null,
          uom: null,
        },
      ];
      delete body.currencyCode;
      delete body.sourceIssuedAt;
      delete body.paymentTerms;
      delete body.incoterm;
    }
    const created = await create(body);
    let po = await order(created.id);
    if (mode === 'active') {
      await scoped(() =>
        commitment.confirm(
          po.id,
          {
            expectedRevision: po.revision,
            paymentTerms: 'Net 30',
            incoterm: 'EXW',
            channel: 'email',
            counterparty: 'synthetic@example.test',
            occurredAt: '2026-10-08T12:00:00Z',
            externalRef: 'Explicit test supplier confirmation',
            lines: po.lines.map((line) => ({
              lineId: line.id,
              confirmedQty: 10,
            })),
          },
          actor,
          randomUUID(),
        ),
      );
      po = await order(po.id);
    }
    return { po, body };
  }
  function inboundInput(
    parents: Awaited<ReturnType<typeof parent>>[],
    originals = uploads('Original inbound evidence'),
  ): ExternalInboundInput {
    const historical = parents[0].po.origin === 'external_history';
    return {
      supplierCompanyId: supplierId,
      sourceReference: `SHIP / ${randomUUID()}`,
      executionAssessment: historical ? 'historical' : 'active',
      trackingRef: ' literal tracking / 01 ',
      containerNo: 'Container-007',
      documentNumbers: ['INV-0007', 'INV-0008'],
      assertions: {
        received: true,
        paid: true,
        receivedDate: '2020-03-01',
        privateTerms: 'Cost is 7',
      },
      lines: parents.map(({ po, body }, index) => ({
        lineId: `intake-${index}`,
        purchaseOrderId: po.id,
        sourceLineId: historical ? body.lines[0].lineId : po.lines[0].id,
        productId: historical ? null : productId,
        requestedText: historical
          ? 'Literal unknown archival SKU'
          : 'Reviewed one of three actual lines',
        quantity: historical ? null : '2',
        uom: historical ? null : 'pcs',
      })),
      files: input(originals).files,
    };
  }
  type InboundPreview = Awaited<ReturnType<ExternalInboundService['preview']>>;
  const inboundPreview = (body: ExternalInboundInput, user = actor) =>
    scoped(() => inbound.preview(body, user));
  const inboundRequest = (reviewed: InboundPreview): IntakeApplyRequest => ({
    previewId: reviewed.previewId,
    previewHash: reviewed.previewHash,
    operationKey: randomUUID(),
    acknowledgedLineIds: reviewed.reconciliation.unmatchedLineIds,
  });
  const inboundApply = (
    command: IntakeApplyRequest,
    originals = uploads('Original inbound evidence'),
    user = actor,
  ) => scoped(() => inbound.apply(command, originals, user));
  async function importInbound(
    body: ExternalInboundInput,
    originals = uploads('Original inbound evidence'),
  ) {
    const reviewed = await inboundPreview(body);
    const command = inboundRequest(reviewed);
    return {
      reviewed,
      command,
      receipt: await inboundApply(command, originals),
    };
  }
  async function inboundEffects() {
    return scoped(async () => ({
      groups: await prisma.externalInboundGroup.count({ where: { tenantId } }),
      legs: await prisma.logShipment.count({ where: { tenantId } }),
      lines: await prisma.logShipmentLine.count({ where: { tenantId } }),
      tasks: await prisma.task.count({
        where: { tenantId, sourceType: 'shipment' },
      }),
      movements: await prisma.logInventoryMovement.count({
        where: { tenantId },
      }),
      finance: await prisma.finBalanceEntry.count({ where: { tenantId } }),
      financeEvents: await prisma.finBalanceEvent.count({
        where: { tenantId },
      }),
      allocations: await prisma.logInventoryAllocation.count({
        where: { tenantId },
      }),
    }));
  }
  const copyOf = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const ledgerCounts = () =>
    scoped(async () => ({
      previews: await prisma.externalIntakePreview.count({
        where: { tenantId },
      }),
      operations: await prisma.externalIntakeOperation.count({
        where: { tenantId },
      }),
      attachments: await prisma.attachment.count({ where: { tenantId } }),
    }));
  const setActorActive = (isActive: boolean) =>
    scoped(() =>
      prisma.authUser.update({ where: { id: actor.id }, data: { isActive } }),
    );
  const legsForSource = (sourceReference: string) =>
    scoped(() =>
      prisma.logShipment.count({
        where: {
          tenantId,
          externalGroup: {
            sourceJson: {
              path: ['input', 'sourceReference'],
              equals: sourceReference,
            },
          },
        },
      }),
    );
  const shipment = (id: string) =>
    scoped(() =>
      prisma.logShipment.findFirstOrThrow({ where: { id, tenantId } }),
    );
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
  // Bearer token = one of these levels. Only token identity is synthetic.
  const httpIdentities = (basePermissions: string[]) =>
    Object.fromEntries(
      ['all', 'none', 'cost', 'terms', 'denied'].map((level) => [
        level,
        {
          ...actor,
          permissions:
            level === 'denied'
              ? []
              : [
                  ...basePermissions,
                  ...(level === 'all' || level === 'cost'
                    ? ['pricing.cost.read']
                    : []),
                  ...(level === 'all' || level === 'terms'
                    ? ['pricing.supplier_terms.read']
                    : []),
                ],
        } as AuthUser,
      ]),
    );
  // The actual router, controller and guards over the real DB-backed services.
  async function withHttpApp(
    controller: Type,
    identities: Record<string, AuthUser>,
    run: (
      server: ReturnType<INestApplication['getHttpServer']>,
    ) => Promise<void>,
  ) {
    const context = new RequestContextService();
    const ports = Reflect.getMetadata(
      'design:paramtypes',
      controller,
    ) as Array<Type>;
    const module = await Test.createTestingModule({
      controllers: [controller],
      providers: [
        { provide: DirectTradeDraftService, useValue: {} },
        ...ports.map((port) => ({
          provide: port,
          useValue:
            port === LogisticsService
              ? logistics
              : port === LogisticsMovementService
                ? movement
                : port === IdempotencyService
                  ? new IdempotencyService(prisma)
                  : {},
        })),
        AuthGuard,
        PermissionsGuard,
        { provide: RequestContextService, useValue: context },
        {
          provide: AuthService,
          useValue: {
            authenticateBearerToken: async (token: string) => {
              const user = identities[token];
              if (!user) throw new UnauthorizedException();
              return { user, auth: { source: 'api_token', tokenId: token } };
            },
          },
        },
      ],
    }).compile();
    const app = module.createNestApplication();
    app.use((_req: unknown, _res: unknown, next: () => void) =>
      tenant.run(tenantId, () =>
        context.run({ requestId: randomUUID() }, next),
      ),
    );
    try {
      await scoped(() => app.init());
      await run(app.getHttpServer());
    } finally {
      await app.close();
    }
  }

  beforeAll(async () => {
    if (
      process.env.FEAT136_INBOUND_PG_TESTS !== 'true' ||
      !process.env.TEST_POSTGRES_URL
    )
      throw new Error(
        'Requires FEAT136_INBOUND_PG_TESTS=true and disposable TEST_POSTGRES_URL',
      );
    const url = new URL(process.env.TEST_POSTGRES_URL);
    url.searchParams.set('connection_limit', '1');
    url.searchParams.set('pool_timeout', '2');
    process.env.DATABASE_URL = url.toString();
    process.env.DATABASE_AUTO_CONNECT = 'true';
    process.env.DATABASE_BASELINE_SEED = 'false';
    process.env.TENANT_GUARD_GLOBAL = 'true';
    uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'external-inbound-'));
    process.env.UPLOADS_DIR = uploadsDir;
    prisma = wrapPrismaServiceWithTenantGuard(new PrismaService(tenant));
    expect(await prisma.connectIfConfigured()).toBe(true);
    for (const id of [tenantId, foreignTenantId])
      await tenant.run(id, () =>
        prisma.tenant.create({
          data: {
            id,
            name: 'Disposable synthetic tenant',
            slug: `inbound-${id}`,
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
      path.basename(uploadsDir).startsWith('external-inbound-')
    )
      fs.rmSync(uploadsDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  describe('selecting what arrives', () => {
    it.each([1, 2])(
      'creates %i PO legs, each selecting exactly one of three confirmed lines, with every original and no execution',
      async (count) =>
        scoped(async () => {
          const parents = [];
          for (let i = 0; i < count; i++) parents.push(await parent());
          const originals = uploads('Original inbound evidence');
          originals.push({
            ...uploads('Second invoice evidence', 'invoice-2.txt')[0],
            fileId: 'invoice-2',
          });
          const body = inboundInput(parents, originals);
          await logistics.listShipments(); // warm the actual shared cache
          const before = await inboundEffects();
          const result = await importInbound(body, originals);
          expect(result.receipt.canonicalEntities).toHaveLength(count);
          expect(result.receipt.files).toHaveLength(2);
          expect(result.receipt.counts.created).toBe(count);
          expect(
            new Set(
              result.receipt.canonicalEntities.map(
                (leg) => leg.parentPurchaseOrderId,
              ),
            ),
          ).toEqual(new Set(parents.map((entry) => entry.po.id)));
          for (const entity of result.receipt.canonicalEntities) {
            const leg = await prisma.logShipment.findFirstOrThrow({
              where: { id: entity.entityId, tenantId },
              include: { lines: true, events: true },
            });
            expect(leg.status).toBe('planned');
            expect(leg.lines).toHaveLength(1);
            expect(leg.lines[0].purchaseOrderLineId).toBe(
              body.lines.find(
                (line) => line.purchaseOrderId === entity.parentPurchaseOrderId,
              )!.sourceLineId,
            );
            expect(leg.lines[0].quantity.toString()).toBe('2');
            expect(leg.lines[0].receivedQty.toString()).toBe('0');
            expect(leg.lines[0].supplierDispatchedQty.toString()).toBe('0');
            expect(leg.events).toEqual([]);
            expect(entity.externalReference).toBe(body.sourceReference);
            expect(
              (
                await logistics.listShipments(
                  undefined,
                  undefined,
                  undefined,
                  actor,
                )
              ).some((entry) => entry.id === entity.entityId),
            ).toBe(true);
          }
          for (const file of result.receipt.files) {
            const stored = await attachments.readVerifiedStoredIntakeSource(
              file.attachmentId,
              actor,
              file,
              result.receipt.canonicalEntities,
            );
            expect(
              stored.buffer.equals(
                originals.find((source) => source.fileId === file.fileId)!.file
                  .buffer,
              ),
            ).toBe(true);
          }
          expect(await inboundEffects()).toEqual({
            ...before,
            groups: before.groups + 1,
            legs: before.legs + count,
            lines: before.lines + count,
            tasks: before.tasks + count,
          });
        }),
    );
    it.each([
      'empty',
      'duplicate',
      'zero',
      'foreign-line',
      'foreign-parent',
      'unconfirmed',
      'insufficient',
      'mixed',
      'mixed-active-shape',
    ] as const)(
      'refuses a %s selection with zero inbound effects',
      async (kind) =>
        scoped(async () => {
          const p = await parent(
            kind === 'unconfirmed' ? 'unconfirmed' : 'active',
          );
          const body = inboundInput([p]);
          if (kind === 'empty') body.lines = [];
          if (kind === 'duplicate')
            body.lines.push({ ...body.lines[0], lineId: 'duplicate' });
          if (kind === 'zero') body.lines[0].quantity = '0';
          if (kind === 'foreign-line')
            body.lines[0].sourceLineId = randomUUID();
          if (kind === 'foreign-parent') {
            const outsider: AuthUser = {
              ...actor,
              id: randomUUID(),
              tenantId: foreignTenantId,
              login: randomUUID(),
            };
            const foreign = await tenant.run(foreignTenantId, async () => {
              await prisma.authUser.create({
                data: {
                  id: outsider.id,
                  tenantId: foreignTenantId,
                  login: outsider.login,
                  displayName: outsider.displayName,
                  rolesJson: outsider.roles,
                  permissionsJson: outsider.permissions,
                },
              });
              const foreignInput = {
                ...input(),
                supplierCompanyId: foreignSupplierId,
              };
              const viewed = await service.preview(foreignInput, outsider);
              return service.apply(request(viewed), uploads(), outsider);
            });
            body.lines[0].purchaseOrderId =
              foreign.canonicalEntities[0].entityId;
          }
          if (kind === 'insufficient') body.lines[0].quantity = '11';
          if (kind === 'mixed') {
            const history = await parent('historical');
            body.lines.push({
              ...inboundInput([history]).lines[0],
              lineId: 'mixed',
            });
          }
          if (kind === 'mixed-active-shape') {
            // Shaped like an active line, so only the parent's own history refuses it.
            const history = await parent('historical');
            body.lines.push({
              ...body.lines[0],
              lineId: 'mixed',
              purchaseOrderId: history.po.id,
              sourceLineId: randomUUID(),
            });
          }
          const before = await inboundEffects();
          const refusals: Record<typeof kind, RegExp> = {
            empty: /Select 1.1000 actual source lines/,
            duplicate: /Duplicate source selection/,
            zero: /quantity is not representable/,
            'foreign-line': /does not belong to its actual PO/,
            'foreign-parent': /must name a visible actual supplier PO/,
            unconfirmed: /supplier confirmation required/,
            insufficient: /Resolve the reviewed conflicts/,
            mixed: /sourceLineId must be a UUID/,
            'mixed-active-shape': /Mixed active\/history parents/,
          };
          await expect(importInbound(body)).rejects.toThrow(refusals[kind]);
          expect(await inboundEffects()).toEqual(before);
        }),
    );
    it('maps an unreceived imported line on a partially received confirmed PO, and only then allows active inbound', async () =>
      scoped(async () => {
        const source = input();
        source.lines = [
          {
            lineId: 'known',
            requestedText: 'Known line',
            productId,
            quantity: '2',
            unitPrice: '1',
            uom: 'pcs',
          },
          {
            lineId: 'unknown',
            requestedText: 'Unmatched line',
            productId: null,
            quantity: '2',
            unitPrice: '1',
            uom: 'pcs',
          },
        ];
        const created = await create(source);
        let po = await order(created.id);
        await commitment.confirm(
          po.id,
          {
            expectedRevision: po.revision,
            paymentTerms: 'Net 30',
            incoterm: 'EXW',
            channel: 'email',
            counterparty: 'synthetic@example.test',
            occurredAt: '2026-10-08T12:00:00Z',
            externalRef: 'Confirmed synthetic issue',
            lines: po.lines.map((line) => ({
              lineId: line.id,
              confirmedQty: 2,
            })),
          },
          actor,
          randomUUID(),
        );
        po = await order(po.id);
        const known = po.lines.find((line) => line.productId === productId)!;
        const unknown = po.lines.find((line) => !line.productId)!;
        // A different line has a receipt; this target line still has zero receipts.
        await prisma.$transaction(async (tx) => {
          await tx.procPurchaseOrderLine.update({
            where: { id: known.id },
            data: { receivedQty: new Prisma.Decimal(1) },
          });
          await tx.procPurchaseOrder.update({
            where: { id: po.id },
            data: { status: 'partially_received' },
          });
        });
        po = await order(po.id);
        const sourceBefore = JSON.stringify(po.externalSourceJson);
        const effectsBefore = await inboundEffects();
        const selected = inboundInput([{ po, body: source }]);
        selected.lines[0].sourceLineId = unknown.id;
        selected.lines[0].productId = null;
        await expect(inboundPreview(selected)).rejects.toMatchObject({
          status: 409,
          response: {
            code: 'INBOUND_PARENT_PRODUCT_UNMAPPED',
            purchaseOrderId: po.id,
            lineId: unknown.id,
          },
        });
        expect(await inboundEffects()).toEqual(effectsBefore);
        const command = {
          expectedRevision: po.revision,
          productId,
          reason: 'Reviewed catalog match',
        };
        const key = randomUUID();
        await commitment.mapExternalLineProduct(
          po.id,
          unknown.id,
          command,
          actor,
          key,
        );
        await commitment.mapExternalLineProduct(
          po.id,
          unknown.id,
          command,
          actor,
          key,
        );
        await expect(
          commitment.mapExternalLineProduct(
            po.id,
            unknown.id,
            { ...command, reason: 'Different mapping under reused key' },
            actor,
            key,
          ),
        ).rejects.toMatchObject({ status: 409 });
        await expect(
          commitment.mapExternalLineProduct(
            po.id,
            unknown.id,
            command,
            actor,
            randomUUID(),
          ),
        ).rejects.toMatchObject({ status: 409 });
        po = await order(po.id);
        expect(po.lines.find((line) => line.id === unknown.id)?.productId).toBe(
          productId,
        );
        expect(
          po.lines.find((line) => line.id === known.id)?.receivedQty.toString(),
        ).toBe('1');
        expect(JSON.stringify(po.externalSourceJson)).toBe(sourceBefore);
        expect(po.status).toBe('partially_received');
        expect(po.supplierConfirmedAt).not.toBeNull();
        expect(await inboundEffects()).toEqual(effectsBefore);
        selected.lines[0].productId = productId;
        const reviewed = await inboundPreview(selected);
        const receipt = await inboundApply(inboundRequest(reviewed));
        expect(receipt.canonicalEntities).toHaveLength(1);
        const nativeLine = await prisma.logShipmentLine.findFirstOrThrow({
          where: {
            tenantId,
            shipmentId: receipt.canonicalEntities[0].entityId,
          },
        });
        expect(nativeLine.purchaseOrderLineId).toBe(unknown.id);
        expect(nativeLine.productId).toBe(productId);
        expect(await inboundEffects()).toMatchObject({
          groups: effectsBefore.groups + 1,
          legs: effectsBefore.legs + 1,
          lines: effectsBefore.lines + 1,
          movements: effectsBefore.movements,
        });
      }));
    it('refuses a legal Decimal(18,6) quantity that cannot roundtrip through Number before any intake effect', async () =>
      scoped(async () => {
        const p = await parent();
        const literal = '100000000000.000001';
        expect(inventoryQuantity(literal).toFixed(6)).toBe(literal);
        const body = inboundInput([p]);
        body.lines[0].quantity = literal;
        const before = await inboundEffects();
        const ledgerBefore = await ledgerCounts();
        // Existing real confirmation is 10. This explicit normalization error occurs
        // before free-quantity reconciliation; no huge financial confirmation is seeded.
        await expect(inboundPreview(body)).rejects.toThrow(
          'Quantity cannot roundtrip through native movement',
        );
        expect(await inboundEffects()).toEqual(before);
        expect(await ledgerCounts()).toEqual(ledgerBefore);
      }));
    it('keeps a representable six-place quantity in intake and in ordinary reservation', async () =>
      scoped(async () => {
        const p = await parent();
        const body = inboundInput([p]);
        body.lines[0].quantity = '2.000001';
        const imported = await importInbound(body);
        const intakeLines = await prisma.logShipmentLine.findMany({
          where: {
            tenantId,
            shipmentId: imported.receipt.canonicalEntities[0].entityId,
          },
        });
        expect(intakeLines).toHaveLength(1);
        expect(intakeLines[0].purchaseOrderLineId).toBe(p.po.lines[0].id);
        expect(intakeLines[0].quantity.toFixed(6)).toBe('2.000001');
        const ordinary = await movement.createInboundShipment(
          p.po.id,
          { lines: [{ sourceLineId: p.po.lines[0].id, quantity: 2.000001 }] },
          actor,
          randomUUID(),
        );
        const ordinaryLines = await prisma.logShipmentLine.findMany({
          where: { tenantId, shipmentId: ordinary.shipment.id },
        });
        expect(ordinaryLines).toHaveLength(3);
        expect(
          ordinaryLines
            .find((line) => line.purchaseOrderLineId === p.po.lines[0].id)!
            .quantity.toFixed(6),
        ).toBe('2.000001');
        expect(
          ordinaryLines
            .filter((line) => line.purchaseOrderLineId !== p.po.lines[0].id)
            .map((line) => line.quantity.toString()),
        ).toEqual(['10', '10']);
      }));
    it('reserves across different groups under the PO lock without overallocating', async () =>
      scoped(async () => {
        const p = await parent();
        const left = inboundInput([p]);
        left.lines[0].quantity = '7';
        const right = { ...left, sourceReference: `OTHER-${randomUUID()}` };
        const [a, b] = await Promise.all([
          inboundPreview(left),
          inboundPreview(right),
        ]);
        const results = await Promise.allSettled([
          inboundApply(inboundRequest(a)),
          inboundApply(inboundRequest(b)),
        ]);
        expect(
          results.filter((result) => result.status === 'fulfilled'),
        ).toHaveLength(1);
        expect(
          results.filter((result) => result.status === 'rejected'),
        ).toHaveLength(1);
        const lines = await prisma.logShipmentLine.findMany({
          where: { tenantId, purchaseOrderLineId: p.po.lines[0].id },
        });
        expect(lines).toHaveLength(1);
        expect(lines[0].quantity.toString()).toBe('7');
      }));
    it('does not accept a request-body strict flag on the ordinary route as an intake capability', async () =>
      scoped(async () => {
        const p = await parent();
        const untrustedBody = {
          lines: [{ sourceLineId: p.po.lines[0].id, quantity: 2 }],
          strict: true,
          strictSourceSelection: true,
        };
        const result = await movement.createInboundShipment(
          p.po.id,
          untrustedBody,
          actor,
          randomUUID(),
        );
        const rows = await prisma.logShipmentLine.findMany({
          where: { tenantId, shipmentId: result.shipment.id },
        });
        expect(rows).toHaveLength(3);
        expect(rows.map((line) => line.quantity.toString()).sort()).toEqual([
          '10',
          '10',
          '2',
        ]);
      }));
    it('blocks unknown execution and requires every named archival unmatched acknowledgement', async () =>
      scoped(async () => {
        const active = inboundInput([await parent()]);
        active.executionAssessment = 'unknown';
        const unknown = await inboundPreview(active);
        expect(unknown.reconciliation.blockingReasons).toContain(
          'execution_not_confirmed',
        );
        await expect(inboundApply(inboundRequest(unknown))).rejects.toThrow();
        const history = await inboundPreview(
          inboundInput([await parent('historical')]),
        );
        const before = await inboundEffects();
        await expect(
          inboundApply({ ...inboundRequest(history), acknowledgedLineIds: [] }),
        ).rejects.toMatchObject({
          response: { code: 'INTAKE_UNMATCHED_ACK_REQUIRED' },
        });
        expect(await inboundEffects()).toEqual(before);
      }));
  });

  describe('one source, one group', () => {
    it('cold replay and a new actor, key and reordered local IDs converge on one group, legs and originals', async () =>
      scoped(async () => {
        const parents = [await parent(), await parent()];
        const originals = uploads('Original inbound evidence');
        originals.push({
          ...uploads('Second exact original', 'second.txt')[0],
          fileId: 'second',
        });
        const body = inboundInput(parents, originals);
        const first = await importInbound(body, originals);
        restart();
        expect(await inboundApply(first.command, [])).toEqual(first.receipt);
        expect(
          await inboundApply(
            { ...first.command, operationKey: randomUUID() },
            [],
          ),
        ).toEqual(first.receipt);
        const fresh = copyOf(body);
        fresh.lines.reverse().forEach((line, i) => {
          line.lineId = `fresh-${i}`;
        });
        const next = [...originals]
          .reverse()
          .map((source, i) => ({ ...source, fileId: `fresh-file-${i}` }));
        fresh.files = input(next).files;
        const reviewed = await inboundPreview(fresh, otherActor);
        const before = await inboundEffects();
        const second = await inboundApply(
          inboundRequest(reviewed),
          next,
          otherActor,
        );
        expect(second.canonicalEntities).toEqual(
          first.receipt.canonicalEntities,
        );
        expect(second.files.map((file) => file.attachmentId).sort()).toEqual(
          first.receipt.files.map((file) => file.attachmentId).sort(),
        );
        expect(second.counts.found).toBe(2);
        expect(await inboundEffects()).toEqual(before);
      }));
    it('concurrent actors with distinct keys for one source converge after any genuine busy lease', async () =>
      scoped(async () => {
        const body = inboundInput([await parent()]);
        const a = await inboundPreview(body);
        const b = await inboundPreview(body, otherActor);
        const commands = [inboundRequest(a), inboundRequest(b)];
        const users = [actor, otherActor];
        const results = await Promise.allSettled(
          commands.map((command, i) =>
            inboundApply(command, undefined, users[i]),
          ),
        );
        const receipts = [];
        for (let i = 0; i < results.length; i++) {
          const result = results[i];
          if (result.status === 'fulfilled') receipts.push(result.value);
          else {
            expect(result.reason).toMatchObject({ status: 409 });
            expect(result.reason.response.code).toMatch(/IN_PROGRESS/);
            await expireLease(commands[i].previewId);
            receipts.push(await inboundApply(commands[i], undefined, users[i]));
          }
        }
        expect(receipts[0].canonicalEntities).toEqual(
          receipts[1].canonicalEntities,
        );
        expect(receipts[0].files[0].attachmentId).toBe(
          receipts[1].files[0].attachmentId,
        );
      }));
    it.each(['quantity', 'mode', 'bytes', 'document-number'] as const)(
      'conflicts on the same reference with a changed %s',
      async (change) =>
        scoped(async () => {
          const body = inboundInput([await parent()]);
          await importInbound(body);
          const files = uploads(
            change === 'bytes'
              ? 'Changed evidence'
              : 'Original inbound evidence',
          );
          const changed = copyOf(body);
          if (change === 'quantity') changed.lines[0].quantity = '3';
          if (change === 'mode') changed.executionAssessment = 'historical';
          if (change === 'document-number')
            changed.documentNumbers = ['INV-DIFFERENT'];
          changed.files = input(files).files;
          const before = await inboundEffects();
          if (change === 'mode') {
            // A historical claim on an active parent is refused at review.
            await expect(inboundPreview(changed)).rejects.toThrow(
              /Mixed active\/history parents/,
            );
          } else {
            const reviewed = await inboundPreview(changed);
            expect(reviewed.reconciliation.blockingReasons).toContain(
              'source_reference_conflict',
            );
            await expect(
              inboundApply(inboundRequest(reviewed), files),
            ).rejects.toMatchObject({ status: 409 });
          }
          expect(await inboundEffects()).toEqual(before);
        }),
    );
    it('keeps different invoice references distinct even with identical bytes and PO line', async () =>
      scoped(async () => {
        const p = await parent();
        const body = inboundInput([p]);
        body.sourceReference = 'INVOICE-A-' + randomUUID();
        const a = await importInbound(body);
        const b = await importInbound({
          ...body,
          sourceReference: 'INVOICE-B-' + randomUUID(),
        });
        expect(a.receipt.canonicalEntities[0].entityId).not.toBe(
          b.receipt.canonicalEntities[0].entityId,
        );
        expect(a.receipt.files[0].attachmentId).not.toBe(
          b.receipt.files[0].attachmentId,
        );
        const lines = await prisma.logShipmentLine.findMany({
          where: { tenantId, purchaseOrderLineId: p.po.lines[0].id },
        });
        expect(lines).toHaveLength(2);
        expect(
          lines
            .reduce(
              (sum, line) => sum.add(line.quantity),
              new Prisma.Decimal(0),
            )
            .toString(),
        ).toBe('4');
      }));
    it('finds an unproven ordinary shipment as related and never claims or recreates it', async () =>
      scoped(async () => {
        const p = await parent();
        const body = inboundInput([p]);
        const legacy = await movement.createInboundShipment(
          p.po.id,
          { trackingRef: body.sourceReference },
          actor,
          randomUUID(),
        );
        const before = await inboundEffects();
        const reviewed = await inboundPreview(body);
        expect(reviewed.reconciliation.blockingReasons).toContain(
          'unproven_related_source',
        );
        expect(reviewed.reconciliation.details.related).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: legacy.shipment.id }),
          ]),
        );
        await expect(inboundApply(inboundRequest(reviewed))).rejects.toThrow();
        expect(await inboundEffects()).toEqual(before);
        expect((await shipment(legacy.shipment.id)).externalGroupId).toBeNull();
      }));
    it('an applied no-file lookup denies a changed actor and checks every current parent identity', async () =>
      scoped(async () => {
        const body = inboundInput([await parent(), await parent()]);
        const first = await importInbound(body);
        expect(
          (await inbound.lookup(first.command.previewId, actor))
            .canonicalEntities,
        ).toHaveLength(2);
        await setActorActive(false);
        await expect(inboundApply(first.command, [])).rejects.toMatchObject({
          status: 403,
        });
        await setActorActive(true);
        const manager: AuthUser = {
          ...actor,
          id: randomUUID(),
          login: randomUUID(),
          roles: ['sales_manager', 'purchaser', 'logistician'],
        };
        await scoped(async () => {
          await prisma.authUser.create({
            data: {
              id: manager.id,
              tenantId,
              login: manager.login,
              displayName: manager.displayName,
              rolesJson: manager.roles,
              permissionsJson: manager.permissions,
              isActive: true,
            },
          });
          await prisma.crmCompany.update({
            where: { id: supplierId },
            data: { managerUserId: manager.id },
          });
        });
        const managed = await inboundPreview(body, manager);
        const command = inboundRequest(managed);
        expect(
          (await inboundApply(command, undefined, manager)).canonicalEntities,
        ).toHaveLength(2);
        await prisma.crmCompany.update({
          where: { id: supplierId },
          data: { managerUserId: actor.id },
        });
        await expect(
          inbound.lookup(command.previewId, manager),
        ).rejects.toMatchObject({ status: 404 });
        await expect(inboundApply(command, [], manager)).rejects.toMatchObject({
          status: 404,
        });
      }));
  });

  describe('recovery after interruption', () => {
    it.each(['leg', 'checkpoint', 'file', 'receipt'] as const)(
      'recovers after a failure at the %s step with one canonical set',
      async (seam) =>
        scoped(async () => {
          const body = inboundInput([await parent(), await parent()]);
          const originals = uploads('Original inbound evidence');
          originals.push({
            ...uploads('Second original', 'second.txt')[0],
            fileId: 'second',
          });
          body.files = input(originals).files;
          const reviewed = await inboundPreview(body);
          const command = inboundRequest(reviewed);
          let calls = 0;
          if (seam === 'leg') {
            const real =
              movement.createExternalInboundInTransaction.bind(movement);
            jest
              .spyOn(movement, 'createExternalInboundInTransaction')
              .mockImplementation(async (...args) => {
                if (++calls === 2)
                  throw new Error('Injected second native leg failure');
                return real(...args);
              });
          } else if (seam === 'checkpoint') {
            const real = intake.checkpointCanonical.bind(intake);
            jest
              .spyOn(intake, 'checkpointCanonical')
              .mockImplementation(async (...args) => {
                const result = await real(...args);
                if (++calls === 2)
                  throw new Error('Injected after checkpoint before commit');
                return result;
              });
          } else if (seam === 'file') {
            const real = attachments.uploadBinary.bind(attachments);
            jest
              .spyOn(attachments, 'uploadBinary')
              .mockImplementation(async (...args) => {
                if (++calls === 2)
                  throw new Error('Injected second original failure');
                return real(...args);
              });
          } else {
            jest
              .spyOn(intake, 'completeApply')
              .mockRejectedValueOnce(
                new Error('Injected before receipt commit'),
              );
          }
          await expect(inboundApply(command, originals)).rejects.toThrow();
          const pending = await intake.lookup(
            'inbound_shipment',
            actor,
            command.previewId,
          );
          expect(pending.receipt).toBeNull();
          expect(pending.canonicalEntities).toHaveLength(
            seam === 'leg' || seam === 'checkpoint' ? 0 : 2,
          );
          jest.restoreAllMocks();
          restart();
          await expireLease(command.previewId);
          const result = await inboundApply(command, originals);
          expect(result.canonicalEntities).toHaveLength(2);
          expect(result.files).toHaveLength(2);
          expect(await inboundApply(command, [])).toEqual(result);
          // Native child uniqueness, independent of normalized-reference formatting.
          const legs = await prisma.logShipment.findMany({
            where: {
              tenantId,
              id: {
                in: result.canonicalEntities.map((entity) => entity.entityId),
              },
            },
          });
          expect(legs).toHaveLength(2);
          expect(new Set(legs.map((leg) => leg.externalGroupId)).size).toBe(1);
        }),
    );
    it('refuses changed upload bytes before native effects and a changed supplier after durable legs', async () =>
      scoped(async () => {
        const body = inboundInput([await parent()]);
        const reviewed = await inboundPreview(body);
        const command = inboundRequest(reviewed);
        const before = await inboundEffects();
        await expect(
          inboundApply(command, uploads('Tampered bytes')),
        ).rejects.toThrow();
        expect(await inboundEffects()).toEqual(before);
        jest
          .spyOn(attachments, 'uploadBinary')
          .mockRejectedValueOnce(new Error('File unavailable'));
        await expect(inboundApply(command)).rejects.toThrow();
        jest.restoreAllMocks();
        await expireLease(command.previewId);
        await prisma.crmCompany.update({
          where: { id: supplierId },
          data: { isActive: false },
        });
        const afterLegs = await inboundEffects();
        await expect(inboundApply(command)).rejects.toThrow();
        expect(await inboundEffects()).toEqual(afterLegs);
      }));
    it.each(['name', 'mime', 'size', 'bytes'] as const)(
      'refuses originals with a changed %s after the native checkpoint and keeps the recoverable identity',
      async (change) =>
        scoped(async () => {
          const body = inboundInput([await parent()]);
          const reviewed = await inboundPreview(body);
          const command = inboundRequest(reviewed);
          jest
            .spyOn(attachments, 'uploadBinary')
            .mockRejectedValueOnce(new Error('Checkpoint before source write'));
          await expect(inboundApply(command)).rejects.toThrow();
          jest.restoreAllMocks();
          await expireLease(command.previewId);
          const pending = await inbound.lookup(command.previewId, actor);
          const before = await inboundEffects();
          const changed = uploads('Original inbound evidence');
          if (change === 'name') changed[0].file.originalname = 'different.txt';
          if (change === 'mime')
            changed[0].file.mimetype = 'application/octet-stream';
          if (change === 'size') changed[0].file.size++;
          if (change === 'bytes')
            changed[0].file.buffer = Buffer.alloc(changed[0].file.size, 120);
          await expect(inboundApply(command, changed)).rejects.toThrow();
          expect(await inboundEffects()).toEqual(before);
          const receipt = await inboundApply(command);
          expect(receipt.canonicalEntities).toEqual(pending.canonicalEntities);
        }),
    );
    it('rejects a corrupted ready original before writing a fresh canonical checkpoint', async () =>
      scoped(async () => {
        const body = inboundInput([await parent()]);
        const first = await importInbound(body);
        const original = await prisma.attachment.findFirstOrThrow({
          where: { id: first.receipt.files[0].attachmentId, tenantId },
        });
        const fresh = await inboundPreview(body);
        fs.writeFileSync(
          original.storageKey!,
          Buffer.alloc(original.fileSize, 120),
        );
        try {
          await expect(inboundApply(inboundRequest(fresh))).rejects.toThrow();
          expect(
            (await intake.lookup('inbound_shipment', actor, fresh.previewId))
              .canonicalEntities,
          ).toEqual([]);
          await expect(inboundApply(first.command, [])).rejects.toThrow();
        } finally {
          fs.writeFileSync(
            original.storageKey!,
            uploads('Original inbound evidence')[0].file.buffer,
          );
        }
      }));
    it('denies an applied lookup over corrupt bytes and returns the original receipt once exact bytes are back', async () =>
      scoped(async () => {
        const first = await importInbound(inboundInput([await parent()]));
        const original = await prisma.attachment.findFirstOrThrow({
          where: { tenantId, id: first.receipt.files[0].attachmentId },
        });
        const bytes = fs.readFileSync(original.storageKey!);
        fs.writeFileSync(original.storageKey!, Buffer.alloc(bytes.length, 120));
        try {
          await expect(
            inbound.lookup(first.command.previewId, actor),
          ).rejects.toThrow();
        } finally {
          fs.writeFileSync(original.storageKey!, bytes);
        }
        expect(
          (await inbound.lookup(first.command.previewId, actor)).receipt,
        ).toEqual(first.receipt);
        expect(await inboundApply(first.command, [])).toEqual(first.receipt);
      }));
  });

  describe('source authority at apply time', () => {
    it('re-verifies mailbox manifest, bytes and provenance on the same single-connection transaction before native effects', async () =>
      scoped(async () => {
        const files = uploads(
          'Actual synthetic inbound original',
          'inbound.txt',
        );
        const body = inboundInput([await parent()], files);
        const { attachmentId, manifestId, messageId, sourcePath, connector } =
          await seedMailboxOriginal(
            files[0].file,
            body.files[0].contentHash,
            {},
          );
        body.files[0].upstreamAttachmentId = attachmentId;
        await expect(inboundPreview(body, otherActor)).rejects.toMatchObject({
          status: 404,
        });
        const reviewed = await inboundPreview(body);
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
        const command = inboundRequest(reviewed);
        await expect(inboundApply(command, files)).rejects.toMatchObject({
          status: 409,
        });
        race.mockRestore();
        expect(await legsForSource(body.sourceReference)).toBe(0);
        fs.writeFileSync(sourcePath, files[0].file.buffer);
        await expireLease(reviewed.previewId);
        const receipt = await inboundApply(command, files);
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
          const body = inboundInput([await parent()], files);
          const { attachmentId, sourcePath, grant } = await seedMailboxOriginal(
            files[0].file,
            body.files[0].contentHash,
            { organizationGrantee: actor },
          );
          body.files[0].upstreamAttachmentId = attachmentId;
          const reviewed = await inboundPreview(body);
          const command = inboundRequest(reviewed);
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
                receipt?: Awaited<ReturnType<typeof inboundApply>>;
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
            applying = inboundApply(command, files).then(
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
                expect.objectContaining({ entityType: 'shipment' }),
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
          const body = inboundInput([await parent()], files);
          const { attachmentId, sourcePath, connector, grant } =
            await seedMailboxOriginal(
              files[0].file,
              body.files[0].contentHash,
              { organizationGrantee: importer },
            );
          body.files[0].upstreamAttachmentId = attachmentId;

          const reviewed = await inboundPreview(body, importer);
          const command = inboundRequest(reviewed);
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
                receipt?: Awaited<ReturnType<typeof inboundApply>>;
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
                  orders: await prisma.logShipment.count({
                    where: { tenantId },
                  }),
                  tasks: await prisma.task.count({ where: { tenantId } }),
                  originals: await prisma.attachment.count({
                    where: { tenantId, entityType: 'shipment' },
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
                inboundApply(command, files, importer),
              ).rejects.toBeDefined();
              expect(await totals()).toEqual(before);
              await expect(
                inbound.lookup(reviewed.previewId, importer),
              ).rejects.toMatchObject({
                status: 403,
                message:
                  'An active organization mailbox read grant is required',
              });
              const pending = await intake.lookup(
                'inbound_shipment',
                importer,
                reviewed.previewId,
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
            applying = inboundApply(command, files, importer).then(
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
            const nativeBefore = await point.tx.logShipment.findFirstOrThrow({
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
              (await shipment(canonical[0].entityId)).externalSourceJson,
            ).toEqual(nativeBefore.externalSourceJson);
            expect(await legsForSource(body.sourceReference)).toBe(1);
            expect(
              await prisma.attachment.count({
                where: {
                  tenantId,
                  entityType: 'shipment',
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

  describe('historical shipments', () => {
    it('archives immutable source lines with null unknowns, no normalized lines, tasks, stock or finance, and refuses every movement and status change', async () =>
      scoped(async () => {
        const p = await parent('historical');
        const body = inboundInput([p]);
        const before = await inboundEffects();
        const result = await importInbound(body);
        const id = result.receipt.canonicalEntities[0].entityId;
        expect(result.receipt.counts.unmatched).toBe(1);
        const record = await prisma.logShipment.findFirstOrThrow({
          where: { id, tenantId },
          include: { lines: true, events: true },
        });
        expect(record).toMatchObject({
          origin: 'external_history',
          status: 'historical_executed',
          sourcePurchaseOrderId: p.po.id,
          etaDate: null,
        });
        expect(record.lines).toEqual([]);
        expect(record.events).toEqual([]);
        expect(record.externalSourceJson).toMatchObject({
          input: {
            assertions: { received: true, paid: true },
            lines: [
              {
                productId: null,
                quantity: null,
                uom: null,
                sourceLineId: 'archival-unknown',
              },
            ],
          },
        });
        expect(await inboundEffects()).toEqual({
          ...before,
          groups: before.groups + 1,
          legs: before.legs + 1,
        });
        const workspace = await movement.getWorkspaceOrNull(id, actor);
        expect(workspace!.loads).toEqual([]);
        expect(workspace!.capabilities).toMatchObject({
          canDispatch: false,
          canReceive: false,
          canDeliver: false,
          canAllocate: false,
          canClose: false,
        });
        for (const action of [
          'registerDispatch',
          'registerReceipt',
          'registerDelivery',
        ] as const) {
          await expect(
            movement[action](
              id,
              {
                loadId: randomUUID(),
                quantity: 1,
                location: 'Synthetic warehouse',
                expectedRevision: 1,
              },
              actor,
              randomUUID(),
            ),
          ).rejects.toThrow(/Historical/);
        }
        for (const action of ['holdLine', 'releaseLine'] as const) {
          await expect(
            movement[action](
              id,
              {
                loadId: randomUUID(),
                reason: 'Synthetic hold',
                expectedRevision: 1,
              },
              actor,
              randomUUID(),
            ),
          ).rejects.toThrow(/Historical/);
        }
        await expect(
          movement.closeShipment(id, 1, actor, randomUUID()),
        ).rejects.toThrow();
        await expect(
          logistics.updateShipmentStatus(id, { status: 'in_transit' }, actor),
        ).rejects.toThrow();
        await expect(
          prisma.logShipment.update({
            where: { id },
            data: { status: 'planned' },
          }),
        ).rejects.toThrow();
        await expect(
          prisma.logShipment.update({
            where: { id },
            data: { externalSourceJson: { input: { paid: false } } },
          }),
        ).rejects.toThrow();
        await expect(
          prisma.externalInboundGroup.delete({
            where: { id: record.externalGroupId! },
          }),
        ).rejects.toThrow();
        expect(await inboundEffects()).toEqual({
          ...before,
          groups: before.groups + 1,
          legs: before.legs + 1,
        });
      }));
  });

  describe('commercial rights on source fields', () => {
    it('isolates source cost and terms by actor through list, detail and a warm cache', async () =>
      scoped(async () => {
        const body = inboundInput([await parent('historical')]);
        body.currencyCode = 'EUR';
        body.declaredTotal = '123.456';
        body.paymentTerms = 'Private terms';
        body.lines[0].unitPrice = '12.345';
        const result = await importInbound(body);
        const id = result.receipt.canonicalEntities[0].entityId;
        const noRights = {
          ...actor,
          permissions: actor.permissions.filter(
            (permission) => !permission.startsWith('pricing.'),
          ),
        };
        const costOnly = {
          ...noRights,
          permissions: [...noRights.permissions, 'pricing.cost.read' as const],
        };
        const termsOnly = {
          ...noRights,
          permissions: [
            ...noRights.permissions,
            'pricing.supplier_terms.read' as const,
          ],
        };
        for (const user of [actor, noRights, costOnly, termsOnly, actor]) {
          const views = await scoped(async () => [
            (
              await logistics.listShipments(
                undefined,
                undefined,
                undefined,
                user,
              )
            ).find((leg) => leg.id === id)!.externalSource!,
            (await logistics.getShipmentWorkspace(id, user)).shipment
              .externalSource!,
            (await movement.getWorkspaceOrNull(id, user))!.shipment
              .externalSource!,
          ]);
          for (const view of views) {
            const facts = view.snapshot.input as Record<string, unknown>;
            expect(facts.declaredTotal).toBe(
              user.permissions.includes('pricing.cost.read') ? '123.456' : null,
            );
            expect(facts.paymentTerms).toBe(
              user.permissions.includes('pricing.supplier_terms.read')
                ? 'Private terms'
                : null,
            );
            expect(facts.trackingRef).toBe(body.trackingRef);
            if (user !== actor) expect(facts).not.toHaveProperty('assertions');
          }
        }
        expect(
          (
            await prisma.logShipment.findFirstOrThrow({
              where: { id, tenantId },
            })
          ).externalSourceJson,
        ).toMatchObject({
          input: {
            declaredTotal: '123.456',
            paymentTerms: 'Private terms',
            assertions: { paid: true },
          },
        });
      }));
    it.each(['workspace', 'list', 'public-detail', 'public-list'] as const)(
      'HTTP %s passes the actual actor and isolates commercial source fields',
      async (route) =>
        scoped(async () => {
          const body = inboundInput([await parent('historical')]);
          body.paymentTerms = 'Private-source-terms';
          body.declaredTotal = '123.456';
          body.lines[0].unitPrice = '123.456';
          const result = await importInbound(body);
          const id = result.receipt.canonicalEntities[0].entityId;
          const native = await shipment(id);
          const before = await inboundEffects();
          await withHttpApp(
            route.startsWith('public')
              ? OperationalApiController
              : LogisticsController,
            httpIdentities(['shipment.read']),
            async (server) => {
              const url =
                route === 'workspace'
                  ? `/shipments/${id}/workspace`
                  : route === 'public-detail'
                    ? `/api/v1/shipments/${id}`
                    : `${route === 'public-list' ? '/api/v1' : ''}/shipments?q=${encodeURIComponent(native.shipmentNo)}`;
              await http(server).get(url).expect(401);
              await http(server)
                .get(url)
                .set('Authorization', 'Bearer denied')
                .expect(403);
              for (const level of ['all', 'none', 'cost', 'terms', 'all']) {
                const response = await http(server)
                  .get(url)
                  .set('Authorization', `Bearer ${level}`)
                  .expect(200);
                const leg = route.endsWith('list')
                  ? response.body.items.find(
                      (entry: { id: string }) => entry.id === id,
                    )
                  : response.body.shipment;
                const source = leg.externalSource;
                expect(source.snapshot.input.trackingRef).toBe(
                  body.trackingRef,
                );
                expect(source.snapshot.input.lines[0]).toMatchObject({
                  productId: null,
                  quantity: null,
                  uom: null,
                  sourceLineId: body.lines[0].sourceLineId,
                });
                expect(source.snapshot.input.declaredTotal).toBe(
                  level === 'all' || level === 'cost' ? '123.456' : null,
                );
                expect(source.snapshot.input.paymentTerms).toBe(
                  level === 'all' || level === 'terms'
                    ? 'Private-source-terms'
                    : null,
                );
                if (level !== 'all')
                  expect(source.snapshot.input).not.toHaveProperty(
                    'assertions',
                  );
                else expect(source.snapshot).toEqual(native.externalSourceJson);
              }
              expect(await shipment(id)).toEqual(native);
              expect(await inboundEffects()).toEqual(before);
            },
          );
        }),
    );
    it.each([
      'add-none',
      'remove-none',
      'add-cost',
      'remove-cost',
      'add-terms',
      'remove-terms',
      'add-all',
      'remove-all',
      'ordinary',
      'history',
    ] as const)(
      'packaging add and remove over HTTP keep source rights and native controls: %s',
      async (scenario) =>
        scoped(async () => {
          const [action, selectedRights] = scenario.split('-');
          const level = selectedRights ?? scenario;
          const p = await parent(level === 'history' ? 'historical' : 'active');
          const body = inboundInput([p]);
          body.declaredTotal = '123.456';
          body.currencyCode = 'USD';
          body.paymentTerms = 'Packaging-private-terms';
          body.incoterm = 'EXW';
          body.sourceIssuedAt = null;
          body.etaDate = null;
          body.lines[0].unitPrice = '12.345';
          const id =
            level === 'ordinary'
              ? (
                  await movement.createInboundShipment(
                    p.po.id,
                    {},
                    actor,
                    randomUUID(),
                  )
                ).shipment.id
              : (await importInbound(body)).receipt.canonicalEntities[0]
                  .entityId;
          if (level === 'ordinary')
            await scoped(async () => logistics.invalidateTenantCache());
          const native = await shipment(id);
          const before = await inboundEffects();
          await withHttpApp(
            LogisticsController,
            httpIdentities(['shipment.read', 'shipment.write']),
            async (server) => {
              const url = `/shipments/${id}/packaging`;
              if (level === 'history') {
                for (const verb of ['post', 'delete'] as const) {
                  const response = await http(server)
                    [verb](verb === 'post' ? url : `${url}/${randomUUID()}`)
                    .set('Authorization', 'Bearer none')
                    .send({ type: 'box', label: 'History box' })
                    .expect(409);
                  expect(response.body.message).toMatch(/Historical/);
                }
                expect(await shipment(id)).toEqual(native);
                expect(await inboundEffects()).toEqual(before);
                return;
              }
              await http(server)
                .post(url)
                .send({ type: 'box', label: 'Unauthorized' })
                .expect(401);
              await http(server)
                .post(url)
                .set('Authorization', 'Bearer denied')
                .send({ type: 'box', label: 'Denied' })
                .expect(403);
              // Run all real successful mutations before projection assertions, so a
              // disclosure failure cannot hide whether DELETE actually succeeded.
              const responses: Array<{
                action: string;
                rights: string;
                source: import('./logistics.types').ShipmentListItem['externalSource'];
              }> = [];
              for (const rights of [
                'all',
                level === 'ordinary' ? 'none' : level,
                'all',
              ]) {
                const added = await http(server)
                  .post(url)
                  .set('Authorization', `Bearer ${rights}`)
                  .send({ type: 'box', label: `Packaging Box ${rights}` })
                  .expect(201);
                expect(added.body.packaging).toHaveLength(1);
                const unit = added.body.packaging[0];
                expect(unit).toMatchObject({
                  type: 'box',
                  label: `Packaging Box ${rights}`,
                  markings: null,
                });
                expect((await shipment(id)).packagingJson).toEqual(
                  added.body.packaging,
                );
                const removed = await http(server)
                  .delete(`${url}/${unit.id}`)
                  .set('Authorization', `Bearer ${rights}`)
                  .expect(200);
                expect(removed.body.packaging).toEqual([]);
                expect((await shipment(id)).packagingJson).toEqual([]);
                responses.push({
                  action: 'add',
                  rights,
                  source: added.body.shipment.externalSource,
                });
                responses.push({
                  action: 'remove',
                  rights,
                  source: removed.body.shipment.externalSource,
                });
              }
              expect((await shipment(id)).externalSourceJson).toEqual(
                native.externalSourceJson,
              );
              expect(await inboundEffects()).toEqual(before);
              for (const entry of responses) {
                if (level !== 'ordinary' && entry.action !== action) continue;
                const { rights } = entry;
                const source = entry.source!;
                if (level === 'ordinary') {
                  expect(source).toBeUndefined();
                  continue;
                }
                expect(source.reference).toBe(body.sourceReference);
                expect(source.snapshot.parentPurchaseOrderId).toBe(p.po.id);
                const facts = source.snapshot.input as {
                  trackingRef: string;
                  containerNo: string;
                  sourceIssuedAt: null;
                  etaDate: null;
                  declaredTotal: string | null;
                  currencyCode: string | null;
                  paymentTerms: string | null;
                  incoterm: string | null;
                  lines: Array<{ unitPrice: string | null }>;
                };
                expect(facts).toMatchObject({
                  trackingRef: body.trackingRef,
                  containerNo: body.containerNo,
                  sourceIssuedAt: null,
                  etaDate: null,
                });
                expect(facts.lines[0]).toMatchObject({
                  purchaseOrderId: p.po.id,
                  sourceLineId: body.lines[0].sourceLineId,
                  productId,
                  quantity: '2',
                  uom: 'pcs',
                });
                expect(facts.declaredTotal).toBe(
                  rights === 'all' || rights === 'cost' ? '123.456' : null,
                );
                expect(facts.currencyCode).toBe(
                  rights === 'all' || rights === 'cost' ? 'USD' : null,
                );
                expect(facts.lines[0].unitPrice).toBe(
                  rights === 'all' || rights === 'cost' ? '12.345' : null,
                );
                expect(facts.paymentTerms).toBe(
                  rights === 'all' || rights === 'terms'
                    ? 'Packaging-private-terms'
                    : null,
                );
                expect(facts.incoterm).toBe(
                  rights === 'all' || rights === 'terms' ? 'EXW' : null,
                );
                if (rights === 'all')
                  expect(source.snapshot).toEqual(native.externalSourceJson);
                else expect(facts).not.toHaveProperty('assertions');
              }
            },
          );
        }),
    );
  });
});

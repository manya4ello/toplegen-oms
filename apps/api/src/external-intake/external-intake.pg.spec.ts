import { randomUUID, createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { AuditService } from '../users/audit.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { ExternalIntakeService } from './external-intake.service';
import type {
  ExternalIntakePreview,
  IntakeApplyRequest,
  IntakeLease,
} from './external-intake.types';

const enabled = process.env.FEAT136_EXTERNAL_INTAKE_PG_TESTS === 'true';
// Enabling the contract without its DB must fail, never turn into a skip.
const describePg = enabled ? describe : describe.skip;

describePg('FEAT-136 U1 durable intake PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'synthetic-u1',
    displayName: 'Synthetic U1',
    roles: [],
    permissions: ['sales_order.read', 'sales_order.manage'],
  };
  const originalEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_AUTO_CONNECT: process.env.DATABASE_AUTO_CONNECT,
    TENANT_GUARD_GLOBAL: process.env.TENANT_GUARD_GLOBAL,
    UPLOADS_DIR: process.env.UPLOADS_DIR,
  };
  let prisma: PrismaService;
  let tenant: TenantContextService;
  let service: ExternalIntakeService;
  let attachments: AttachmentsService;
  let uploadsDir: string;
  const buffer = Buffer.from('synthetic original FEAT136 U1');
  const descriptor = {
    fileId: 'original',
    fileName: 'source.txt',
    mimeType: 'text/plain',
    fileSize: buffer.length,
    contentHash: createHash('sha256').update(buffer).digest('hex'),
  };
  const uploads = () => [
    {
      fileId: 'original',
      file: {
        buffer,
        size: buffer.length,
        originalname: 'source.txt',
        mimetype: 'text/plain',
      } as Express.Multer.File,
    },
  ];
  const scoped = <T,>(fn: () => Promise<T>) => tenant.run(tenantId, fn);
  const create = () =>
    scoped(() =>
      service.createPreview('customer_po', actor, {
        input: { externalNumber: 'SYNTHETIC-001' },
        reconciliation: {
          unmatchedLineIds: ['line-1'],
          blockingReasons: [],
          details: {},
        },
        files: [descriptor],
      }),
    );
  const request = (
    preview: ExternalIntakePreview,
    key = randomUUID(),
  ): IntakeApplyRequest => ({
    previewId: preview.id,
    previewHash: preview.previewHash,
    operationKey: key,
    acknowledgedLineIds: ['line-1'],
  });
  const claim = async (preview: ExternalIntakePreview, key = randomUUID()) => {
    const result = await scoped(() =>
      service.beginApply(
        'customer_po',
        actor,
        request(preview, key),
        uploads(),
        async () => undefined,
      ),
    );
    if (result.status !== 'applying') throw new Error('Expected lease');
    return result.lease;
  };

  beforeAll(async () => {
    if (!process.env.TEST_POSTGRES_URL)
      throw new Error(
        'FEAT136_EXTERNAL_INTAKE_PG_TESTS requires TEST_POSTGRES_URL',
      );
    process.env.DATABASE_URL = process.env.TEST_POSTGRES_URL;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    process.env.TENANT_GUARD_GLOBAL = 'true';
    uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feat136-u1-'));
    process.env.UPLOADS_DIR = uploadsDir;
    tenant = new TenantContextService();
    prisma = wrapPrismaServiceWithTenantGuard(new PrismaService(tenant));
    await prisma.connectIfConfigured();
    attachments = new AttachmentsService(prisma, {} as AuditService, tenant);
    service = new ExternalIntakeService(prisma, tenant, attachments);
  });

  afterAll(async () => {
    // Evidence/bindings are intentionally append-only. The caller destroys
    // this entire owned isolated database; no trigger bypass or row purge.
    if (prisma) await prisma.$disconnect();
    if (uploadsDir) fs.rmSync(uploadsDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('persists immutable preview only, scopes its model through the global tenant guard, and creates no business projections', async () => {
    const preview = await create();
    expect(preview.files[0]).toMatchObject({
      ...descriptor,
      origin: { kind: 'manual_upload' },
    });
    expect(
      await tenant.run(
        'foreign-u1',
        async () => await prisma.externalIntakePreview.count(),
      ),
    ).toBe(0);
    expect(prisma.lastGuardInjection).toMatchObject({
      model: 'ExternalIntakePreview',
      tenantId: 'foreign-u1',
    });
    const projections = await scoped(() =>
      Promise.all([
        prisma.salesOrder.count({ where: { tenantId } }),
        prisma.procPurchaseOrder.count({ where: { tenantId } }),
        prisma.logShipment.count({ where: { tenantId } }),
        prisma.logInventoryMovement.count({ where: { tenantId } }),
        prisma.finBalanceEntry.count({ where: { tenantId } }),
      ]),
    );
    expect(projections).toEqual([0, 0, 0, 0, 0]);
    await expect(
      scoped(() =>
        prisma.externalIntakePreview.updateMany({
          where: { id: preview.id, tenantId },
          data: { inputJson: { altered: true } },
        }),
      ),
    ).rejects.toThrow();
  });

  it('denies another tenant/actor/kind/hash and missing kind permissions', async () => {
    const preview = await create();
    await expect(
      tenant.run('foreign-u1', () =>
        service.lookup(
          'customer_po',
          { ...actor, tenantId: 'foreign-u1' },
          preview.id,
        ),
      ),
    ).rejects.toThrow();
    await expect(
      scoped(() =>
        service.lookup(
          'customer_po',
          { ...actor, id: randomUUID() },
          preview.id,
        ),
      ),
    ).rejects.toThrow();
    await expect(
      scoped(() =>
        service.lookup(
          'supplier_po',
          { ...actor, permissions: ['purchase_order.read'] },
          preview.id,
        ),
      ),
    ).rejects.toThrow();
    await expect(
      scoped(() =>
        service.loadReviewedSnapshot(
          'customer_po',
          actor,
          preview.id,
          'f'.repeat(64),
        ),
      ),
    ).rejects.toThrow();
    await expect(
      scoped(() =>
        service.lookup(
          'customer_po',
          { ...actor, permissions: [] },
          preview.id,
        ),
      ),
    ).rejects.toThrow();
  });

  it('binds key to actor/preview/body across restart and refuses changed source bytes', async () => {
    const preview = await create();
    const key = randomUUID();
    await claim(preview, key);
    const restarted = new ExternalIntakeService(prisma, tenant, attachments);
    const changed = await create();
    await expect(
      scoped(() =>
        restarted.beginApply(
          'customer_po',
          actor,
          request(changed, key),
          uploads(),
          async () => undefined,
        ),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'INTAKE_OPERATION_KEY_REUSED',
      }),
    });
    const corrupted = uploads();
    corrupted[0].file.buffer = Buffer.from('changed');
    await expect(
      scoped(() =>
        restarted.beginApply(
          'customer_po',
          actor,
          request(preview),
          corrupted,
          async () => undefined,
        ),
      ),
    ).rejects.toThrow();
    expect(
      await scoped(() =>
        prisma.externalIntakeOperation.count({
          where: { tenantId, previewId: preview.id },
        }),
      ),
    ).toBe(1);
  });

  it('rejects expired preview, races one lease, and recovers IDs after a cold restart without accepting stale writes', async () => {
    const expiredId = randomUUID();
    await scoped(() =>
      prisma.externalIntakePreview.create({
        data: {
          id: expiredId,
          tenantId,
          actorUserId: actor.id,
          kind: 'customer_po',
          inputJson: {},
          reconciliationJson: {
            unmatchedLineIds: [],
            blockingReasons: [],
            details: {},
          },
          filesJson: [{ ...descriptor, origin: { kind: 'manual_upload' } }],
          previewHash: '0'.repeat(64),
          expiresAt: new Date(Date.now() - 1),
        },
      }),
    );
    await expect(
      scoped(() =>
        service.loadReviewedSnapshot(
          'customer_po',
          actor,
          expiredId,
          '0'.repeat(64),
        ),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'INTAKE_PREVIEW_EXPIRED' }),
    });
    const preview = await create();
    const raced = await Promise.allSettled([claim(preview), claim(preview)]);
    expect(
      raced.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const old = (
      raced.find(
        (result) => result.status === 'fulfilled',
      ) as PromiseFulfilledResult<IntakeLease>
    ).value;
    const entity = {
      slot: 'order',
      entityType: 'sales_order' as const,
      entityId: randomUUID(),
      externalReference: 'SYNTHETIC-001',
    };
    await scoped(() => service.checkpointCanonical(old, [entity]));
    await scoped(() =>
      prisma.externalIntakePreview.updateMany({
        where: { tenantId, id: preview.id },
        data: { leaseUntil: new Date(Date.now() - 1) },
      }),
    );
    const restarted = new ExternalIntakeService(prisma, tenant, attachments);
    const resumed = await scoped(() =>
      restarted.beginApply(
        'customer_po',
        actor,
        request(preview),
        uploads(),
        async () => undefined,
      ),
    );
    expect(resumed.status).toBe('applying');
    if (resumed.status !== 'applying') throw new Error('Expected reclaim');
    expect(resumed.preview.canonicalEntities).toEqual([entity]);
    expect(resumed.lease.generation).toBe(old.generation + 1);
    await expect(
      scoped(() =>
        service.checkpointCanonical(old, [{ ...entity, slot: 'stale' }]),
      ),
    ).rejects.toThrow();
    await expect(
      scoped(() =>
        prisma.externalIntakePreview.updateMany({
          where: { tenantId, id: preview.id },
          data: {
            canonicalJson: [
              { ...entity, slot: 'unfenced' },
            ] as unknown as Prisma.InputJsonValue,
          },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      scoped(() =>
        restarted.checkpointCanonical(resumed.lease, [
          { ...entity, entityId: randomUUID() },
        ]),
      ),
    ).rejects.toThrow();
  });

  it('cannot freeze receipt until every original attachment is ready; immutable receipt survives TTL and restart/replay', async () => {
    const preview = await create();
    const operation = request(preview);
    const result = await scoped(() =>
      service.beginApply(
        'customer_po',
        actor,
        operation,
        uploads(),
        async () => undefined,
      ),
    );
    if (result.status !== 'applying') throw new Error('Expected lease');
    const entity = {
      slot: 'order',
      entityType: 'sales_order' as const,
      entityId: randomUUID(),
      externalReference: 'SYNTHETIC-001',
    };
    await scoped(() => service.checkpointCanonical(result.lease, [entity]));
    const attachmentId = randomUUID();
    const storedPath = path.join(uploadsDir, `${attachmentId}.txt`);
    fs.writeFileSync(storedPath, buffer);
    await scoped(() =>
      prisma.attachment.create({
        data: {
          id: attachmentId,
          tenantId,
          entityType: 'sales_order',
          entityId: entity.entityId,
          fileName: descriptor.fileName,
          fileSize: buffer.length,
          mimeType: descriptor.mimeType,
          contentHash: descriptor.contentHash,
          uploadedBy: actor.displayName,
          uploadedByUserId: actor.id,
          storageKey: storedPath,
          uploadState: 'recoverable',
        },
      }),
    );
    const receipt = {
      entries: [
        {
          outcome: 'created' as const,
          sourceReference: 'SYNTHETIC-001',
          entity,
          reason: 'Synthetic fixture',
        },
        {
          outcome: 'unmatched' as const,
          lineId: 'line-1',
          reason: 'Unknown synthetic SKU',
        },
      ],
      sourceFiles: [{ fileId: 'original', attachmentId }],
    };
    await expect(
      scoped(() => service.completeApply(result.lease, actor, receipt)),
    ).rejects.toThrow();
    expect(
      (await scoped(() => service.lookup('customer_po', actor, preview.id)))
        .status,
    ).toBe('applying');
    await scoped(() =>
      prisma.attachment.updateMany({
        where: { tenantId, id: attachmentId },
        data: { uploadState: 'ready' },
      }),
    );
    // No SO fixture: verify the real stored binary, while visibility in this
    // focused ledger contract is provided by the trusted adapter checkpoint.
    const parent = jest
      .spyOn(
        attachments as unknown as {
          assertEntityAccess: (...args: unknown[]) => Promise<void>;
        },
        'assertEntityAccess',
      )
      .mockResolvedValue();
    const applied = await scoped(() =>
      service.completeApply(result.lease, actor, receipt),
    );
    parent.mockRestore();
    expect(applied.counts).toEqual({
      created: 1,
      found: 0,
      unmatched: 1,
      skipped: 0,
    });
    expect(applied.files[0]).toMatchObject({
      ...descriptor,
      attachmentId,
      origin: { kind: 'manual_upload' },
    });
    await expect(
      scoped(() =>
        prisma.externalIntakePreview.updateMany({
          where: { tenantId, id: preview.id },
          data: { receiptJson: { forged: true } },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      scoped(() =>
        prisma.attachment.deleteMany({ where: { tenantId, id: attachmentId } }),
      ),
    ).rejects.toThrow();
    await expect(
      scoped(() =>
        prisma.attachment.updateMany({
          where: { tenantId, id: attachmentId },
          data: { contentHash: 'a'.repeat(64) },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      scoped(() =>
        prisma.externalIntakeSource.updateMany({
          where: { tenantId, previewId: preview.id },
          data: { fileName: 'changed.txt' },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      scoped(() =>
        attachments.removeStoredBinaryForRetention(attachmentId, storedPath),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'INTAKE_SOURCE_EVIDENCE_IMMUTABLE',
      }),
    });
    expect(fs.readFileSync(storedPath)).toEqual(buffer);
    const restarted = new ExternalIntakeService(prisma, tenant, attachments);
    const future = jest
      .spyOn(Date, 'now')
      .mockReturnValue(Date.now() + 16 * 60_000);
    const replay = await scoped(() =>
      restarted.beginApply('customer_po', actor, operation, [], async () => {
        throw new Error('Replay must not reapply');
      }),
    );
    future.mockRestore();
    expect(replay).toEqual({ status: 'applied', receipt: applied });
    expect(
      (await scoped(() => restarted.lookup('customer_po', actor, preview.id)))
        .receipt,
    ).toEqual(applied);
    await expect(
      scoped(() =>
        prisma.externalIntakeOperation.updateMany({
          where: { tenantId, previewId: preview.id },
          data: { requestHash: 'f'.repeat(64) },
        }),
      ),
    ).rejects.toThrow();
  });

  async function readyOperation() {
    attachments = new AttachmentsService(
      prisma,
      {
        recordEvent: jest.fn().mockResolvedValue(undefined),
      } as unknown as AuditService,
      tenant,
    );
    service = new ExternalIntakeService(prisma, tenant, attachments);
    const preview = await create();
    const lease = await claim(preview);
    const entity = {
      slot: 'order',
      entityType: 'sales_order' as const,
      entityId: randomUUID(),
      externalReference: 'SYNTHETIC-001',
    };
    await scoped(() => service.checkpointCanonical(lease, [entity]));
    const attachmentId = randomUUID(),
      storedPath = path.join(uploadsDir, `${attachmentId}.txt`);
    fs.writeFileSync(storedPath, buffer);
    await scoped(() =>
      prisma.attachment.create({
        data: {
          id: attachmentId,
          tenantId,
          entityType: 'sales_order',
          entityId: entity.entityId,
          fileName: descriptor.fileName,
          fileSize: buffer.length,
          mimeType: descriptor.mimeType,
          contentHash: descriptor.contentHash,
          uploadedBy: actor.displayName,
          uploadedByUserId: actor.id,
          storageKey: storedPath,
        },
      }),
    );
    const result = {
      entries: [
        {
          outcome: 'created' as const,
          entity,
          sourceReference: 'SYNTHETIC-001',
        },
        {
          outcome: 'unmatched' as const,
          lineId: 'line-1',
          reason: 'Unknown synthetic SKU',
        },
      ],
      sourceFiles: [{ fileId: 'original', attachmentId }],
    };
    return { preview, lease, entity, attachmentId, storedPath, result };
  }

  it('serializes finalize before concurrent generic delete, preserves bytes, and blocks the FK delete', async () => {
    const op = await readyOperation();
    const parent = jest
      .spyOn(
        attachments as unknown as {
          assertEntityAccess: (...args: unknown[]) => Promise<void>;
        },
        'assertEntityAccess',
      )
      .mockResolvedValue();
    let reachedLock!: () => void;
    let releaseLock!: () => void;
    const locked = new Promise<void>((resolve) => {
      reachedLock = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const realRead =
      attachments.readVerifiedStoredIntakeSource.bind(attachments);
    let reads = 0;
    const read = jest
      .spyOn(attachments, 'readVerifiedStoredIntakeSource')
      .mockImplementation(async (...args) => {
        const binary = await realRead(...args);
        if (++reads === 2) {
          reachedLock();
          await release;
        }
        return binary;
      });
    try {
      const finalize = scoped(() =>
        service.completeApply(op.lease, actor, op.result),
      );
      await Promise.race([
        locked,
        finalize.then(() => {
          throw new Error('Finalization returned before its source fence');
        }),
      ]);
      const deletion = scoped(() =>
        attachments.deleteAttachment(op.attachmentId, actor),
      );
      releaseLock();
      const results = await Promise.allSettled([finalize, deletion]);
      expect(results.map((result) => result.status)).toEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(
        (
          await scoped(() =>
            service.lookup('customer_po', actor, op.preview.id),
          )
        ).status,
      ).toBe('applied');
      expect(fs.readFileSync(op.storedPath)).toEqual(buffer);
      expect(
        await scoped(() =>
          prisma.externalIntakeSource.count({
            where: {
              tenantId,
              previewId: op.preview.id,
              attachmentId: op.attachmentId,
            },
          }),
        ),
      ).toBe(1);
    } finally {
      releaseLock();
      read.mockRestore();
      parent.mockRestore();
    }
  });

  it('keeps ordinary delete working; delete after the first byte read wins and finalization stays recoverable', async () => {
    const op = await readyOperation();
    const parent = jest
      .spyOn(
        attachments as unknown as {
          assertEntityAccess: (...args: unknown[]) => Promise<void>;
        },
        'assertEntityAccess',
      )
      .mockResolvedValue();
    const realRead =
      attachments.readVerifiedStoredIntakeSource.bind(attachments);
    const read = jest
      .spyOn(attachments, 'readVerifiedStoredIntakeSource')
      .mockImplementationOnce(async (...args) => {
        const binary = await realRead(...args);
        await attachments.deleteAttachment(op.attachmentId, actor);
        return binary;
      });
    try {
      await expect(
        scoped(() => service.completeApply(op.lease, actor, op.result)),
      ).rejects.toThrow();
      expect(fs.existsSync(op.storedPath)).toBe(false);
      expect(
        await scoped(() =>
          prisma.attachment.count({ where: { tenantId, id: op.attachmentId } }),
        ),
      ).toBe(0);
      expect(
        await scoped(() =>
          prisma.externalIntakeSource.count({
            where: { tenantId, previewId: op.preview.id },
          }),
        ),
      ).toBe(0);
      expect(
        (
          await scoped(() =>
            service.lookup('customer_po', actor, op.preview.id),
          )
        ).status,
      ).toBe('applying');
    } finally {
      read.mockRestore();
      parent.mockRestore();
    }
  });

  it('rolls back a leased write result if its lease expires during the transaction', async () => {
    const preview = await create();
    const lease = await claim(preview);
    await scoped(() =>
      prisma.externalIntakePreview.updateMany({
        where: { tenantId, id: preview.id },
        data: { leaseUntil: new Date(Date.now() + 1_000) },
      }),
    );
    const entity = {
      slot: 'order',
      entityType: 'sales_order',
      entityId: randomUUID(),
    };
    let entered = false;
    await expect(
      scoped(() =>
        service.withLease(lease, async (tx) => {
          entered = true;
          await tx.externalIntakePreview.updateMany({
            where: { tenantId, id: preview.id },
            data: { canonicalJson: [entity] },
          });
          await tx.$executeRaw`SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ("leaseUntil" - clock_timestamp())) + 0.05)) FROM external_intake_previews WHERE id = ${preview.id}::uuid AND "tenantId" = ${tenantId}`;
          return 'stale result';
        }),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'INTAKE_LEASE_LOST' }),
    });
    expect(entered).toBe(true);
    expect(
      (await scoped(() => service.lookup('customer_po', actor, preview.id)))
        .canonicalEntities,
    ).toEqual([]);
  });

  it('finalizes exact originals with real SQL parent authorization using a single-connection pool', async () => {
    const savedDatabaseUrl = process.env.DATABASE_URL;
    const singleConnectionUrl = new URL(process.env.TEST_POSTGRES_URL!);
    singleConnectionUrl.searchParams.set('connection_limit', '1');
    singleConnectionUrl.searchParams.set('pool_timeout', '1');
    const isolatedTenantId = randomUUID();
    const isolatedActor: AuthUser = {
      ...actor,
      id: randomUUID(),
      tenantId: isolatedTenantId,
      login: 'synthetic-u1-single-connection',
    };
    const isolatedTenant = new TenantContextService();
    const isolatedScope = <T,>(fn: () => Promise<T>) =>
      isolatedTenant.run(isolatedTenantId, async () => await fn());
    let singlePrisma: PrismaService | undefined;
    try {
      process.env.DATABASE_URL = singleConnectionUrl.toString();
      singlePrisma = wrapPrismaServiceWithTenantGuard(
        new PrismaService(isolatedTenant),
      );
      await singlePrisma.connectIfConfigured();
      const db = singlePrisma;
      const singleAttachments = new AttachmentsService(
        db,
        {} as AuditService,
        isolatedTenant,
      );
      const singleService = new ExternalIntakeService(
        db,
        isolatedTenant,
        singleAttachments,
      );
      const entity = {
        slot: 'order',
        entityType: 'sales_order' as const,
        entityId: randomUUID(),
        externalReference: 'SYNTHETIC-SINGLE-001',
      };
      const attachmentId = randomUUID();
      const storedPath = path.join(uploadsDir, `${attachmentId}.txt`);
      fs.writeFileSync(storedPath, buffer);
      await isolatedScope(() =>
        db.tenant.create({
          data: {
            id: isolatedTenantId,
            name: 'Disposable U1 Single Connection Tenant',
            slug: `u1-single-${isolatedTenantId}`,
            trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
            isTestTenant: true,
          },
        }),
      );
      await isolatedScope(() =>
        db.attachment.create({
          data: {
            id: attachmentId,
            tenantId: isolatedTenantId,
            entityType: entity.entityType,
            entityId: entity.entityId,
            fileName: descriptor.fileName,
            fileSize: descriptor.fileSize,
            mimeType: descriptor.mimeType,
            contentHash: descriptor.contentHash,
            uploadedBy: isolatedActor.displayName,
            uploadedByUserId: isolatedActor.id,
            storageKey: storedPath,
            uploadState: 'ready',
          },
        }),
      );
      // No parent/access spies: the real SQL lookup must reject a missing SO.
      await expect(
        isolatedScope(() =>
          singleAttachments.readVerifiedStoredIntakeSource(
            attachmentId,
            isolatedActor,
            descriptor,
            [entity],
          ),
        ),
      ).rejects.toThrow('Attachment parent not found');
      // Fixture setup only; no domain service or business transition is run.
      await isolatedScope(() =>
        db.salesOrder.create({
          data: {
            id: entity.entityId,
            tenantId: isolatedTenantId,
            orderNo: `SO-U1-SINGLE-${entity.entityId}`,
            status: 'draft',
            customerCompanyName: 'Disposable Synthetic U1 Customer',
            responsibleUserName: isolatedActor.displayName,
            currencyCode: 'USD',
            totalAmount: 'USD 0.00',
            promisedDate: '',
            linkedQuotationNo: '',
            linkedRfqNo: '',
            paymentTerms: '',
            incoterm: '',
            balanceSummary: '',
            nextAction: '',
            linesJson: [],
            fulfillmentJson: {},
            linkedQuotationJson: {},
            linkedShipmentsJson: [],
            timelineJson: [],
          },
        }),
      );
      const verified = await isolatedScope(() =>
        singleAttachments.readVerifiedStoredIntakeSource(
          attachmentId,
          isolatedActor,
          descriptor,
          [entity],
        ),
      );
      expect(verified.buffer).toEqual(buffer);
      await expect(
        isolatedScope(() =>
          singleAttachments.readVerifiedStoredIntakeSource(
            attachmentId,
            { ...isolatedActor, permissions: ['sales_order.manage'] },
            descriptor,
            [entity],
          ),
        ),
      ).rejects.toThrow('Missing permission: sales_order.read');
      const preview = await isolatedScope(() =>
        singleService.createPreview('customer_po', isolatedActor, {
          input: { externalNumber: entity.externalReference },
          reconciliation: {
            unmatchedLineIds: [],
            blockingReasons: [],
            details: {},
          },
          files: [descriptor],
        }),
      );
      const claimed = await isolatedScope(() =>
        singleService.beginApply(
          'customer_po',
          isolatedActor,
          { ...request(preview), acknowledgedLineIds: [] },
          uploads(),
          async () => undefined,
        ),
      );
      if (claimed.status !== 'applying') throw new Error('Expected lease');
      await isolatedScope(() =>
        singleService.checkpointCanonical(claimed.lease, [entity]),
      );
      const receipt = await isolatedScope(() =>
        singleService.completeApply(claimed.lease, isolatedActor, {
          entries: [
            {
              outcome: 'created',
              entity,
              sourceReference: entity.externalReference,
            },
          ],
          sourceFiles: [{ fileId: descriptor.fileId, attachmentId }],
        }),
      );
      expect(receipt.counts).toEqual({
        created: 1,
        found: 0,
        unmatched: 0,
        skipped: 0,
      });
      expect(receipt.files).toEqual([
        expect.objectContaining({
          ...descriptor,
          attachmentId,
          origin: { kind: 'manual_upload' },
        }),
      ]);
      expect(
        await isolatedScope(() =>
          singleService.lookup('customer_po', isolatedActor, preview.id),
        ),
      ).toMatchObject({ status: 'applied', receipt });
      expect(
        await isolatedScope(() =>
          db.externalIntakeSource.count({
            where: { tenantId: isolatedTenantId, previewId: preview.id },
          }),
        ),
      ).toBe(1);
      expect(fs.readFileSync(storedPath)).toEqual(buffer);
    } finally {
      try {
        await singlePrisma?.$disconnect();
      } finally {
        if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = savedDatabaseUrl;
      }
    }
  });
});

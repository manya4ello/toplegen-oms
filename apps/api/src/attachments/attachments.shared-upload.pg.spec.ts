import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { AttachmentsController } from './attachments.controller';
import { AttachmentsService } from './attachments.service';

jest.setTimeout(60_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres = testPostgresUrl ? describe : describe.skip;

describePostgres('shared attachment upload PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const orderId = randomUUID();
  const tenantContext = { getTenantId: () => tenantId };
  const actorA: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: `attachment-pg-a-${tenantId}@example.test`,
    displayName: 'Attachment PG Writer A',
    roles: ['sales_manager'],
    permissions: ['sales_order.manage'],
  };
  const actorB: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: `attachment-pg-b-${tenantId}@example.test`,
    displayName: 'Attachment PG Writer B',
    roles: ['sales_manager'],
    permissions: ['sales_order.manage'],
  };
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  const originalUploadsDir = process.env.UPLOADS_DIR;
  let prisma: PrismaService;
  let service: AttachmentsService;
  let uploadsDir: string;
  let connected = false;

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    uploadsDir = await mkdtemp(
      path.join(os.tmpdir(), 'toplegen-attachment-pg-'),
    );
    process.env.UPLOADS_DIR = uploadsDir;

    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    connected = true;
    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: 'Shared Attachment PG Tenant',
        slug: `shared-attachment-pg-${tenantId}`,
        trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
        isTestTenant: true,
        storageQuotaBytes: 10_000_000n,
      },
    });
    await prisma.authUser.createMany({
      data: [actorA, actorB].map((actor) => ({
        id: actor.id,
        tenantId,
        login: actor.login,
        email: actor.login,
        displayName: actor.displayName,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
      })),
    });
    await prisma.salesOrder.create({
      data: {
        id: orderId,
        tenantId,
        orderNo: `SO-ATTACHMENT-PG-${orderId}`,
        status: 'draft',
        customerCompanyName: 'Disposable Attachment PG Customer',
        responsibleUserName: 'Attachment PG Owner',
        currencyCode: 'USD',
        totalAmount: 'USD 0.00',
        promisedDate: '2099-01-01',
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
    });
    service = new AttachmentsService(
      prisma,
      { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
      tenantContext as never,
    );
  });

  afterAll(async () => {
    if (connected) {
      for (const id of provisionedTenants) {
        await prisma.attachment.deleteMany({ where: { tenantId: id } });
        await prisma.salesOrder.deleteMany({ where: { tenantId: id } });
        await prisma.authUser.deleteMany({ where: { tenantId: id } });
        await prisma.tenant.deleteMany({ where: { id } });
      }
      await prisma.attachment.deleteMany({ where: { tenantId } });
      await prisma.salesOrder.deleteMany({ where: { tenantId } });
      await prisma.authUser.deleteMany({ where: { tenantId } });
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
      await prisma.$disconnect();
      connected = false;
    }
    if (uploadsDir) await rm(uploadsDir, { recursive: true, force: true });
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalDatabaseAutoConnect === undefined) {
      delete process.env.DATABASE_AUTO_CONNECT;
    } else {
      process.env.DATABASE_AUTO_CONNECT = originalDatabaseAutoConnect;
    }
    if (originalUploadsDir === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = originalUploadsDir;
  });

  const provisionedTenants: string[] = [];
  const SAMPLE_PDF = path.resolve(__dirname, '../../test/fixtures/bug167-upload-compat/sample.pdf');
  const sha = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
  const syntheticPdf = (label: string) =>
    Buffer.concat([readFileSync(SAMPLE_PDF), Buffer.from(`\n% ${label}:${randomUUID()}\n`)]);
  const pdfFile = (bytes: Buffer, originalname = 'upload.pdf') =>
    ({ originalname, mimetype: 'application/pdf', size: bytes.length, buffer: bytes }) as Express.Multer.File;
  const bodyFor = (entityId: string) => ({
    entityType: 'sales_order' as const, entityId, entityLabel: `SO-${entityId}`, category: 'other' as const,
  });
  const userKeyed = (key: string, bytes: Buffer) => ({
    keyHash: sha(key), requestHash: sha(`request:${key}`), contentHash: sha(bytes),
  });
  const sharedKeyed = (scope: string, key: string, bytes: Buffer) => ({
    ...userKeyed(key, bytes), sharedOperationKeyHash: sha(`${scope}/shared/${key}`),
  });
  const rowOf = (id: string) => prisma.attachment.findUniqueOrThrow({ where: { id } });
  const usedBytes = async (id: string) =>
    (await prisma.tenant.findUniqueOrThrow({ where: { id }, select: { storageUsedBytes: true } })).storageUsedBytes;
  /** Puts a finished upload back into what a crashed writer leaves: pending, lease expired, quota still held. */
  const crashWriter = (id: string) =>
    prisma.attachment.updateMany({
      where: { id },
      data: { uploadState: 'pending', uploadLeaseToken: 'crashed-writer', uploadLeaseUntil: new Date(Date.now() - 1_000) },
    });

  /** A disposable organization of its own, with two writers, one order and the given storage quota. */
  async function provision(quotaBytes: bigint) {
    const id = randomUUID();
    const orderId = randomUUID();
    provisionedTenants.push(id);
    await prisma.tenant.create({
      data: {
        id, name: 'Attachment recovery tenant', slug: `attachment-recovery-${id}`,
        trialEndsAt: new Date('2030-01-01T00:00:00.000Z'), isTestTenant: true, storageQuotaBytes: quotaBytes,
      },
    });
    const writer = (label: string): AuthUser => ({
      id: randomUUID(), tenantId: id, login: `${label}-${id}@example.test`, displayName: `Writer ${label}`,
      roles: ['sales_manager'], permissions: ['sales_order.manage', 'sales_order.read'],
    });
    const [first, second] = [writer('one'), writer('two')];
    await prisma.authUser.createMany({
      data: [first, second].map((actor) => ({
        id: actor.id, tenantId: id, login: actor.login, email: actor.login, displayName: actor.displayName,
        rolesJson: actor.roles, permissionsJson: actor.permissions,
      })),
    });
    await prisma.salesOrder.create({
      data: {
        id: orderId, tenantId: id, orderNo: `SO-RECOVERY-${orderId}`, status: 'draft', customerCompanyName: 'Disposable customer',
        responsibleUserName: 'Owner', currencyCode: 'USD', totalAmount: 'USD 0.00', promisedDate: '2099-01-01', linkedQuotationNo: '',
        linkedRfqNo: '', paymentTerms: '', incoterm: '', balanceSummary: '', nextAction: '', linesJson: [], fulfillmentJson: {},
        linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [],
      },
    });
    const orgService = new AttachmentsService(
      prisma, { recordEvent: jest.fn().mockResolvedValue(undefined) } as never, { getTenantId: () => id } as never);
    return { id, orderId, first, second, service: orgService };
  }

  it('reserves one durable attachment and one quota charge for concurrent shared-key writers', async () => {
    const body = {
      entityType: 'sales_order' as const,
      entityId: orderId,
      entityLabel: `SO-ATTACHMENT-PG-${orderId}`,
      category: 'other' as const,
      notes: 'Original customer-issued purchase order.',
    };
    const bytes = Buffer.concat([readFileSync(path.resolve(__dirname, '../../test/fixtures/bug167-upload-compat/sample.pdf')),
      Buffer.from(`\n% Synthetic customer-purchase-order:${randomUUID()}\n`)]);
    const contentHash = createHash('sha256').update(bytes).digest('hex');
    const sharedOperationKeyHash = createHash('sha256')
      .update(`${tenantId}/customer/po-${randomUUID()}`)
      .digest('hex');
    const operation = {
      keyHash: createHash('sha256').update(randomUUID()).digest('hex'),
      sharedOperationKeyHash,
      requestHash: createHash('sha256')
        .update(`${orderId}:${contentHash}`)
        .digest('hex'),
      contentHash,
    };
    const file = (originalname: string) =>
      ({
        originalname,
        mimetype: 'application/pdf',
        size: bytes.length,
        buffer: bytes,
      }) as Express.Multer.File;

    const originalFindFirst = prisma.attachment.findFirst.bind(
      prisma.attachment,
    );
    let initialLookups = 0;
    let releaseInitialLookups!: () => void;
    const bothInitialLookupsComplete = new Promise<void>((resolve) => {
      releaseInitialLookups = resolve;
    });
    jest
      .spyOn(prisma.attachment, 'findFirst')
      .mockImplementation(async (args) => {
        const result = await originalFindFirst(args);
        if (
          args.where.sharedOperationKeyHash === sharedOperationKeyHash &&
          initialLookups < 2
        ) {
          initialLookups += 1;
          if (initialLookups === 2) releaseInitialLookups();
          await bothInitialLookupsComplete;
        }
        return result;
      });

    const outcomes = await Promise.allSettled([
      service.uploadBinary(
        body,
        file('source-original.pdf'),
        actorA,
        operation,
      ),
      service.uploadBinary(body, file('source-renamed.pdf'), actorB, operation),
    ]);
    const fulfilled = outcomes.flatMap((outcome) =>
      outcome.status === 'fulfilled' ? [outcome.value] : [],
    );
    const rejected = outcomes.filter(
      (outcome): outcome is PromiseRejectedResult =>
        outcome.status === 'rejected',
    );

    expect(fulfilled.length).toBeGreaterThan(0);
    for (const outcome of rejected) {
      expect(outcome.reason).toMatchObject({
        response: { code: 'IDEMPOTENCY_KEY_IN_PROGRESS' },
      });
    }

    const rows = await prisma.attachment.findMany({
      where: { tenantId, sharedOperationKeyHash },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenantId,
      entityType: 'sales_order',
      entityId: orderId,
      sharedOperationKeyHash,
      operationRequestHash: operation.requestHash,
      contentHash,
      uploadState: 'ready',
    });
    expect(fulfilled.every((item) => item.id === rows[0]?.id)).toBe(true);
    await expect(
      prisma.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { storageUsedBytes: true },
      }),
    ).resolves.toMatchObject({ storageUsedBytes: BigInt(bytes.length) });
    await expect(readFile(rows[0]!.storageKey!)).resolves.toEqual(bytes);

    const replay = await service.uploadBinary(
      body,
      file('renamed-after-ready.pdf'),
      actorB,
      operation,
    );
    expect(replay.id).toBe(rows[0]?.id);
    expect(replay.fileName).toBe(rows[0]?.fileName);
    expect(replay.uploadedByUserId).toBe(rows[0]?.uploadedByUserId);
    await expect(
      prisma.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { storageUsedBytes: true },
      }),
    ).resolves.toMatchObject({ storageUsedBytes: BigInt(bytes.length) });
  });

  it('removes recovered bytes before releasing quota when ready-state persistence fails', async () => {
    const body = {
      entityType: 'sales_order' as const,
      entityId: orderId,
      entityLabel: `SO-ATTACHMENT-PG-${orderId}`,
      category: 'other' as const,
      notes: 'Original customer-issued purchase order.',
    };
    const bytes = Buffer.concat([readFileSync(path.resolve(__dirname, '../../test/fixtures/bug167-upload-compat/sample.pdf')),
      Buffer.from(`\n% Synthetic recoverable-customer-po:${randomUUID()}\n`)]);
    const contentHash = createHash('sha256').update(bytes).digest('hex');
    const sharedOperationKeyHash = createHash('sha256')
      .update(`${tenantId}/customer/po-recover-${randomUUID()}`)
      .digest('hex');
    const operation = {
      keyHash: createHash('sha256').update(randomUUID()).digest('hex'),
      sharedOperationKeyHash,
      requestHash: createHash('sha256')
        .update(`${orderId}:${contentHash}`)
        .digest('hex'),
      contentHash,
    };
    const file = (originalname: string) =>
      ({
        originalname,
        mimetype: 'application/pdf',
        size: bytes.length,
        buffer: bytes,
      }) as Express.Multer.File;

    const baselineQuota = await prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { storageUsedBytes: true },
    });
    const original = await service.uploadBinary(
      body,
      file('customer-po-original.pdf'),
      actorA,
      operation,
    );
    const originalRow = await prisma.attachment.findUniqueOrThrow({
      where: { id: original.id },
    });
    await prisma.$transaction(async (tx) => {
      await tx.attachment.updateMany({
        where: { id: original.id, tenantId, uploadState: 'ready' },
        data: {
          uploadState: 'recoverable',
          uploadLeaseToken: null,
          uploadLeaseUntil: null,
        },
      });
      await tx.$executeRaw`
        UPDATE "tenants"
        SET "storageUsedBytes" = GREATEST(0, "storageUsedBytes" - ${BigInt(bytes.length)})
        WHERE "id" = ${tenantId}::uuid
      `;
    });
    await rm(originalRow.storageKey!, { force: true });

    const simulatedDatabaseFailure = new Error(
      'simulated ready-state persistence failure',
    );
    const realTransaction = prisma.$transaction.bind(prisma);
    const readyWrite = jest
      .spyOn(prisma, '$transaction')
      .mockImplementation((work, options) =>
        realTransaction(async (tx) => {
          const realUpdate = tx.attachment.updateMany.bind(tx.attachment);
          const transactionWrite = jest
            .spyOn(tx.attachment, 'updateMany')
            .mockImplementation((args) => {
              if (
                args.where?.id === original.id &&
                args.where.uploadState === 'pending' &&
                args.data.uploadState === 'ready'
              ) {
                throw simulatedDatabaseFailure;
              }
              return realUpdate(args);
            });
          try {
            return await work(tx);
          } finally {
            transactionWrite.mockRestore();
          }
        }, options),
      );
    try {
      await expect(
        service.uploadBinary(
          body,
          file('renamed-after-crash.pdf'),
          actorB,
          operation,
        ),
      ).rejects.toBe(simulatedDatabaseFailure);
    } finally {
      readyWrite.mockRestore();
    }

    const recoveredRow = await prisma.attachment.findUniqueOrThrow({
      where: { id: original.id },
    });
    expect(recoveredRow).toMatchObject({
      uploadState: 'recoverable',
      fileName: 'customer-po-original.pdf',
      uploadedByUserId: actorA.id,
    });
    await expect(readFile(originalRow.storageKey!)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(
      prisma.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { storageUsedBytes: true },
      }),
    ).resolves.toMatchObject({
      storageUsedBytes: baselineQuota.storageUsedBytes,
    });

    const retried = await service.uploadBinary(
      body,
      file('renamed-after-crash.pdf'),
      actorB,
      operation,
    );
    expect(retried).toMatchObject({
      id: original.id,
      fileName: 'customer-po-original.pdf',
      uploadedByUserId: actorA.id,
    });
    await expect(readFile(originalRow.storageKey!)).resolves.toEqual(bytes);
    await expect(
      prisma.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { storageUsedBytes: true },
      }),
    ).resolves.toMatchObject({
      storageUsedBytes: baselineQuota.storageUsedBytes + BigInt(bytes.length),
    });
  });

  it('answers a retry after the attachment committed but the idempotency record was lost with the same attachment, stored and charged once', async () => {
    const bytes = syntheticPdf('lost-finalization');
    const key = `lost-finalization-${randomUUID()}`;
    let loseFinalization = true;
    const store = {
      run: async (_context: unknown, operation: () => Promise<unknown>) => {
        const response = await operation();
        if (loseFinalization) {
          loseFinalization = false;
          throw new Error('failpoint: shared idempotency finalization lost');
        }
        return { response, replayed: false };
      },
    };
    const controller = new AttachmentsController(service, store as never);
    const before = await usedBytes(tenantId);

    await expect(controller.uploadBinary(pdfFile(bytes), bodyFor(orderId), actorA, key)).rejects.toThrow('failpoint');
    const retried = await controller.uploadBinary(pdfFile(bytes), bodyFor(orderId), actorA, key);

    const rows = await prisma.attachment.findMany({ where: { tenantId, operationKeyHash: sha(key) } });
    expect(rows).toHaveLength(1);
    expect(retried.id).toBe(rows[0]!.id);
    expect(await usedBytes(tenantId)).toBe(before + BigInt(bytes.length));
    await expect(readFile(rows[0]!.storageKey!)).resolves.toEqual(bytes);

    await expect(controller.uploadBinary(pdfFile(syntheticPdf('other-content')), bodyFor(orderId), actorA, key))
      .rejects.toMatchObject({ response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REUSED' }) });
    expect(await prisma.attachment.count({ where: { tenantId, operationKeyHash: sha(key) } })).toBe(1);
  });

  it('lets a write-only uploader find its own keyed upload again, and nobody else', async () => {
    const bytes = syntheticPdf('lookup');
    const key = `lookup-${randomUUID()}`;
    const created = await service.uploadBinary(bodyFor(orderId), pdfFile(bytes), actorA, userKeyed(key, bytes));

    await expect(service.findUploadByIdempotencyKey('sales_order', orderId, key, actorA))
      .resolves.toMatchObject({ id: created.id, fileName: 'upload.pdf' });
    await expect(service.findUploadByIdempotencyKey('sales_order', orderId, key, actorB)).resolves.toBeNull();
    await expect(service.findUploadByIdempotencyKey('sales_order', orderId, `${key}-other`, actorA)).resolves.toBeNull();
    await expect(service.findUploadByIdempotencyKey('sales_order', orderId, key, { ...actorA, permissions: ['sales_order.read'] }))
      .rejects.toMatchObject({ response: { message: 'Missing permission: sales_order.manage' } });
  });

  it('resumes an upload whose writer crashed after reserving quota, without charging again', async () => {
    const bytes = syntheticPdf('crash-resume');
    const operation = userKeyed(`crash-resume-${randomUUID()}`, bytes);
    const before = await usedBytes(tenantId);
    const created = await service.uploadBinary(bodyFor(orderId), pdfFile(bytes), actorA, operation);
    const stored = (await rowOf(created.id)).storageKey!;
    await crashWriter(created.id);
    await rm(stored);

    const resumed = await service.uploadBinary(bodyFor(orderId), pdfFile(bytes), actorA, operation);

    expect(resumed.id).toBe(created.id);
    expect(await rowOf(created.id)).toMatchObject({ uploadState: 'ready', uploadLeaseToken: null, uploadLeaseUntil: null });
    await expect(readFile(stored)).resolves.toEqual(bytes);
    expect(await usedBytes(tenantId)).toBe(before + BigInt(bytes.length));
  });

  it.each([
    ['same-size corruption', (bytes: Buffer) => Buffer.alloc(bytes.length, 0x41)],
    ['a partial write', (bytes: Buffer) => bytes.subarray(0, 3)],
  ])('repairs the stored bytes a crash left behind (%s) without charging twice', async (_label, damage) => {
    const bytes = syntheticPdf('crash-repair');
    const operation = userKeyed(`crash-repair-${randomUUID()}`, bytes);
    const before = await usedBytes(tenantId);
    const created = await service.uploadBinary(bodyFor(orderId), pdfFile(bytes), actorA, operation);
    const stored = (await rowOf(created.id)).storageKey!;
    await crashWriter(created.id);
    await writeFile(stored, damage(bytes));

    await expect(service.uploadBinary(bodyFor(orderId), pdfFile(bytes), actorA, operation)).resolves.toMatchObject({ id: created.id });

    await expect(readFile(stored)).resolves.toEqual(bytes);
    expect(await rowOf(created.id)).toMatchObject({ uploadState: 'ready' });
    expect(await prisma.attachment.count({ where: { tenantId, operationKeyHash: operation.keyHash } })).toBe(1);
    expect(await usedBytes(tenantId)).toBe(before + BigInt(bytes.length));
  });

  it('lets another authorized writer finish an expired shared upload, keeping the original uploader and name', async () => {
    const bytes = syntheticPdf('shared-lease');
    const org = await provision(10_000_000n);
    const operation = sharedKeyed(org.id, 'customer-po-lease', bytes);
    const created = await org.service.uploadBinary(bodyFor(org.orderId), pdfFile(bytes, 'customer-po.pdf'), org.first, operation);
    const stored = (await rowOf(created.id)).storageKey!;
    await crashWriter(created.id);
    await rm(stored);

    // The second writer has a key of their own; only the shared operation identifies the upload.
    const secondWritersOperation = { ...operation, keyHash: sha('second-writers-own-key') };
    const resumed = await org.service.uploadBinary(bodyFor(org.orderId), pdfFile(bytes, 'renamed-copy.pdf'), org.second, secondWritersOperation);

    expect(resumed).toMatchObject({ id: created.id, fileName: 'customer-po.pdf', uploadedByUserId: org.first.id });
    expect(await rowOf(created.id)).toMatchObject({ uploadState: 'ready' });
    await expect(readFile(stored)).resolves.toEqual(bytes);
    expect(await usedBytes(org.id)).toBe(BigInt(bytes.length));
  });

  it('charges two different keyed uploads atomically against the quota and refuses the one that does not fit', async () => {
    const [a, b] = [syntheticPdf('quota-a'), syntheticPdf('quota-b')];
    expect(a.length).toBe(b.length);
    const upload = (org: Awaited<ReturnType<typeof provision>>, bytes: Buffer, key: string) =>
      org.service.uploadBinary(bodyFor(org.orderId), pdfFile(bytes), org.first, userKeyed(key, bytes));

    const roomy = await provision(BigInt(a.length * 2));
    const both = await Promise.allSettled([upload(roomy, a, 'upload-a'), upload(roomy, b, 'upload-b')]);
    expect(both.map((outcome) => outcome.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await usedBytes(roomy.id)).toBe(BigInt(a.length * 2));

    const tight = await provision(BigInt(a.length * 2 - 1));
    const outcomes = await Promise.allSettled([upload(tight, a, 'upload-a'), upload(tight, b, 'upload-b')]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const refused = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
    expect(refused?.reason).toMatchObject({ status: 400 });
    expect(await prisma.attachment.count({ where: { tenantId: tight.id } })).toBe(1);
    expect(await usedBytes(tight.id)).toBe(BigInt(a.length));
  });

  it('startup cleanup reclaims only expired pending uploads, freeing their bytes and quota, and pending rows are never listed', async () => {
    const org = await provision(10_000_000n);
    const body = bodyFor(org.orderId);
    const make = async (label: string) => {
      const bytes = syntheticPdf(label);
      const created = await org.service.uploadBinary(body, pdfFile(bytes), org.first, userKeyed(`${label}-${randomUUID()}`, bytes));
      return { created, bytes, stored: (await rowOf(created.id)).storageKey! };
    };
    const expired = await make('expired');
    const active = await make('active');
    const finished = await make('finished');
    await crashWriter(expired.created.id);
    await prisma.attachment.update({
      where: { id: active.created.id },
      data: { uploadState: 'pending', uploadLeaseToken: 'live-writer', uploadLeaseUntil: new Date(Date.now() + 60_000) },
    });

    await org.service.onModuleInit();

    expect(await prisma.attachment.findUnique({ where: { id: expired.created.id } })).toBeNull();
    await expect(readFile(expired.stored)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await rowOf(active.created.id)).toMatchObject({ uploadState: 'pending', uploadLeaseToken: 'live-writer' });
    await expect(readFile(active.stored)).resolves.toEqual(active.bytes);
    expect(await rowOf(finished.created.id)).toMatchObject({ uploadState: 'ready' });
    expect(await usedBytes(org.id)).toBe(BigInt(active.bytes.length + finished.bytes.length));
    const listed = await org.service.listByEntity('sales_order', org.orderId, org.first);
    expect(listed.items.map((item) => item.id)).toEqual([finished.created.id]);
  });

  it('turns an abandoned shared upload into a tombstone that keeps its uploader, so a retry resumes it once', async () => {
    const bytes = syntheticPdf('shared-tombstone');
    const org = await provision(10_000_000n);
    const operation = sharedKeyed(org.id, 'customer-po-startup', bytes);
    const created = await org.service.uploadBinary(bodyFor(org.orderId), pdfFile(bytes, 'customer-original.pdf'), org.first, operation);
    const stored = (await rowOf(created.id)).storageKey!;
    await crashWriter(created.id);

    await org.service.onModuleInit();

    expect(await rowOf(created.id)).toMatchObject({
      uploadState: 'recoverable', uploadLeaseToken: null, uploadLeaseUntil: null, fileName: 'customer-original.pdf', uploadedByUserId: org.first.id,
    });
    await expect(readFile(stored)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await usedBytes(org.id)).toBe(0n);

    const secondWritersOperation = { ...operation, keyHash: sha('second-writers-own-key') };
    const resumed = await org.service.uploadBinary(bodyFor(org.orderId), pdfFile(bytes, 'renamed-after-restart.pdf'), org.second, secondWritersOperation);

    expect(resumed).toMatchObject({ id: created.id, fileName: 'customer-original.pdf', uploadedByUserId: org.first.id });
    expect(await rowOf(created.id)).toMatchObject({ uploadState: 'ready' });
    expect(await usedBytes(org.id)).toBe(BigInt(bytes.length));
  });

  it('resets cleanup ownership when cleanup fails, so a same-key retry recovers and a later cleanup keeps the ready upload', async () => {
    const bytes = syntheticPdf('gc-failure');
    const org = await provision(10_000_000n);
    const operation = userKeyed(`gc-failure-${randomUUID()}`, bytes);
    const created = await org.service.uploadBinary(bodyFor(org.orderId), pdfFile(bytes), org.first, operation);
    await crashWriter(created.id);

    const failure = jest.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('cleanup database unavailable'));
    try {
      await org.service.onModuleInit();
    } finally {
      failure.mockRestore();
    }

    const afterFailedCleanup = await rowOf(created.id);
    expect(afterFailedCleanup).toMatchObject({ uploadState: 'pending', uploadLeaseToken: null });
    expect(afterFailedCleanup.uploadLeaseUntil?.getTime()).toBe(0);
    expect(await usedBytes(org.id)).toBe(BigInt(bytes.length));

    await expect(org.service.uploadBinary(bodyFor(org.orderId), pdfFile(bytes), org.first, operation)).resolves.toMatchObject({ id: created.id });
    expect(await rowOf(created.id)).toMatchObject({ uploadState: 'ready', uploadLeaseToken: null, uploadLeaseUntil: null });

    await org.service.onModuleInit();
    expect(await rowOf(created.id)).toMatchObject({ uploadState: 'ready' });
    await expect(readFile(afterFailedCleanup.storageKey!)).resolves.toEqual(bytes);
    expect(await usedBytes(org.id)).toBe(BigInt(bytes.length));
  });

  it('does not let a stalled original writer, failing late, undo the upload a repairing writer already completed', async () => {
    const bytes = syntheticPdf('stale-writer');
    const org = await provision(10_000_000n);
    const operation = userKeyed(`stale-writer-${randomUUID()}`, bytes);
    const realTransaction = prisma.$transaction.bind(prisma);
    let transactions = 0;
    let failNext = false;
    let originalStalled!: () => void;
    const stalled = new Promise<void>((resolve) => { originalStalled = resolve; });
    let resumeOriginal!: () => void;
    const gate = new Promise<void>((resolve) => { resumeOriginal = resolve; });
    const transaction = jest.spyOn(prisma, '$transaction').mockImplementation((async (work: never, options: never) => {
      if (failNext) {
        failNext = false;
        throw new Error('simulated ready-state failure');
      }
      const result = await realTransaction(work, options);
      // The original writer stalls right after it reserved its pending row and quota.
      if (++transactions === 1) {
        originalStalled();
        await gate;
      }
      return result;
    }) as never);
    try {
      const original = org.service.uploadBinary(bodyFor(org.orderId), pdfFile(bytes), org.first, operation);
      await stalled;
      await prisma.attachment.updateMany({
        where: { tenantId: org.id, operationKeyHash: operation.keyHash },
        data: { uploadLeaseUntil: new Date(Date.now() - 1_000) },
      });
      const repaired = await org.service.uploadBinary(bodyFor(org.orderId), pdfFile(bytes), org.first, operation);
      failNext = true;
      resumeOriginal();

      await expect(original).resolves.toMatchObject({ id: repaired.id });
      expect(await rowOf(repaired.id)).toMatchObject({ uploadState: 'ready' });
      await expect(readFile((await rowOf(repaired.id)).storageKey!)).resolves.toEqual(bytes);
      expect(await prisma.attachment.count({ where: { tenantId: org.id } })).toBe(1);
      expect(await usedBytes(org.id)).toBe(BigInt(bytes.length));
    } finally {
      resumeOriginal();
      transaction.mockRestore();
    }
  });
});

import { randomUUID, createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { ExternalIntakeService } from '../external-intake/external-intake.service';
import type {
  IntakeApplyRequest,
  IntakeMultipartSource,
} from '../external-intake/external-intake.types';
import { CustomerPoImportService } from './customer-po-import.service';
import { CustomerPoImportController } from './customer-po-import.controller';
import { directOrderRequestHash } from './sales-order-direct-operation';
import type {
  CustomerPoImportInput,
  CustomerPoImportPreview,
} from './customer-po-import.types';

const CUSTOMER_ID = '11111111-1111-4111-8111-111111111111';
const PRODUCT_ID = '77777777-7777-4777-8777-777777777777';
const actor: AuthUser = {
  id: '22222222-2222-4222-8222-222222222222',
  tenantId: 'tenant-1',
  login: 'synthetic',
  displayName: 'Buyer',
  roles: ['sales_manager'],
  permissions: ['sales_order.read', 'sales_order.manage'],
};
const otherActor: AuthUser = {
  ...actor,
  id: '33333333-3333-4333-8333-333333333333',
  roles: ['commercial_director'],
  displayName: 'Other buyer',
};
function file(
  bytes = 'synthetic original',
  name = 'customer-po.txt',
): Express.Multer.File {
  const buffer = Buffer.from(bytes);
  return {
    buffer,
    originalname: name,
    size: buffer.length,
    mimetype: 'text/plain',
  } as Express.Multer.File;
}
function input(
  sources: IntakeMultipartSource[] = [{ fileId: 'original-1', file: file() }],
): CustomerPoImportInput {
  return {
    customerCompanyId: CUSTOMER_ID,
    customerTaxId: "9900262",
    sourceReference: ' PO-2026-17 ',
    sourceIssuedAt: '2026-09-20',
    executionAssessment: 'not_executed',
    currencyCode: 'USD',
    paymentTerms: 'Net 30',
    incoterm: 'DAP Haifa',
    lines: [
      {
        lineId: 'po-line-1',
        requestedText: 'Unmapped spindle sleeve, 15 mm',
        quantity: 4,
        unitPrice: 12.5,
      },
    ],
    files: sources.map(({ fileId, file: original }) => ({
      fileId,
      fileName: original.originalname,
      mimeType: original.mimetype,
      fileSize: original.size,
      contentHash: createHash('sha256').update(original.buffer).digest('hex'),
    })),
  };
}
function request(
  preview: CustomerPoImportPreview,
  operationKey = randomUUID(),
): IntakeApplyRequest {
  return {
    previewId: preview.previewId,
    previewHash: preview.previewHash,
    operationKey,
    acknowledgedLineIds: preview.unmatchedLines.map((line) => line.lineId),
  };
}
function matches(
  row: Record<string, any>,
  where: Record<string, any>,
): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'AND') return value.every((part: any) => matches(row, part));
    if (key === 'OR') return value.some((part: any) => matches(row, part));
    if (key === 'roles') return row.isCustomer;
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      if ('path' in value)
        return (
          value.path.reduce(
            (current: any, part: string) => current?.[part],
            row[key],
          ) === value.equals
        );
      if ('in' in value) return value.in.includes(row[key]);
      if ('array_contains' in value)
        return (
          Array.isArray(row[key]) &&
          value.array_contains.every((fragment: any) =>
            row[key].some((entry: any) => matches(entry, fragment)),
          )
        );
      if ('not' in value) return row[key] !== value.not;
      if ('gt' in value) return row[key] > value.gt;
      if ('lte' in value) return row[key] <= value.lte;
    }
    return row[key] === value;
  });
}
function makeHarness(
  options: { failUpload?: number; beforeNativeValidation?: () => void } = {},
) {
  const tenant = new TenantContextService();
  const rows: Record<string, Record<string, any>[]> = {
    externalIntakePreview: [],
    externalIntakeOperation: [],
    externalIntakeSource: [],
    salesOrder: [],
    salesOrderDirectOperation: [],
    attachment: [],
    procDirectTradeRecord: [],
    crmCompany: [
      {
        id: CUSTOMER_ID,
        tenantId: actor.tenantId,
        displayName: 'Example Customer',
        taxId: '9900262',
        managerUserId: actor.id,
        isActive: true,
        isCustomer: true,
      },
    ],
    catalogProduct: [
      {
        id: PRODUCT_ID,
        tenantId: actor.tenantId,
        isActive: true,
        defaultName: 'Canonical spindle',
        baseUomCode: 'pcs',
      },
    ],
  };
  const prisma: Record<string, any> = { connectionEnabled: true };
  for (const [name, table] of Object.entries(rows))
    prisma[name] = {
      create: jest.fn(async ({ data }: any) => {
        const row = structuredClone({
          status: 'previewed',
          canonicalJson: [],
          readyFilesJson: [],
          receiptJson: null,
          leaseGeneration: 0,
          leaseUntil: null,
          ...data,
        });
        table.push(row);
        return row;
      }),
      findFirst: jest.fn(
        async ({ where }: any) =>
          table.find((row) => matches(row, where)) ?? null,
      ),
      findMany: jest.fn(async ({ where = {}, select }: any) =>
        table
          .filter((row) => matches(row, where))
          .map((row) =>
            select
              ? Object.fromEntries(
                  Object.keys(select).map((key) => [key, row[key]]),
                )
              : row,
          ),
      ),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const selected = table.filter((row) => matches(row, where));
        for (const row of selected)
          for (const [key, value] of Object.entries(data))
            row[key] =
              value && typeof value === 'object' && 'increment' in value
                ? row[key] + (value as any).increment
                : value;
        return { count: selected.length };
      }),
    };
  prisma.$transaction = async (callback: any) => callback(prisma);
  prisma.$queryRaw = async (sql: any, ...parameters: any[]) => {
    const query = Array.isArray(sql)
      ? { strings: sql, values: parameters }
      : sql;
    const text = query.strings.join('?');
    if (text.includes('set_config')) return [];
    if (text === 'SELECT clock_timestamp() AS now') return [{ now: new Date() }];
    if (text.includes('AS live'))
      return [{ live: query.values[0] > new Date() }];
    if (text.includes('FROM external_intake_previews'))
      return (
        rows.externalIntakePreview
          .filter(
            (row) =>
              row.id === query.values[0] &&
              row.tenantId === query.values[1] &&
              row.actorUserId === query.values[2] &&
              row.kind === query.values[3] &&
              row.status === 'applying' &&
              row.leaseToken === query.values[4] &&
              row.leaseGeneration === query.values[5] &&
              row.leaseUntil > new Date(),
          )
          // PostgreSQL returns a selected projection, not the mutable model row.
          .map((row) => ({
            id: row.id,
            leaseUntil: new Date(row.leaseUntil.getTime()),
          }))
      );
    if (text.includes('FROM attachments'))
      return rows.attachment.filter(
        (row) =>
          row.id === query.values[0] &&
          row.uploadState === 'ready' &&
          row.tenantId === query.values[1] &&
          row.contentHash === query.values[2] &&
          row.fileSize === query.values[3] &&
          row.fileName === query.values[4] &&
          row.mimeType === query.values[5],
      );
    throw new Error(`Unexpected fixture SQL: ${text}`);
  };
  let uploadCount = 0;
  const attachments = {
    assertCustomerPoSourceStorageReady: jest.fn(),
    findReadyCustomerPoSourceAttachment: jest.fn(
      async (id, hash) =>
        rows.attachment.find(
          (row) =>
            row.entityId === id &&
            row.contentHash === hash &&
            row.uploadState === 'ready',
        ) ?? null,
    ),
    uploadBinary: jest.fn(async (body, original, user, operation) => {
      if (++uploadCount === options.failUpload)
        throw new Error('synthetic interrupted source storage');
      const existing = rows.attachment.find(
        (row) =>
          row.sharedOperationKeyHash === operation.sharedOperationKeyHash,
      );
      if (existing) return existing;
      const saved = {
        ...body,
        id: randomUUID(),
        tenantId: user.tenantId,
        fileName: original.originalname,
        fileSize: original.size,
        mimeType: original.mimetype,
        contentHash: operation.contentHash,
        buffer: original.buffer,
        uploadState: 'ready',
        sharedOperationKeyHash: operation.sharedOperationKeyHash,
      };
      rows.attachment.push(saved);
      return saved;
    }),
    readVerifiedStoredIntakeSource: jest.fn(
      async (id, user, expected, parents) => {
        const saved = rows.attachment.find(
          (row) =>
            row.id === id &&
            row.tenantId === user.tenantId &&
            row.uploadState === 'ready',
        );
        if (
          !saved ||
          !parents.some((parent: any) => parent.entityId === saved.entityId) ||
          saved.fileName !== expected.fileName ||
          saved.mimeType !== expected.mimeType ||
          saved.fileSize !== expected.fileSize ||
          createHash('sha256').update(saved.buffer).digest('hex') !==
            expected.contentHash
        )
          throw new ConflictException('Stored original does not match review');
        return { buffer: saved.buffer };
      },
    ),
  };
  const salesOrders = {
    createCustomerPoImportDraft: jest.fn(
      async (body, user, _key, validate, checkpoint) => {
        options.beforeNativeValidation?.();
        await validate(prisma);
        const existing = rows.salesOrder.find(
          (row) =>
            row.companyId === body.customerCompanyId &&
            row.sourceReferenceNormalized ===
              body.sourceReference.toLowerCase() &&
            row.sourceType === body.sourceType,
        );
        if (existing) {
          await checkpoint(prisma, existing.id);
          return { order: existing, replayed: true };
        }
        const saved = {
          id: randomUUID(),
          orderNo: 'SO-SYNTHETIC-1',
          tenantId: user.tenantId,
          companyId: body.customerCompanyId,
          origin: 'direct',
          sourceType: body.sourceType,
          sourceReferenceNormalized: body.sourceReference.toLowerCase(),
          sourceReference: body.sourceReference,
          sourceIssuedAt: new Date(body.sourceIssuedAt),
          sourceDocumentHash: body.sourceDocumentHash,
          status: 'draft',
          currencyCode: body.currencyCode,
          paymentTerms: body.paymentTerms,
          incoterm: body.incoterm,
          totalAmount: 'USD 50.00',
          linesJson: body.lines.map((line: any) => ({
            ...line,
            id: randomUUID(),
            unitPrice: `${body.currencyCode} ${line.unitPrice.toFixed(2)}`,
          })),
        };
        rows.salesOrder.push(saved);
        rows.salesOrderDirectOperation.push({
          tenantId: user.tenantId,
          salesOrderId: saved.id,
          requestHash: directOrderRequestHash(body),
        });
        await checkpoint(prisma, saved.id);
        return { order: saved };
      },
    ),
  };
  const intake = new ExternalIntakeService(
    prisma as any,
    tenant,
    attachments as any,
  );
  let service = new CustomerPoImportService(
    salesOrders as any,
    prisma as any,
    attachments as any,
    intake,
  );
  const scoped = <T>(user: AuthUser, work: () => Promise<T>) =>
    tenant.run(user.tenantId, work);
  return {
    service,
    intake,
    salesOrders,
    attachments,
    prisma,
    rows,
    previewRows: rows.externalIntakePreview,
    preview: (body = input(), user = actor) =>
      scoped(user, () => service.preview(body, user)),
    apply: (
      body: IntakeApplyRequest,
      uploads: IntakeMultipartSource[] = [
        { fileId: 'original-1', file: file() },
      ],
      user = actor,
    ) => scoped(user, () => service.apply(body, uploads, user)),
    lookup: (id: string, user = actor) =>
      scoped(user, () => service.lookup(id, user)),
    controllerApply: (
      body: string,
      uploads: Express.Multer.File[] | undefined,
      key: string,
      ids?: string,
    ) =>
      scoped(actor, () =>
        new CustomerPoImportController(service).apply(
          body,
          uploads,
          actor,
          key,
          ids,
        ),
      ),
    restart: () => {
      service = new CustomerPoImportService(
        salesOrders as any,
        prisma as any,
        attachments as any,
        new ExternalIntakeService(prisma as any, tenant, attachments as any),
      );
    },
    expireLease: (id: string) => {
      rows.externalIntakePreview.find((row) => row.id === id)!.leaseUntil =
        new Date(0);
    },
  };
}

describe('CustomerPoImportService', () => {
  it('freezes a durable reviewed preview with exact originals and named unmatched lines without creating an order', async () => {
    const harness = makeHarness();
    const body = input();
    const descriptor = { ...body.files[0]! };
    const preview = await harness.preview(body);
    expect(preview).toMatchObject({
      status: 'ready',
      canApply: true,
      lineCount: 1,
      unmatchedLineCount: 1,
      purchaseOrder: { number: 'PO-2026-17', issuedAt: '2026-09-20' },
      deliveryPromiseRequiresConfirmation: true,
      previewId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      previewHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      unmatchedLines: [
        {
          lineId: 'po-line-1',
          requestedText: 'Unmapped spindle sleeve, 15 mm',
          productId: null,
        },
      ],
    });
    body.sourceReference = 'CHANGED AFTER REVIEW';
    body.lines[0]!.quantity = 999;
    body.files[0]!.fileName = 'changed-after-review.txt';
    expect((await harness.lookup(preview.previewId)).input).toMatchObject({
      sourceReference: 'PO-2026-17',
      literalSource: { sourceReference: ' PO-2026-17 ' },
      lines: [
        { lineId: 'po-line-1', productId: null, quantity: 4, unitPrice: 12.5 },
      ],
      files: [descriptor],
    });
    expect(harness.previewRows).toEqual([
      expect.objectContaining({
        id: preview.previewId,
        previewHash: preview.previewHash,
        tenantId: actor.tenantId,
        actorUserId: actor.id,
        kind: 'customer_po',
        inputJson: expect.objectContaining({
          sourceReference: 'PO-2026-17',
          sourceIssuedAt: '2026-09-20',
          executionAssessment: 'not_executed',
          lines: [
            expect.objectContaining({
              lineId: 'po-line-1',
              productId: null,
              quantity: 4,
              unitPrice: 12.5,
            }),
          ],
          literalSource: expect.objectContaining({
            sourceReference: ' PO-2026-17 ',
          }),
        }),
        reconciliationJson: expect.objectContaining({
          unmatchedLineIds: ['po-line-1'],
        }),
        filesJson: [{ ...descriptor, origin: { kind: 'manual_upload' } }],
      }),
    ]);
    expect(harness.rows.salesOrder).toHaveLength(0);
    expect(harness.rows.attachment).toHaveLength(0);
    expect(
      new Date(preview.expiresAt).getTime() -
        harness.previewRows[0]!.createdAt.getTime(),
    ).toBe(15 * 60_000);
  });

  it('creates only a native draft with ready originals and durable named unmatched receipt', async () => {
    const h = makeHarness();
    const preview = await h.preview();
    const receipt = await h.apply(request(preview));
    expect(receipt.counts).toEqual({
      created: 1,
      found: 0,
      unmatched: 1,
      skipped: 0,
    });
    expect(receipt.entries).toContainEqual(
      expect.objectContaining({
        outcome: 'unmatched',
        lineId: 'po-line-1',
        reason: expect.any(String),
      }),
    );
    expect(h.rows.salesOrder).toHaveLength(1);
    expect(h.rows.salesOrder[0]).toMatchObject({
      status: 'draft',
      sourceDocumentHash: input().files[0]!.contentHash,
      linesJson: [expect.objectContaining({ productId: null, quantity: 4 })],
    });
    expect(receipt.files[0]).toMatchObject({
      contentHash: input().files[0]!.contentHash,
      origin: { kind: 'manual_upload' },
      attachmentId: h.rows.attachment[0]!.id,
    });
    expect((await h.lookup(preview.previewId)).receipt).toEqual(receipt);
  });

  it('allows read-only previews while manage remains mandatory for apply', async () => {
    const h = makeHarness();
    const reader = {
      ...actor,
      permissions: ['sales_order.read'] as AuthUser['permissions'],
    };
    const preview = await h.preview(input(), reader);
    await expect(h.apply(request(preview), [], reader)).rejects.toMatchObject({
      status: 403,
    });
    expect(h.rows.externalIntakeOperation).toHaveLength(0);
    expect(h.rows.salesOrder).toHaveLength(0);
  });

  it.each(['tenant', 'inactive', 'deleted', 'role', 'visibility'] as const)(
    'rejects an unavailable customer (%s) before any domain write',
    async (kind) => {
      const h = makeHarness();
      const company = h.rows.crmCompany[0]!;
      if (kind === 'tenant') company.tenantId = 'foreign';
      if (kind === 'inactive') company.isActive = false;
      if (kind === 'deleted') h.rows.crmCompany.length = 0;
      if (kind === 'role') company.isCustomer = false;
      if (kind === 'visibility') company.managerUserId = otherActor.id;
      await expect(h.preview()).rejects.toThrow(NotFoundException);
      expect(h.previewRows).toHaveLength(0);
      expect(h.rows.salesOrder).toHaveLength(0);
    },
  );

  it.each(['foreign', 'inactive', 'deleted'] as const)(
    'rejects a selected product (%s) before create',
    async (kind) => {
      const h = makeHarness();
      const product = h.rows.catalogProduct[0]!;
      const body = input();
      body.lines[0]!.productId = PRODUCT_ID;
      if (kind === 'foreign') product.tenantId = 'foreign';
      if (kind === 'inactive') product.isActive = false;
      if (kind === 'deleted') h.rows.catalogProduct.length = 0;
      await expect(h.preview(body)).rejects.toThrow(NotFoundException);
      expect(h.rows.salesOrder).toHaveLength(0);
    },
  );

  it.each(
    [[], ['po-line-1', 'other'], ['po-line-1', 'po-line-1']].map((ids) => ({
      ids,
    })),
  )('requires exact named unmatched acknowledgement $ids', async ({ ids }) => {
    const h = makeHarness();
    const p = await h.preview();
    await expect(
      h.apply({ ...request(p), acknowledgedLineIds: ids }),
    ).rejects.toThrow();
    expect(h.rows.salesOrder).toHaveLength(0);
    expect(h.rows.attachment).toHaveLength(0);
  });

  it('rejects unreviewed raw apply and changed source bytes before side effects', async () => {
    const h = makeHarness();
    const p = await h.preview();
    await expect(h.apply(input() as any)).rejects.toThrow(BadRequestException);
    await expect(
      h.apply(request(p), [{ fileId: 'original-1', file: file('changed') }]),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'INTAKE_SOURCE_BYTES_CHANGED',
      }),
    });
    expect(h.rows.externalIntakeOperation).toHaveLength(0);
    expect(h.rows.salesOrder).toHaveLength(0);
  });

  it('rejects file type/bytes admission before claiming an apply operation', async () => {
    const h = makeHarness();
    const original = file('not a pdf', 'source.pdf');
    original.mimetype = 'application/pdf';
    const sources = [{ fileId: 'original-1', file: original }];
    const p = await h.preview(input(sources));
    await expect(h.apply(request(p), sources)).rejects.toThrow();
    expect(h.rows.externalIntakeOperation).toHaveLength(0);
    expect(h.rows.salesOrder).toHaveLength(0);
  });

  it('returns the same receipt without files after lost response, TTL, and cold adapter restart', async () => {
    const h = makeHarness();
    const p = await h.preview();
    const body = request(p, 'lost-response');
    const first = await h.apply(body);
    h.previewRows[0]!.expiresAt = new Date(0);
    h.restart();
    const receipt = await h.apply(body, []);
    expect(receipt).toEqual(first);
    expect((await h.lookup(p.previewId)).receipt).toEqual(first);
    expect(await h.apply({ ...body, operationKey: 'new-key' }, [])).toEqual(
      first,
    );
    expect(h.rows.salesOrder).toHaveLength(1);
    expect(h.rows.attachment).toHaveLength(1);
  });

  it('keeps a ready receipt readable after customer deactivation without allowing a new draft', async () => {
    const h = makeHarness();
    const p = await h.preview();
    const body = request(p);
    const receipt = await h.apply(body);
    h.rows.crmCompany[0]!.isActive = false;
    expect((await h.lookup(p.previewId)).receipt).toEqual(receipt);
    expect(await h.apply(body, [])).toEqual(receipt);
    await expect(h.preview()).rejects.toMatchObject({ status: 404 });
    expect(h.rows.salesOrder).toHaveLength(1);
    expect(h.rows.attachment).toHaveLength(1);
  });

  it('permanently binds a key to its preview and actor', async () => {
    const h = makeHarness();
    const first = await h.preview();
    const key = 'permanent';
    await h.apply(request(first, key));
    const second = await h.preview();
    await expect(h.apply(request(second, key))).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'INTAKE_OPERATION_KEY_REUSED',
      }),
    });
    const foreign = await h.preview(input(), otherActor);
    await expect(
      h.apply(request(foreign, key), undefined, otherActor),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'INTAKE_OPERATION_KEY_REUSED',
      }),
    });
    expect(h.rows.salesOrder).toHaveLength(1);
  });

  it('shows a found unchanged canonical source and converges another actor/new key to it', async () => {
    const h = makeHarness();
    const first = await h.preview();
    await h.apply(request(first));
    const next = await h.preview(input(), otherActor);
    expect(next).toMatchObject({
      status: 'existing_draft',
      canApply: true,
      existingOrder: { id: h.rows.salesOrder[0]!.id },
    });
    const result = await h.apply(request(next), undefined, otherActor);
    expect(result.counts).toMatchObject({ found: 1, created: 0 });
    expect(h.rows.salesOrder).toHaveLength(1);
    expect(h.rows.attachment).toHaveLength(1);
  });

  it.each(['file', 'facts', 'legacy', 'rename'] as const)(
    'exposes a same-reference conflict (%s) before writes',
    async (kind) => {
      const h = makeHarness();
      const first = await h.preview();
      await h.apply(request(first));
      let body = input();
      if (kind === 'file')
        body = input([{ fileId: 'original-1', file: file('different') }]);
      if (kind === 'facts') body.lines[0]!.quantity = 5;
      if (kind === 'legacy') h.rows.salesOrderDirectOperation.length = 0;
      if (kind === 'rename') body.files[0]!.fileName = 'renamed.txt';
      const preview = await h.preview(body);
      expect(preview).toMatchObject({
        status: 'conflict',
        canApply: false,
        reason: 'source_reference_conflict',
        reconciliation: { mismatches: expect.any(Array) },
      });
      await expect(h.apply(request(preview))).rejects.toThrow();
      expect(h.rows.salesOrder).toHaveLength(1);
      expect(h.rows.attachment).toHaveLength(1);
    },
  );

  it.each(['customer', 'product', 'canonical'] as const)(
    'returns actionable stale review when %s changes',
    async (kind) => {
      const h = makeHarness();
      const body = input();
      if (kind === 'product') body.lines[0]!.productId = PRODUCT_ID;
      const p = await h.preview(body);
      if (kind === 'customer') h.rows.crmCompany[0]!.isActive = false;
      if (kind === 'product') h.rows.catalogProduct[0]!.isActive = false;
      if (kind === 'canonical') {
        const other = await h.preview();
        await h.apply(request(other));
        h.rows.salesOrder[0]!.status = 'confirmed';
      }
      await expect(h.apply(request(p))).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'CUSTOMER_PO_IMPORT_PREVIEW_STALE',
        }),
      });
      expect(h.rows.salesOrder).toHaveLength(kind === 'canonical' ? 1 : 0);
    },
  );

  it('revalidates inside the existing native fence before creating an order', async () => {
    let h: ReturnType<typeof makeHarness>;
    h = makeHarness({
      beforeNativeValidation: () => {
        h.rows.crmCompany[0]!.isActive = false;
      },
    });
    const p = await h.preview();
    await expect(h.apply(request(p))).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CUSTOMER_PO_IMPORT_PREVIEW_STALE',
      }),
    });
    expect(h.rows.salesOrder).toHaveLength(0);
    expect(h.rows.attachment).toHaveLength(0);
  });

  it('recovers a partial original package on the same canonical draft after lease expiry', async () => {
    const h = makeHarness({ failUpload: 2 });
    const sources = [
      { fileId: 'a', file: file('a', 'a.txt') },
      { fileId: 'b', file: file('b', 'b.txt') },
    ];
    const p = await h.preview(input(sources));
    const body = request(p, 'partial');
    await expect(h.apply(body, sources)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'CUSTOMER_PO_IMPORT_SOURCE_ATTACHMENT_PENDING',
        previewId: p.previewId,
      }),
    });
    expect(h.rows.salesOrder).toHaveLength(1);
    expect(h.rows.attachment).toHaveLength(1);
    expect(await h.lookup(p.previewId)).toMatchObject({
      ledgerStatus: 'applying',
      receipt: null,
      canonicalEntities: [
        {
          slot: 'order',
          entityType: 'sales_order',
          entityId: h.rows.salesOrder[0]!.id,
        },
      ],
    });
    h.expireLease(p.previewId);
    const result = await h.apply(body, sources);
    expect(result.files).toHaveLength(2);
    expect(result.canonicalEntities[0]!.entityId).toBe(
      h.rows.salesOrder[0]!.id,
    );
    expect(h.rows.salesOrder).toHaveLength(1);
    expect(h.rows.attachment).toHaveLength(2);
  });

  it('keeps package source identity independent of actor, random file IDs and file order', async () => {
    const h = makeHarness();
    const sources = [
      { fileId: 'a', file: file('a', 'a.txt') },
      { fileId: 'b', file: file('b', 'b.txt') },
    ];
    const p = await h.preview(input(sources));
    await h.apply(request(p), sources);
    const reselected = [...sources]
      .reverse()
      .map((source) => ({ ...source, fileId: randomUUID() }));
    const next = await h.preview(input(reselected), otherActor);
    const result = await h.apply(request(next), reselected, otherActor);
    expect(result.counts.found).toBe(1);
    expect(h.rows.salesOrder).toHaveLength(1);
    expect(h.rows.attachment).toHaveLength(2);
  });

  it.each([
    { unitPrice: 12.501, quantity: 4 },
    { unitPrice: 0.01, quantity: 0.5 },
  ])(
    'rejects operative decimal precision instead of rounding %j',
    async (over) => {
      const h = makeHarness();
      const body = input();
      Object.assign(body.lines[0]!, over);
      await expect(h.preview(body)).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'CUSTOMER_PO_IMPORT_PRECISION_UNSUPPORTED',
        }),
      });
      expect(h.rows.salesOrder).toHaveLength(0);
    },
  );

  it('preserves literal declared totals, tax and paid assertion without inferring payment and conflicts changed assertions', async () => {
    const h = makeHarness();
    const body = input();
    body.sourceFacts = {
      declaredGoodsTotal: '50.000',
      declaredTotal: '60.000',
      taxAmount: '10.000',
      taxRate: '20.000',
      paymentAssessment: 'paid',
      customerParty: 'Literal Customer Ltd',
    };
    const p = await h.preview(body);
    await h.apply(request(p));
    expect(h.previewRows[0]!.inputJson.sourceFacts).toEqual(body.sourceFacts);
    body.sourceFacts.paymentAssessment = 'unpaid';
    const conflict = await h.preview(body);
    expect(conflict).toMatchObject({
      canApply: false,
      reconciliation: {
        mismatches: expect.arrayContaining(['source_assertions']),
      },
    });
    expect(h.rows.salesOrder[0]!.status).toBe('draft');
    expect(h.rows.catalogProduct).toHaveLength(1);
  });

  it.each(['executed', 'unknown'] as const)(
    'preserves execution assertion %s and admits only known history',
    async (executionAssessment) => {
      const h = makeHarness();
      const p = await h.preview({ ...input(), executionAssessment });
      expect(p.input.executionAssessment).toBe(executionAssessment);
      if (executionAssessment === 'unknown') {
        expect(p).toMatchObject({ status: 'unsupported', canApply: false });
        await expect(h.apply(request(p))).rejects.toThrow();
      } else {
        expect(p).toMatchObject({ status: 'ready', canApply: true });
      }
      expect(h.rows.salesOrder).toHaveLength(0);
    },
  );

  it('shows archived Direct Trade only as related evidence, not a found native order', async () => {
    const h = makeHarness();
    h.rows.procDirectTradeRecord.push({
      tenantId: actor.tenantId,
      customerCompanyId: CUSTOMER_ID,
      mode: 'historical_completed',
      id: randomUUID(),
      recordNo: 'TRD-SYNTHETIC',
      saleReference: 'po-2026-17',
      status: 'recorded',
    });
    const user = {
      ...actor,
      permissions: [
        ...actor.permissions,
        'purchase_order.read',
      ] as AuthUser['permissions'],
    };
    const p = await h.preview(input(), user);
    expect(p).toMatchObject({
      canApply: false,
      reason: 'related_historical_evidence_requires_review',
      reconciliation: {
        canonical: null,
        relatedEvidence: [
          expect.objectContaining({ recordNo: 'TRD-SYNTHETIC' }),
        ],
      },
    });
    expect(p.existingOrder).toBeUndefined();
  });

  it('keeps the controller preview-only payload and header key binding across no-file receipt replay', async () => {
    const h = makeHarness();
    const p = await h.preview();
    const payload = JSON.stringify({
      previewId: p.previewId,
      previewHash: p.previewHash,
      acknowledgedLineIds: ['po-line-1'],
    });
    const first = await h.controllerApply(
      payload,
      [file()],
      'http-key',
      '["original-1"]',
    );
    expect(await h.controllerApply(payload, undefined, 'http-key')).toEqual(
      first,
    );
    await expect(
      h.controllerApply(
        JSON.stringify(input()),
        [file()],
        'raw',
        '["original-1"]',
      ),
    ).rejects.toThrow(BadRequestException);
    await expect(
      h.controllerApply(payload, [file()], 'http-key', '[]'),
    ).rejects.toThrow(BadRequestException);
    expect(h.rows.salesOrder).toHaveLength(1);
    expect(h.rows.attachment).toHaveLength(1);
  });

  describe.each(['paymentAssessment', 'deliveryAssessment'] as const)('%s literal boundary', field => {
    it.each(['', false, 0, null])('rejects supplied invalid value %p before durable effects', async value => {
      const h = makeHarness();
      const body = { ...input(), executionAssessment: 'executed', sourceFacts: { [field]: value } } as unknown as CustomerPoImportInput;
      const before = structuredClone(h.rows);
      await expect(h.preview(body)).rejects.toBeInstanceOf(BadRequestException);
      expect(h.rows).toEqual(before);
      for (const table of ['externalIntakePreview', 'externalIntakeOperation', 'externalIntakeSource', 'salesOrder', 'salesOrderDirectOperation', 'attachment']) {
        expect(h.prisma[table].create).not.toHaveBeenCalled();
        expect(h.prisma[table].updateMany).not.toHaveBeenCalled();
      }
      expect(h.salesOrders.createCustomerPoImportDraft).not.toHaveBeenCalled();
      expect(h.attachments.uploadBinary).not.toHaveBeenCalled();
    });
  });

  it.each([
    {},
    { paymentAssessment: 'paid', deliveryAssessment: 'delivered' },
    { paymentAssessment: 'unpaid', deliveryAssessment: 'not_delivered' },
    { paymentAssessment: 'partial', deliveryAssessment: 'partial' },
    { paymentAssessment: 'unknown', deliveryAssessment: 'unknown' },
  ] as Array<NonNullable<CustomerPoImportInput['sourceFacts']>>)('accepts omitted or known history assessments %j without altering literal facts', async facts => {
    const h = makeHarness();
    const body: CustomerPoImportInput = { ...input(), executionAssessment: 'executed', sourceFacts: facts };
    const p = await h.preview(body);
    expect(p.canApply).toBe(true);
    expect((await h.lookup(p.previewId)).input).toMatchObject({ literalSource: { sourceFacts: facts } });
    await h.apply(request(p));
    const nativeInput = h.salesOrders.createCustomerPoImportDraft.mock.calls[0]![0];
    expect(nativeInput.historicalFacts).toMatchObject({
      paymentAssessment: facts.paymentAssessment ?? 'unknown',
      deliveryAssessment: facts.deliveryAssessment ?? 'unknown',
      source: { sourceFacts: facts },
    });
    expect(body.sourceFacts).toEqual(facts);
  });
});

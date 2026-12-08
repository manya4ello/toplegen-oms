import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import { AttachmentsController } from '../attachments/attachments.controller';
import { AttachmentsService } from '../attachments/attachments.service';
import type { AuthUser } from '../auth/auth.types';
import { CompaniesService } from '../companies/companies.service';
import { PrismaService } from '../database/prisma.service';
import type { IntakeApplyRequest, IntakeMultipartSource, IntakeReconciliation } from '../external-intake/external-intake.types';
import { CustomerPoImportController } from '../sales-orders/customer-po-import.controller';
import { CustomerPoImportService } from '../sales-orders/customer-po-import.service';
import type { CustomerPoImportInput } from '../sales-orders/customer-po-import.types';
import { StorageQuotaService } from '../storage-quota/storage-quota.service';
import { WikiService } from '../wiki/wiki.service';
import { TenantContextService } from './tenant-context.service';

// RED exercises existing reachable consumers; no future helper import or mock.
const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
const corpus = path.resolve(__dirname, '../../test/fixtures/bug167-upload-compat');
const TENANT = '10000000-0000-4000-8000-000000000001';
const COMPANY = '20000000-0000-4000-8000-000000000001';
const RFQ = '30000000-0000-4000-8000-000000000001';
const ACTIVITY = '40000000-0000-4000-8000-000000000001';
const actor: AuthUser = { id: 'byte-uploader', tenantId: TENANT, login: 'byte-uploader', displayName: 'Byte uploader',
  roles: ['sales_manager'], permissions: ['rfq.write', 'companies.write', 'sales_order.manage'] };
const attachmentBody = { entityType: 'rfq' as const, entityId: RFQ };
const poInput: Omit<CustomerPoImportInput, 'files'> = { customerCompanyId: COMPANY, sourceReference: 'PO-BYTE-1',
  sourceIssuedAt: '2026-10-05', executionAssessment: 'not_executed', currencyCode: 'USD', paymentTerms: 'Net 30', incoterm: 'DAP',
  lines: [{ lineId: 'po-line-1', requestedText: 'Original PO item', quantity: 1, unitPrice: 10 }] };
const poPayload = { previewId: '50000000-0000-4000-8000-000000000001', previewHash: 'a'.repeat(64), acknowledgedLineIds: ['po-line-1'] };
const poApply: IntakeApplyRequest = { ...poPayload, operationKey: 'byte-key' };
function fixtureBytes(name: string): Buffer { return fs.readFileSync(path.join(corpus, name)); }
function file(name: string, mime: string, buffer: Buffer, size = buffer.length): Express.Multer.File {
  return { originalname: name, mimetype: mime, buffer, size } as Express.Multer.File;
}
const executable = Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0]);
const html = Buffer.from('<!doctype html><html><body>wrong family</body></html>');
const invalidFiles = [
  ['EXE renamed PDF', () => file('source.pdf', 'application/pdf', executable)],
  ['HTML renamed PDF', () => file('source.pdf', 'application/pdf', html)],
  ['SVG renamed PDF', () => file('source.pdf', 'application/pdf', fixtureBytes('sample.svg'))],
  ['EXE renamed PNG', () => file('source.png', 'image/png', executable)],
  ['PDF renamed PNG', () => file('source.png', 'image/png', fixtureBytes('sample.pdf'))],
  ['PNG renamed JPEG', () => file('source.jpg', 'image/jpeg', fixtureBytes('small.png'))],
  ['truncated PNG codec', () => file('source.png', 'image/png', fixtureBytes('small.png').subarray(0, 33))],
  ['truncated PDF', () => file('source.pdf', 'application/pdf', Buffer.from('%PDF-1.4\n'))],
  ['HTML renamed DOCX', () => file('source.docx', 'application/zip', html)],
  ['truncated DOCX container', () => file('source.docx', 'application/zip', fixtureBytes('sample.docx').subarray(0, 100))],
  ['XLSX renamed DOCX', () => file('source.docx', 'application/zip', fixtureBytes('sample.xlsx'))],
  ['DOCX renamed XLSX', () => file('source.xlsx', 'application/zip', fixtureBytes('sample.docx'))],
  ['truncated CFB', () => file('source.doc', 'application/msword', fixtureBytes('legacy.doc').subarray(0, 512))],
  ['XLS CFB renamed DOC', () => file('source.doc', 'application/msword', fixtureBytes('legacy.xls'))],
  ['EXE renamed text', () => file('source.txt', 'text/plain', executable)],
  ['declared size differs from actual bytes', () => file('source.pdf', 'application/pdf', fixtureBytes('sample.pdf'), 1)],
] as const;
const genuineFiles = [
  ['sample.pdf', 'application/pdf'], ['small.png', 'image/png'], ['legacy.doc', 'application/msword'],
  ['sample.docx', 'application/zip'], ['sample.xlsx', 'application/octet-stream'], ['sample.pptx', 'application/zip'],
  ['legacy.xls', 'application/vnd.ms-excel'], ['legacy.ppt', 'application/vnd.ms-powerpoint'],
  ['encrypted.xlsx', 'application/octet-stream'], ['stored-order.docx', 'application/zip'],
  ['small.jpg', 'image/jpeg'], ['small.gif', 'image/gif'], ['small.webp', 'image/webp'],
  ['bom-utf16.txt', 'text/plain'], ['legacy-cp1251.txt', 'text/plain'], ['bom-utf8.csv', 'application/vnd.ms-excel'],
  ['sample.md', 'text/markdown'], ['sample.svg', 'image/svg+xml'],
] as const;
function makeGraph(context: TenantContextService) {
  const rows: Record<string, unknown>[] = [];
  const tenant = { id: TENANT, name: 'Byte fixture', storageUsedBytes: 100n, storageQuotaBytes: 100_000_000n };
  const company = { id: COMPANY, tenantId: TENANT, displayName: 'Own company', managerUserId: actor.id };
  const prisma = {
    connectionEnabled: true,
    salesRfq: { findFirst: jest.fn(async () => ({ id: RFQ })) },
    crmCompany: { findFirst: jest.fn(async () => company) },
    crmActivity: { findFirst: jest.fn(async () => ({ id: ACTIVITY, tenantId: TENANT, companyId: COMPANY, company })) },
    crmActivityAttachment: { create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { rows.push(data); return data; }) },
    attachment: { create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { rows.push(data); return data; }),
      findFirst: jest.fn().mockResolvedValue(null), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    wikiCollection: { findFirst: jest.fn(async () => ({ id: 'collection' })), update: jest.fn().mockResolvedValue({}) },
    wikiDocument: { findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { rows.push({ ...data, uploadedAt: new Date() }); return data; }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = rows.find((item) => item.id === where.id)!; Object.assign(row, data); return row;
      }) },
    tenant: { findUniqueOrThrow: jest.fn(async () => tenant),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { Object.assign(tenant, data); return tenant; }) },
    $queryRaw: jest.fn(async (sql: TemplateStringsArray, activityId: string, tenantId: string) => {
      if (!sql.join('').includes('FROM crm_activities') || !sql.join('').includes('FOR UPDATE')) throw new Error('Unexpected fixture row lock');
      return activityId === ACTIVITY && tenantId === TENANT ? [{ id: ACTIVITY }] : [];
    }),
    $executeRaw: jest.fn(async (sql: TemplateStringsArray, value?: bigint | string, tenantId?: string) => {
      const text = sql.join('');
      if (text.trim() === "SELECT pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0))") {
        if (value !== undefined || tenantId !== undefined) throw new Error('Unexpected storage lock arguments');
        return 1;
      }
      if (text.includes('pii_assert_activity_files_idle')) {
        if (value !== ACTIVITY) throw new Error('Unexpected activity fence');
        return 1;
      }
      if (!text.includes('UPDATE "tenants"') || !text.includes('"storageUsedBytes" +') || typeof value !== 'bigint' || tenantId !== TENANT) throw new Error('Unexpected quota statement');
      tenant.storageUsedBytes += value;
      return 1;
    }),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (work: (tx: typeof prisma) => Promise<unknown>) => work(prisma));
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const quota = new StorageQuotaService(prisma as unknown as PrismaService, context, { createAlert: jest.fn() } as never);
  const reserve = jest.spyOn(quota, 'checkAndReserve');
  const attachments = new AttachmentsService(prisma as unknown as PrismaService, audit as never, context, quota);
  const activity = new CompaniesService(prisma as unknown as PrismaService, audit as never, context);
  const wiki = new WikiService(prisma as unknown as PrismaService, context, quota);
  // Isolate extraction: U5 must reject before even this existing native boundary.
  // Actual codecs and container identity are tested separately on the corpus.
  const extract = jest.spyOn(wiki as unknown as { extractText: (buffer: Buffer, ext: string) => Promise<string> }, 'extractText')
    .mockResolvedValue('Existing extraction result');
  return { rows, tenant, prisma, audit, reserve, attachments, activity, wiki, extract };
}
type Graph = ReturnType<typeof makeGraph>;
function noEffects(graph: Graph, root: string) {
  expect(graph.rows).toEqual([]); expect(graph.tenant.storageUsedBytes).toBe(100n);
  expect(graph.reserve).not.toHaveBeenCalled(); expect(graph.prisma.$executeRaw).not.toHaveBeenCalled();
  expect(graph.prisma.$transaction).not.toHaveBeenCalled(); expect(graph.prisma.tenant.update).not.toHaveBeenCalled();
  expect(graph.prisma.attachment.create).not.toHaveBeenCalled(); expect(graph.prisma.attachment.findFirst).not.toHaveBeenCalled();
  expect(graph.prisma.crmActivityAttachment.create).not.toHaveBeenCalled(); expect(graph.prisma.wikiDocument.create).not.toHaveBeenCalled();
  expect(graph.prisma.wikiCollection.update).not.toHaveBeenCalled(); expect(graph.extract).not.toHaveBeenCalled();
  expect(graph.audit.recordEvent).not.toHaveBeenCalled(); expect(fs.readdirSync(root)).toEqual([]);
  expect((graph.attachments as unknown as { attachments: unknown[] }).attachments).toEqual([]);
}
const directConsumers = ['attachments', 'activity', 'wiki'] as const;
describe.each(directConsumers)('%s reachable byte admission with real owned FS/quota', (consumer) => {
  let root: string; let graph: Graph; let context: TenantContextService; let mutations: jest.SpyInstance[];
  const previousUploads = process.env.UPLOADS_DIR;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'bug167-byte-')); process.env.UPLOADS_DIR = root;
    context = new TenantContextService(); graph = makeGraph(context);
    mutations = ['mkdirSync', 'writeFileSync', 'renameSync', 'unlinkSync'].map((name) => jest.spyOn(fs, name as 'mkdirSync'));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (previousUploads === undefined) delete process.env.UPLOADS_DIR; else process.env.UPLOADS_DIR = previousUploads;
    const relative = path.relative(os.tmpdir(), root);
    if (path.isAbsolute(relative) || relative.startsWith('..') || !path.basename(root).startsWith('bug167-byte-')) throw new Error('Unowned scratch');
    fs.rmSync(root, { recursive: true, force: true });
  });
  function invoke(upload: Express.Multer.File) {
    return context.run(TENANT, () => consumer === 'attachments'
      ? graph.attachments.uploadBinary(attachmentBody, upload, actor)
      : consumer === 'activity' ? graph.activity.uploadActivityAttachment(COMPANY, ACTIVITY, upload, actor)
      : graph.wiki.uploadDocument('he', upload, actor.displayName));
  }
  const cases = consumer === 'wiki' ? invalidFiles.filter(([, make]) => !/\.(png|jpg)$/.test(make().originalname)) : invalidFiles;
  it.each(cases)('refuses %s before filesystem, quota, extraction and records', async (_name, make) => {
    await expect(invoke(make())).rejects.toBeInstanceOf(BadRequestException);
    noEffects(graph, root); for (const spy of mutations) expect(spy).not.toHaveBeenCalled();
  });
  const positives = consumer === 'wiki' ? genuineFiles.filter(([name]) => /\.(pdf|doc|docx|xlsx|txt|csv|md)$/.test(name)) : genuineFiles;
  it.each(positives)('preserves real corpus %s / %s with exact stored bytes', async (name, mime) => {
    const bytes = fixtureBytes(name); const upload = file(`Договор שלום.${name.split('.').pop()}`, mime, bytes);
    await invoke(upload); expect(graph.rows).toHaveLength(1);
    const row = graph.rows[0]; expect(row.fileName).toBe(upload.originalname); expect(row.fileSize).toBe(bytes.length);
    expect(fs.readFileSync((row.storageKey ?? row.storagePath) as string)).toEqual(bytes);
    expect(graph.tenant.storageUsedBytes).toBe(consumer === 'activity' ? 100n : 100n + BigInt(bytes.length));
  });
});

describe.each(['attachments', 'customer PO'] as const)('%s idempotent controller byte boundary', (consumer) => {
  it.each(invalidFiles)('refuses %s before runner or dispatch', async (_name, make) => {
    const dispatch = jest.fn().mockResolvedValue({ id: 'existing-result' });
    const run = jest.fn(async (_request: unknown, execute: () => Promise<unknown>) => ({ response: await execute(), replayed: false }));
    const invoke = consumer === 'attachments'
      ? () => new AttachmentsController({ uploadBinary: dispatch } as never, { run } as never).uploadBinary(make(), attachmentBody, actor, 'byte-key')
      : () => new CustomerPoImportController({ apply: dispatch } as never).apply(JSON.stringify(poPayload), [make()], actor, 'byte-key', '["original-1"]');
    await expect(invoke()).rejects.toBeInstanceOf(BadRequestException);
    expect(run).not.toHaveBeenCalled(); expect(dispatch).not.toHaveBeenCalled();
  });
  it('preserves valid source and the existing runner identity', async () => {
    const upload = file('הזמנה.PDF', 'application/octet-stream', fixtureBytes('sample.pdf'));
    const dispatch = jest.fn().mockResolvedValue({ id: 'existing-result' });
    const run = jest.fn(async (_request: unknown, execute: () => Promise<unknown>) => ({ response: await execute(), replayed: false }));
    const result = consumer === 'attachments'
      ? await new AttachmentsController({ uploadBinary: dispatch } as never, { run } as never).uploadBinary(upload, attachmentBody, actor, 'byte-key')
      : await new CustomerPoImportController({ apply: dispatch } as never).apply(JSON.stringify(poPayload), [upload], actor, 'byte-key', '["original-1"]');
    expect(result).toEqual({ id: 'existing-result' });
    if (consumer === 'attachments') {
      expect(run).toHaveBeenCalledTimes(1);
      expect(run).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT, userId: actor.id, key: 'byte-key' }), expect.any(Function));
      expect(dispatch.mock.calls[0][1]).toBe(upload);
    } else {
      expect(run).not.toHaveBeenCalled();
      expect(dispatch).toHaveBeenCalledWith(poApply, [{ fileId: 'original-1', file: upload }], actor);
      expect(dispatch.mock.calls[0][1][0].file).toBe(upload);
    }
  });
});

describe('Customer PO direct apply byte admission before draft effects', () => {
  function graph() {
    const salesOrders = { listSalesOrders: jest.fn().mockResolvedValue([]),
      createCustomerPoImportDraft: jest.fn().mockResolvedValue({ order: { id: RFQ, orderNo: 'SO-BYTE', promisedDate: '', status: 'draft' }, replayed: false }) };
    const prisma = { crmCompany: { findFirst: jest.fn().mockResolvedValue({ id: COMPANY, displayName: 'Own customer', managerUserId: actor.id }) } };
    const attachments = { assertCustomerPoSourceStorageReady: jest.fn(), findReadyCustomerPoSourceAttachment: jest.fn().mockResolvedValue(null),
      uploadBinary: jest.fn(async (_body: unknown, upload: Express.Multer.File) => ({
        id: 'attachment', fileName: upload.originalname, mimeType: upload.mimetype, fileSize: upload.size,
      })) };
    // This consumer contract proves byte admission and native dispatch; durable
    // review/recovery behavior is exercised by the customer PO and PG suites.
    const intake = {
      beginApply: jest.fn(async (_kind: unknown, _actor: unknown, _request: unknown, sources: IntakeMultipartSource[]) => {
        const upload = sources[0].file;
        const contentHash = createHash('sha256').update(upload.buffer).digest('hex');
        const reviewedFiles = [{ fileId: 'original-1', fileName: upload.originalname, mimeType: upload.mimetype, fileSize: upload.size, contentHash }];
        const reconciliation: IntakeReconciliation = {
          unmatchedLineIds: ['po-line-1'],
          blockingReasons: [],
          details: {
            customer: { id: COMPANY, name: 'Own customer', managerUserId: actor.id },
            products: [], canonical: null, mismatches: [], relatedEvidence: [],
          },
        };
        return { status: 'applying', lease: {}, preview: {
          id: poPayload.previewId, canonicalEntities: [],
          input: { ...poInput, files: reviewedFiles, normalizedReference: 'po-byte-1', sourceDocumentHash: contentHash },
          files: reviewedFiles, reconciliation,
        } };
      }),
      renewLease: jest.fn().mockResolvedValue(undefined), checkpointCanonical: jest.fn().mockResolvedValue(undefined),
      completeApply: jest.fn().mockResolvedValue({ id: 'existing-result' }),
    };
    return { salesOrders, attachments, intake, service: new CustomerPoImportService(salesOrders as never, prisma as never, attachments as never, intake as never) };
  }
  it.each(invalidFiles)('refuses %s before creating a draft or attaching evidence', async (_name, make) => {
    const fixture = graph(); await expect(fixture.service.apply(poApply, [{ fileId: 'original-1', file: make() }], actor)).rejects.toBeInstanceOf(BadRequestException);
    expect(fixture.intake.beginApply).not.toHaveBeenCalled();
    expect(fixture.salesOrders.createCustomerPoImportDraft).not.toHaveBeenCalled();
    expect(fixture.attachments.assertCustomerPoSourceStorageReady).not.toHaveBeenCalled();
    expect(fixture.attachments.findReadyCustomerPoSourceAttachment).not.toHaveBeenCalled(); expect(fixture.attachments.uploadBinary).not.toHaveBeenCalled();
  });
  it('retains the legitimate draft-only source flow', async () => {
    const fixture = graph(); const upload = file('source.pdf', 'application/pdf', fixtureBytes('sample.pdf'));
    await expect(fixture.service.apply(poApply, [{ fileId: 'original-1', file: upload }], actor))
      .resolves.toEqual({ id: 'existing-result' });
    expect(fixture.salesOrders.createCustomerPoImportDraft).toHaveBeenCalledTimes(1);
    expect(fixture.attachments.uploadBinary.mock.calls[0][1]).toBe(upload);
    expect(fixture.intake.completeApply).toHaveBeenCalledTimes(1);
    expect(fixture.intake.completeApply).toHaveBeenCalledWith({}, actor, expect.objectContaining({
      sourceFiles: [{ fileId: 'original-1', attachmentId: 'attachment' }],
    }), undefined);
  });
});

/** Wiki row removal and quota refund commit together; byte cleanup uses the real filesystem. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import type { StorageQuotaService } from '../storage-quota/storage-quota.service';
import { WikiService } from './wiki.service';

const TENANT = '10000000-0000-4000-8000-000000000001';
function makeService(root: string, sizes: number[]) {
  const docs = new Map(sizes.map(fileSize => {
    const id = randomUUID(), storagePath = path.join(root, id);
    fs.writeFileSync(storagePath, Buffer.alloc(fileSize, 65));
    return [id, { id, tenantId: TENANT, collectionId: 'collection', locale: 'en', storagePath, fileSize, piiErasureOperationId: null }];
  }));
  const originals = [...docs.values()];
  const quota = { storageUsedBytes: 10000n };
  const release = jest.fn();
  const prisma = {
    wikiDocument: {
      findMany: jest.fn(async () => [...docs.values()]),
      findFirst: jest.fn(async ({ where }: { where: { id: string } }) => docs.get(where.id) ?? null),
      delete: jest.fn(async ({ where }: { where: { id: string } }) => { const row = docs.get(where.id); docs.delete(where.id); return row; }),
    },
    wikiCollection: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
    $queryRaw: jest.fn(async (query: TemplateStringsArray | { sql: string; values: unknown[] }) => {
      const sql = 'sql' in query ? query.sql : query.join('?');
      if (sql.includes('FOR UPDATE')) return [...docs.values()].map(row => ({ id: row.id }));
      if (sql.includes('AS identity')) {
        if (sql.includes('FROM attachments') || sql.includes('FROM crm_activity_attachments')) return [];
        if (sql.includes('FROM wiki_documents')) return [...docs.values()].map(row => ({ id: row.id, identity: row.storagePath }));
      }
      throw new Error(`Unexpected fixture query: ${sql}`);
    }),
    $executeRaw: jest.fn(async (query: TemplateStringsArray, ...values: unknown[]) => {
      const sql = query.join('?');
      if (sql.includes('pg_advisory_xact_lock')) return 1;
      if (sql.includes('UPDATE tenants') && sql.includes('GREATEST')) {
        if (values[1] !== TENANT) throw new Error('Wrong tenant quota');
        const next = quota.storageUsedBytes - BigInt(values[0] as bigint);
        quota.storageUsedBytes = next > 0n ? next : 0n; return 1;
      }
      throw new Error(`Unexpected fixture mutation: ${sql}`);
    }),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (work: (tx: typeof prisma) => Promise<unknown>) => {
    const rows = structuredClone([...docs.entries()]), bytes = quota.storageUsedBytes;
    try { return await work(prisma); }
    catch (error) { docs.clear(); for (const [id, row] of rows) docs.set(id, row); quota.storageUsedBytes = bytes; throw error; }
  });
  const context = new TenantContextService();
  const service = new WikiService(prisma as unknown as PrismaService, context, { release } as unknown as StorageQuotaService);
  return { service, release, quota, docs, originals, run: <T>(work: () => T) => context.run(TENANT, work) };
}

describe('Wiki delete releases storage quota (BUG-159)', () => {
  let root: string;
  const previousRoot = process.env.UPLOADS_DIR;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-quota-')); process.env.UPLOADS_DIR = root; });
  afterEach(() => {
    if (previousRoot === undefined) delete process.env.UPLOADS_DIR; else process.env.UPLOADS_DIR = previousRoot;
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('wiki-quota-')) throw new Error('Unowned test directory');
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('deleteLocale atomically releases summed bytes once and removes registered files', async () => {
    const graph = makeService(root, [1000, 2500, 0]);
    expect(await graph.run(() => graph.service.deleteLocale('en'))).toEqual({ ok: true, deletedCount: 3 });
    expect(graph.quota.storageUsedBytes).toBe(6500n);
    expect(graph.docs.size).toBe(0);
    for (const doc of graph.originals) expect(fs.existsSync(doc.storagePath)).toBe(false);
    expect(await graph.run(() => graph.service.deleteLocale('en'))).toEqual({ ok: true, deletedCount: 0 });
    expect(graph.quota.storageUsedBytes).toBe(6500n);
    expect(graph.release).not.toHaveBeenCalled(); // No second, out-of-transaction refund.
  });

  it('deleteDocument refunds only its bytes and a retry cannot refund again', async () => {
    const graph = makeService(root, [4096]), doc = graph.originals[0]!;
    expect(await graph.run(() => graph.service.deleteDocument(doc.id))).toEqual({ ok: true });
    expect(graph.quota.storageUsedBytes).toBe(5904n);
    expect(graph.docs.size).toBe(0); expect(fs.existsSync(doc.storagePath)).toBe(false);
    await expect(graph.run(() => graph.service.deleteDocument(doc.id))).rejects.toThrow('not found');
    expect(graph.quota.storageUsedBytes).toBe(5904n); expect(graph.release).not.toHaveBeenCalled();
  });
});

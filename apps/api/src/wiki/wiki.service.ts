import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { inspectErasureFile, unlinkErasureFile, uniqueErasureStorage } from '../pii-erasure/pii-file-storage';
import type { Prisma, WikiDocument } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { StorageQuotaService } from '../storage-quota/storage-quota.service';
import { assertUploadBytesSafe } from '../common/upload-byte-safety';
import { assertFileTypeAllowed, OFFICE_DOCUMENTS_POLICY } from '../common/upload-safety';

const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50 MB
const ALLOWED_EXTENSIONS = new Set(['.pdf', '.docx', '.xlsx', '.txt', '.md', '.doc', '.csv']);

/** Extensions whose text we can extract inline. Others are stored but marked "unsupported". */
const EXTRACTABLE = new Set(['.pdf', '.docx', '.txt', '.md', '.csv']);
type RemovedBinary = { storagePath: string; size: number; digest: string } | null;

export interface WikiDocumentItem {
  id: string;
  collectionId: string;
  locale: string;
  fileName: string;
  relativePath: string | null;
  fileSize: number;
  mimeType: string;
  processingStatus: string;
  errorMessage: string | null;
  uploadedBy: string;
  uploadedAt: string;
}

@Injectable()
export class WikiService {
  private readonly logger = new Logger(WikiService.name);
  private readonly uploadsDir = path.resolve(
    process.env.UPLOADS_DIR || path.join(process.cwd(), 'uploads'),
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly storageQuota: StorageQuotaService,
  ) {}

  private toItem(d: {
    id: string;
    collectionId: string;
    locale: string;
    fileName: string;
    relativePath: string | null;
    fileSize: number;
    mimeType: string;
    processingStatus: string;
    errorMessage: string | null;
    uploadedBy: string;
    uploadedAt: Date;
  }): WikiDocumentItem {
    return {
      id: d.id,
      collectionId: d.collectionId,
      locale: d.locale,
      fileName: d.fileName,
      relativePath: d.relativePath,
      fileSize: d.fileSize,
      mimeType: d.mimeType,
      processingStatus: d.processingStatus,
      errorMessage: d.errorMessage,
      uploadedBy: d.uploadedBy,
      uploadedAt: d.uploadedAt.toISOString(),
    };
  }

  async listDocuments(locale?: string): Promise<WikiDocumentItem[]> {
    const tenantId = this.tenantContext.getTenantId();
    if (!this.prisma.connectionEnabled) return [];

    const where: Record<string, unknown> = { tenantId, piiErasureOperationId: null };
    if (locale) where['locale'] = locale;

    try {
      const docs = await this.prisma.wikiDocument.findMany({
        where,
        orderBy: { uploadedAt: 'desc' },
      });
      return docs.map((d) => this.toItem(d));
    } catch {
      return [];
    }
  }

  async getLocales(): Promise<Array<{ locale: string; documentCount: number; lastUpdated: string | null; indexedCount: number; pendingCount: number; failedCount: number }>> {
    const tenantId = this.tenantContext.getTenantId();
    if (!this.prisma.connectionEnabled) return [];

    try {
      const docs = await this.prisma.wikiDocument.findMany({
        where: { tenantId, piiErasureOperationId: null },
        select: { locale: true, uploadedAt: true, processingStatus: true },
        orderBy: { uploadedAt: 'desc' },
      });

      const map = new Map<string, { count: number; indexed: number; pending: number; failed: number; lastUpdated: Date }>();
      for (const d of docs) {
        const existing = map.get(d.locale);
        if (!existing) {
          map.set(d.locale, {
            count: 1,
            indexed: d.processingStatus === 'indexed' ? 1 : 0,
            pending: ['pending', 'processing'].includes(d.processingStatus) ? 1 : 0,
            failed: d.processingStatus === 'failed' ? 1 : 0,
            lastUpdated: d.uploadedAt,
          });
        } else {
          existing.count++;
          if (d.processingStatus === 'indexed') existing.indexed++;
          else if (['pending', 'processing'].includes(d.processingStatus)) existing.pending++;
          else if (d.processingStatus === 'failed') existing.failed++;
          if (d.uploadedAt > existing.lastUpdated) existing.lastUpdated = d.uploadedAt;
        }
      }

      return Array.from(map.entries()).map(([locale, data]) => ({
        locale,
        documentCount: data.count,
        indexedCount: data.indexed,
        pendingCount: data.pending,
        failedCount: data.failed,
        lastUpdated: data.lastUpdated.toISOString(),
      }));
    } catch {
      return [];
    }
  }

  /**
   * Register a document record (metadata-only, legacy). Kept for backward
   * compatibility but new uploads should use uploadDocument() with binary.
   */
  async registerDocument(
    input: { locale: string; fileName: string; fileSize: number; mimeType: string; storageKey?: string },
    actorName: string,
  ): Promise<WikiDocumentItem> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException('Document metadata must be an object');
    }
    this.validateMetadata(input.fileName, input.fileSize);
    this.validateOptionalString(input.mimeType, 'MIME type');
    this.validateOptionalString(input.storageKey, 'Storage key');
    const tenantId = this.tenantContext.getTenantId();
    const locale = this.normalizeLocale(input.locale);
    this.uploadDirectory(tenantId, locale);

    await this.storageQuota.checkAndReserve(input.fileSize);
    let doc: WikiDocument;
    try {
      doc = await this.prisma.$transaction(async (tx) => {
        const collectionId = await this.ensureCollection(tenantId, locale, tx);
        return tx.wikiDocument.create({
          data: {
            id: randomUUID(), tenantId, collectionId, locale,
            fileName: input.fileName.trim().slice(0, 255),
            fileSize: input.fileSize,
            mimeType: input.mimeType || 'application/octet-stream',
            storageKey: input.storageKey || null,
            uploadedBy: actorName,
            processingStatus: 'pending',
          },
        });
      });
    } catch (error) {
      await this.storageQuota.release(input.fileSize);
      throw error;
    }

    return this.toItem(doc);
  }

  /**
   * Upload a file binary, store it on disk, extract text, and mark indexed.
   * This is the primary path now — BUG-095 fix.
   */
  async uploadDocument(
    locale: string,
    file: Express.Multer.File,
    actorName: string,
    relativePath?: string,
  ): Promise<WikiDocumentItem> {
    if (!file || typeof file !== 'object' || !Buffer.isBuffer(file.buffer)) {
      throw new BadRequestException('File bytes are required');
    }
    this.validateMetadata(file.originalname, file.size);
    this.validateOptionalString(file.mimetype, 'MIME type');
    this.validateOptionalString(relativePath, 'Relative path');
    const tenantId = this.tenantContext.getTenantId();
    const normLocale = this.normalizeLocale(locale);
    const ext = this.getExt(file.originalname);
    const cleanRelativePath = this.sanitizeRelativePath(relativePath, file.originalname);
    const id = randomUUID();
    const dir = this.uploadDirectory(tenantId, normLocale);
    const safeName = file.originalname.replace(/[^\w.\- ]/g, '_').slice(0, 200);
    const storagePath = path.resolve(dir, `${id}-${safeName}`);
    this.assertChildPath(dir, storagePath);

    assertFileTypeAllowed(file, OFFICE_DOCUMENTS_POLICY);
    await assertUploadBytesSafe(file, MAX_FILE_SIZE);
    await this.storageQuota.checkAndReserve(file.size);
    let ownsNewFile = false;
    let result: { document: WikiDocument; removedBinary: RemovedBinary };
    try {
      fs.mkdirSync(dir, { recursive: true });
      const descriptor = fs.openSync(storagePath, 'wx');
      ownsNewFile = true;
      try {
        fs.writeFileSync(descriptor, file.buffer);
      } finally {
        fs.closeSync(descriptor);
      }

      // Extract before opening the short persistence transaction.
      let status = 'indexed';
      let textContent: string | null = null;
      let errorMessage: string | null = null;
      if (!EXTRACTABLE.has(ext)) {
        status = 'unsupported';
        errorMessage = `Text extraction is not yet implemented for ${ext} files. The file is stored but won't be searchable by content.`;
      } else {
        try {
          textContent = await this.extractText(file.buffer, ext);
          if (!textContent || textContent.trim().length === 0) textContent = '';
        } catch (err) {
          status = 'failed';
          errorMessage = err instanceof Error ? err.message : 'Unknown extraction error';
          this.logger.error(`Text extraction failed for ${file.originalname}: ${errorMessage}`);
        }
      }

      result = await this.prisma.$transaction(async (tx) => {
        const previous = await tx.wikiDocument.findFirst({
          where: { tenantId, locale: normLocale, relativePath: cleanRelativePath },
        });
        if (previous) {
          await tx.$queryRaw`SELECT id FROM wiki_documents WHERE id = ${previous.id}::uuid FOR UPDATE`;
          const current = await tx.wikiDocument.findUnique({ where: { id: previous.id } });
          if (!current || current.piiErasureOperationId) throw new ConflictException('Document erasure pending');
        }
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0))`;
        // A file reference may have waited behind erasure. Never publish a
        // successful document pointing at bytes removed while it was waiting.
        let stored: fs.Stats;
        try { stored = fs.statSync(storagePath); }
        catch { throw new BadRequestException('File missing from storage'); }
        if (!stored.isFile() || stored.size !== file.size) throw new BadRequestException('File changed in storage');
        const collectionId = await this.ensureCollection(tenantId, normLocale, tx);
        await tx.wikiDocument.create({
          data: {
            id, tenantId, collectionId, locale: normLocale,
            fileName: file.originalname.slice(0, 255), relativePath: cleanRelativePath,
            fileSize: file.size, mimeType: file.mimetype || 'application/octet-stream',
            storagePath, uploadedBy: actorName, processingStatus: 'processing',
          },
        });
        const document = await tx.wikiDocument.update({
          where: { id }, data: { processingStatus: status, textContent, errorMessage },
        });
        const removedBinary = previous ? await this.removeLockedDocument(tx, previous) : null;
        return { document, removedBinary };
      });
    } catch (error) {
      if (ownsNewFile) {
        try { fs.unlinkSync(storagePath); } catch (cleanupError) {
          this.logger.error('Failed to remove unpersisted wiki file', cleanupError);
        }
      }
      await this.storageQuota.release(file.size);
      throw error;
    }

    await this.cleanupRemovedBinary(result.removedBinary);
    return this.toItem(result.document);
  }

  private async extractText(buffer: Buffer, ext: string): Promise<string> {
    switch (ext) {
      case '.txt':
      case '.md':
      case '.csv':
        return buffer.toString('utf-8');
      case '.pdf': {
        const { PDFParse } = await import('pdf-parse');
        const parser = new PDFParse({ data: buffer });
        try {
          const result = await parser.getText();
          return result.text || '';
        } finally {
          await parser.destroy();
        }
      }
      case '.docx': {
        const mammoth = await import('mammoth');
        const result = await mammoth.extractRawText({ buffer });
        return result.value || '';
      }
      default:
        return '';
    }
  }

  /** Caller holds document rows before the shared storage fence. */
  private async removeLockedDocument(tx: Prisma.TransactionClient, doc: WikiDocument): Promise<RemovedBinary> {
    if (doc.piiErasureOperationId) throw new ConflictException('Document erasure pending');
    let removedBinary: RemovedBinary = null;
    if (doc.storagePath) {
      const uniqueness = await uniqueErasureStorage(tx, doc.storagePath, Date.now() + 5_000);
      if (uniqueness === 'incomplete' || uniqueness === 'unresolved') throw new ConflictException('Storage identity unavailable');
      // An alias owns the bytes too; removing this metadata must preserve them.
      if (uniqueness === 'unique') {
        const file = inspectErasureFile(doc.storagePath, doc.fileSize, true, MAX_FILE_SIZE);
        if (file.digest !== null) removedBinary = { storagePath: file.absolute, size: doc.fileSize, digest: file.digest };
      }
    }
    await tx.wikiDocument.delete({ where: { id: doc.id } });
    await tx.$executeRaw`UPDATE tenants SET "storageUsedBytes" = GREATEST(0, "storageUsedBytes" - ${BigInt(doc.fileSize)}) WHERE id = ${doc.tenantId}::uuid`;
    return removedBinary;
  }

  private async cleanupRemovedBinary(binary: RemovedBinary) {
    if (!binary) return;
    try {
      await this.prisma.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0))`;
        const deadline = Date.now() + 5_000;
        // Metadata has committed. New references and replaced bytes survive cleanup.
        if (await uniqueErasureStorage(tx, binary.storagePath, deadline, 0) !== 'unique') return;
        unlinkErasureFile(binary.storagePath, binary.size, binary.digest, deadline, MAX_FILE_SIZE);
      });
    } catch { this.logger.warn('Removed Wiki metadata; binary cleanup was preserved for storage recovery'); }
  }

  async deleteDocument(documentId: string): Promise<{ ok: boolean }> {
    const tenantId = this.tenantContext.getTenantId();
    const binary = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM wiki_documents WHERE id = ${documentId}::uuid AND "tenantId" = ${tenantId} FOR UPDATE`;
      const doc = await tx.wikiDocument.findFirst({ where: { id: documentId, tenantId } });
      if (!doc) throw new NotFoundException('Document not found');
      if (doc.piiErasureOperationId) throw new ConflictException('Document erasure pending');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0))`;
      return this.removeLockedDocument(tx, doc);
    });
    await this.cleanupRemovedBinary(binary);
    return { ok: true };
  }

  async deleteLocale(locale: string): Promise<{ ok: boolean; deletedCount: number }> {
    if (typeof locale !== 'string' || !locale.trim()) throw new BadRequestException('Locale is required');
    const tenantId = this.tenantContext.getTenantId(), normLocale = this.normalizeLocale(locale);
    const binaries = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM wiki_documents WHERE "tenantId" = ${tenantId} AND locale = ${normLocale} ORDER BY id FOR UPDATE`;
      const docs = await tx.wikiDocument.findMany({ where: { tenantId, locale: normLocale }, orderBy: { id: 'asc' } });
      // Validate the entire batch before the first disk effect.
      if (docs.some(doc => doc.piiErasureOperationId)) throw new ConflictException('Document erasure pending');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0))`;
      const binaries: RemovedBinary[] = [];
      for (const doc of docs) binaries.push(await this.removeLockedDocument(tx, doc));
      // Do not cascade newly registered documents or recursively remove unregistered files.
      await tx.wikiCollection.deleteMany({ where: { tenantId, locale: normLocale, documents: { none: {} } } });
      return binaries;
    });
    for (const binary of binaries) await this.cleanupRemovedBinary(binary);
    return { ok: true, deletedCount: binaries.length };
  }
  /**
   * Full-text search across wiki document contents (NOT filenames).
   * Returns matching documents with a snippet around the first match.
   */
  async search(query: string, locale?: string): Promise<
    Array<WikiDocumentItem & { snippet: string; matchCount: number }>
  > {
    const tenantId = this.tenantContext.getTenantId();
    if (!query.trim()) {
      // Empty query: return full list without snippets
      const all = await this.listDocuments(locale);
      return all.map((d) => ({ ...d, snippet: '', matchCount: 0 }));
    }

    const q = query.trim();
    const where: Record<string, unknown> = {
      tenantId,
      processingStatus: 'indexed',
      piiErasureOperationId: null,
      textContent: { contains: q, mode: 'insensitive' },
    };
    if (locale) where['locale'] = locale;

    const docs = await this.prisma.wikiDocument.findMany({
      where,
      orderBy: { uploadedAt: 'desc' },
      take: 100,
    });

    const qLower = q.toLowerCase();
    return docs.map((d) => {
      const text = d.textContent ?? '';
      const idx = text.toLowerCase().indexOf(qLower);
      const start = Math.max(0, idx - 80);
      const end = Math.min(text.length, (idx >= 0 ? idx : 0) + q.length + 160);
      const raw = text.slice(start, end).replace(/\s+/g, ' ').trim();
      const snippet =
        (start > 0 ? '…' : '') + raw + (end < text.length ? '…' : '');
      // Count matches (case-insensitive)
      const matchCount = text.toLowerCase().split(qLower).length - 1;
      return { ...this.toItem(d), snippet, matchCount };
    });
  }

  /**
   * Get extracted text content + metadata for viewing in a modal.
   */
  async getDocumentContent(documentId: string): Promise<{
    id: string;
    fileName: string;
    relativePath: string | null;
    mimeType: string;
    locale: string;
    textContent: string | null;
    processingStatus: string;
    errorMessage: string | null;
    fileSize: number;
    hasFile: boolean;
  } | null> {
    const tenantId = this.tenantContext.getTenantId();
    const doc = await this.prisma.wikiDocument.findFirst({
      where: { id: documentId, tenantId, piiErasureOperationId: null },
    });
    if (!doc) return null;
    return {
      id: doc.id,
      fileName: doc.fileName,
      relativePath: doc.relativePath,
      mimeType: doc.mimeType,
      locale: doc.locale,
      textContent: doc.textContent,
      processingStatus: doc.processingStatus,
      errorMessage: doc.errorMessage,
      fileSize: doc.fileSize,
      hasFile: !!doc.storagePath,
    };
  }

  /**
   * Search wiki content for AI agent — returns snippets ranked by match count.
   * Keyword-based (tsvector upgrade is future work). Keep snippet short.
   */
  async searchForAi(
    query: string,
    locale?: string,
    maxResults = 5,
  ): Promise<Array<{ fileName: string; locale: string; snippet: string }>> {
    const tenantId = this.tenantContext.getTenantId();
    if (!query.trim()) return [];

    const q = query.trim();
    const where: Record<string, unknown> = {
      tenantId,
      processingStatus: 'indexed',
      piiErasureOperationId: null,
      textContent: { contains: q, mode: 'insensitive' },
    };
    if (locale) where['locale'] = locale;

    const docs = await this.prisma.wikiDocument.findMany({
      where,
      select: { fileName: true, locale: true, textContent: true },
      take: maxResults,
    });

    return docs.map((d) => {
      const text = d.textContent ?? '';
      const idx = text.toLowerCase().indexOf(q.toLowerCase());
      const start = Math.max(0, idx - 150);
      const end = Math.min(text.length, (idx >= 0 ? idx : 0) + 450);
      const snippet = (start > 0 ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '');
      return { fileName: d.fileName, locale: d.locale, snippet };
    });
  }

  /**
   * Download the stored binary for a document. Returns null if missing.
   */
  async getDocumentFile(documentId: string): Promise<{ buffer: Buffer; fileName: string; mimeType: string } | null> {
    const tenantId = this.tenantContext.getTenantId();
    const doc = await this.prisma.wikiDocument.findFirst({
      where: { id: documentId, tenantId, piiErasureOperationId: null },
    });
    if (!doc || !doc.storagePath) return null;
    if (!fs.existsSync(doc.storagePath)) return null;

    const buffer = fs.readFileSync(doc.storagePath);
    return { buffer, fileName: doc.fileName, mimeType: doc.mimeType };
  }

  private getExt(fileName: string): string {
    return fileName.toLowerCase().slice(fileName.lastIndexOf('.'));
  }

  /**
   * Normalize a relative path: remove leading ./, strip ../, collapse slashes,
   * ensure it's not absolute. Falls back to fileName if empty or unsafe.
   */
  private sanitizeRelativePath(raw: string | undefined, fileName: string): string {
    if (!raw || !raw.trim()) return fileName;
    let p = raw.trim().replace(/\\/g, '/');
    // Remove leading slashes / drive letters
    p = p.replace(/^([a-zA-Z]:)?\/+/, '');
    // Collapse multiple slashes
    p = p.replace(/\/+/g, '/');
    // Remove any .. segments (no escaping out of wiki root)
    const segments = p.split('/').filter((s) => s && s !== '.' && s !== '..');
    if (segments.length === 0) return fileName;
    const joined = segments.join('/').slice(0, 1000);
    return joined;
  }

  private validateMetadata(fileName: string, fileSize: number): void {
    if (typeof fileName !== 'string' || !fileName.trim()) {
      throw new BadRequestException('File name is required');
    }
    if (typeof fileSize !== 'number' || !Number.isSafeInteger(fileSize) || fileSize <= 0) {
      throw new BadRequestException('File size must be a positive integer');
    }
    if (fileSize > MAX_FILE_SIZE) {
      throw new BadRequestException(`File too large. Max: ${MAX_FILE_SIZE / 1024 / 1024}MB`);
    }
    const ext = this.getExt(fileName);
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      throw new BadRequestException(
        `Unsupported file type: ${ext}. Allowed: ${Array.from(ALLOWED_EXTENSIONS).join(', ')}`,
      );
    }
  }

  private validateOptionalString(value: unknown, field: string): void {
    if (value != null && typeof value !== 'string') {
      throw new BadRequestException(`${field} must be a string`);
    }
  }

  private normalizeLocale(value: unknown): string {
    this.validateOptionalString(value, 'Locale');
    const locale = (value as string | null | undefined)?.trim().toLowerCase() || 'en';
    if (locale === '.' || locale === '..' || /[\/\\:\x00-\x1f\x7f]/.test(locale)) {
      throw new BadRequestException('Locale must be a safe directory name');
    }
    return locale;
  }

  private assertChildPath(parent: string, target: string): void {
    const relative = path.relative(parent, target);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new BadRequestException('Wiki path must stay inside its storage directory');
    }
  }

  private uploadDirectory(tenantId: string, locale: string): string {
    const wikiRoot = path.resolve(this.uploadsDir, 'wiki');
    const tenantRoot = path.resolve(wikiRoot, tenantId);
    this.assertChildPath(wikiRoot, tenantRoot);
    const directory = path.resolve(tenantRoot, locale);
    this.assertChildPath(tenantRoot, directory);
    return directory;
  }

  private async ensureCollection(
    tenantId: string,
    locale: string,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<string> {
    const existing = await client.wikiCollection.findFirst({
      where: { tenantId, locale },
    });
    if (existing) {
      await client.wikiCollection.update({
        where: { id: existing.id },
        data: { updatedAt: new Date() },
      });
      return existing.id;
    }
    const id = randomUUID();
    await client.wikiCollection.create({
      data: { id, tenantId, locale },
    });
    return id;
  }
}

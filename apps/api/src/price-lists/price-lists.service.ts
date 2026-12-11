import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { TenantContextService } from '../common/tenant-context.service';
import { groupTierRows, readTierCells, readTierValidity } from './price-list-tiers';
import { readSupplierPriceSchedule, type SupplierPriceSchedule } from '../procurement/supplier-price-tiers';
import { parseMoney } from '../common/money';
import { paginateArray } from '../common/pagination';
import { ProductsService } from '../products/products.service';
import type {
  ColumnMapping,
  CreateAndMatchUnmatchedItemBody,
  DurablePriceListArtifact,
  LegacyUnmatchedItem,
  LinePriceItem,
  MatchUnmatchedItemBody,
  ParseResult,
  ParsedPriceRow,
  PaginatedUnmatchedItems,
  PriceListImportRecord,
  UnmatchedItem,
} from './price-lists.types';
import {
  assertPriceListImportArtifactPath,
  cleanupPriceListImportArtifact,
  readPriceListImportArtifact,
} from './price-list-import.storage';
import {
  admitPriceListFile,
  admitPriceListMapping,
  PriceListImportAdmissionError,
} from './price-list-import.admission';

const MATCH_BATCH_SIZE = 1_000;
const IMPORT_LEASE_MS = 2 * 60_000;
const IMPORT_MAX_ATTEMPTS = 3;

interface ClaimedPriceListImport {
  id: string;
  tenantId: string;
  supplierCompanyId: string;
  supplierName: string;
  fileName: string;
  processedRows: number;
  matchedRows: number;
  unmatchedRows: number;
  artifactPath: string;
  artifactSha256: string | null;
  columnMappingJson: unknown;
  actorUserId: string | null;
  actorLogin: string | null;
  completionAuditEventId: string;
  attemptCount: number;
  startedAt: Date | null;
  leaseToken: string;
}

interface MatchedPriceRow {
  linkId: string;
  row: ParsedPriceRow;
}

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let offset = 0; offset < items.length; offset += size) {
    result.push(items.slice(offset, offset + size));
  }
  return result;
}

function renderTabularCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== 'object') return '';

  const cell = value as { text?: unknown; richText?: unknown };
  if (typeof cell.text === 'string') return cell.text;
  if (Array.isArray(cell.richText)) {
    return cell.richText
      .map((part: unknown): string => {
        if (typeof part !== 'object' || part === null) return '';
        const fragment = part as { text?: unknown };
        return typeof fragment.text === 'string' ? fragment.text : '';
      })
      .join('');
  }
  return '';
}

@Injectable()
export class PriceListsService implements OnModuleInit {
  private readonly logger = new Logger(PriceListsService.name);
  private imports: PriceListImportRecord[] = [];
  private profiles = new Map<string, ColumnMapping>();
  private unmatchedByImport = new Map<string, UnmatchedItem[]>();
  private cachedTenantId: string | null = null;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    private readonly tenantContext: TenantContextService,
    private readonly productsService: ProductsService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    await this.loadFromPrisma();
  }

  private async ensureCache(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const tid = this.tenantContext.getTenantId();
    if (tid !== this.cachedTenantId) {
      await this.loadFromPrisma();
      this.cachedTenantId = tid;
    }
  }

  async getLinePrices(
    supplierCompanyId: string | undefined,
    productIds: string[],
    includeTiers = false,
  ): Promise<LinePriceItem[]> {
    if (!productIds.length) {
      return [];
    }

    if (!this.prismaService.connectionEnabled) {
      return [];
    }

    const now = new Date();
    const where: Record<string, unknown> = {
      productId: { in: productIds },
      AND: [
        { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: now } }] },
        { OR: [{ effectiveUntil: null }, { effectiveUntil: { gte: now } }] },
      ],
    };

    if (supplierCompanyId) {
      where['supplierCompanyId'] = supplierCompanyId;
    }

    where['supplierCompany'] = { tenantId: this.tenantContext.getTenantId() };
    where['product'] = { tenantId: this.tenantContext.getTenantId() };

    const links = await this.prismaService.catalogSupplierProductLink.findMany({
      where,
      select: {
        productId: true, supplierCompanyId: true, priceSchedule: includeTiers,
        lastKnownPrice: true,
        lastPriceCurrencyCode: true,
        effectiveFrom: true,
        effectiveUntil: true,
      },
    });

    return links.map((link) => ({
      productId: link.productId, supplierCompanyId: link.supplierCompanyId,
      ...(includeTiers && { priceSchedule: link.priceSchedule ? readSupplierPriceSchedule(link.priceSchedule) : null }),
      lastKnownPrice:
        link.lastKnownPrice != null ? link.lastKnownPrice.toFixed(2) : null,
      lastPriceCurrencyCode: link.lastPriceCurrencyCode ?? null,
      effectiveFrom: link.effectiveFrom?.toISOString() ?? null,
      effectiveUntil: link.effectiveUntil?.toISOString() ?? null,
    }));
  }

  async getImportHistory(
    supplierCompanyId: string,
  ): Promise<PriceListImportRecord[]> {
    await this.ensureCache();
    if (this.prismaService.connectionEnabled) {
      const rows = await this.prismaService.priceListImport.findMany({
        where: {
          supplierCompanyId,
          tenantId: this.tenantContext.getTenantId(),
        },
        orderBy: { importedAt: 'desc' },
        take: 50,
      });

      return rows.map((row) => this.toImportRecord(row));
    }

    return this.imports.filter(
      (i) => i.supplierCompanyId === supplierCompanyId,
    );
  }

  async getSupplierProfile(
    supplierCompanyId: string,
  ): Promise<ColumnMapping | null> {
    await this.ensureCache();
    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      const profile =
        await this.prismaService.supplierPriceListProfile.findFirst({
          where: { supplierCompanyId, tenantId },
        });

      return profile
        ? (profile.columnMappingJson as unknown as ColumnMapping)
        : null;
    }

    return this.profiles.get(supplierCompanyId) ?? null;
  }

  async saveSupplierProfile(
    supplierCompanyId: string,
    mapping: ColumnMapping,
  ): Promise<void> {
    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      const existing =
        await this.prismaService.supplierPriceListProfile.findFirst({
          where: { supplierCompanyId, tenantId },
        });

      if (existing) {
        await this.prismaService.supplierPriceListProfile.update({
          where: { id: existing.id },
          data: {
            columnMappingJson: mapping as object,
            lastUpdatedAt: new Date(),
          },
        });
      } else {
        await this.prismaService.supplierPriceListProfile.create({
          data: {
            id: randomUUID(),
            tenantId,
            supplierCompanyId,
            columnMappingJson: mapping as object,
            lastUpdatedAt: new Date(),
          },
        });
      }
    }

    this.profiles.set(supplierCompanyId, mapping);
  }

  async enqueuePriceListImport(
    supplierCompanyId: string,
    supplierName: string,
    artifact: DurablePriceListArtifact,
    mapping: ColumnMapping,
    actor: AuthUser,
  ): Promise<PriceListImportRecord> {
    if (!this.prismaService.connectionEnabled) {
      throw new ServiceUnavailableException(
        'Durable price-list import requires PostgreSQL',
      );
    }

    this.assertArtifactPath(artifact.path);
    let admittedBuffer: Buffer;
    try {
      admitPriceListMapping(mapping);
      admittedBuffer = await this.readArtifact(artifact.path);
      await admitPriceListFile(admittedBuffer, artifact.originalname);
    } catch (error) {
      await cleanupPriceListImportArtifact({ path: artifact.path }).catch(
        () => undefined,
      );
      throw error;
    }
    const tenantId = this.tenantContext.getTenantId();
    const importId = randomUUID();
    const completionAuditEventId = randomUUID();
    const queuedAuditEventId = randomUUID();
    const artifactSha256 = createHash('sha256')
      .update(admittedBuffer)
      .digest('hex');
    const now = new Date();
    let queuedAudit: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;

    try {
      await this.prismaService.$transaction(async (tx) => {
        await this.assertSupplierInTenant(tx, supplierCompanyId, tenantId);
        await tx.priceListImport.create({
          data: {
            id: importId,
            tenantId,
            supplierCompanyId,
            supplierName,
            fileName: artifact.originalname,
            status: 'queued',
            columnMappingJson: mapping as object,
            artifactPath: resolve(artifact.path),
            artifactSize: artifact.size,
            artifactSha256,
            actorUserId: actor.id,
            actorLogin: actor.login,
            completionAuditEventId,
          },
        });
        queuedAudit = await this.auditService.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: 'price_list.import_queued',
            entityType: 'price_list_import',
            entityId: importId,
            entityLabel: artifact.originalname,
            detail: {
              supplierCompanyId,
              supplierName,
              artifactSize: artifact.size,
              artifactSha256,
            },
          },
          queuedAuditEventId,
          tx,
        );
      });
    } catch (error) {
      await cleanupPriceListImportArtifact({ path: artifact.path }).catch(
        () => undefined,
      );
      throw error;
    }

    if (queuedAudit) this.auditService.rememberEvent(queuedAudit);
    const record: PriceListImportRecord = {
      id: importId,
      supplierCompanyId,
      supplierName,
      importedAt: now.toISOString(),
      fileName: artifact.originalname,
      status: 'queued',
      totalRows: 0,
      processedRows: 0,
      progressPercent: 0,
      matchedRows: 0,
      unmatchedRows: 0,
      errorRows: 0,
      attemptCount: 0,
      startedAt: null,
      completedAt: null,
      failureMessage: null,
    };
    this.imports.unshift(record);
    return record;
  }

  async getImportStatus(importId: string): Promise<PriceListImportRecord> {
    if (this.prismaService.connectionEnabled) {
      const row = await this.prismaService.priceListImport.findFirst({
        where: { id: importId, tenantId: this.tenantContext.getTenantId() },
      });
      if (!row) throw new NotFoundException('Import not found');
      return this.toImportRecord(row);
    }

    const record = this.imports.find((candidate) => candidate.id === importId);
    if (!record) throw new NotFoundException('Import not found');
    return record;
  }

  async processNextImportJob(): Promise<boolean> {
    if (!this.prismaService.connectionEnabled) return false;
    await this.cleanupCompletedImportArtifacts();

    const now = new Date();
    const candidate = await this.prismaService.priceListImport.findFirst({
      where: {
        artifactPath: { not: null },
        OR: [
          { status: 'queued' },
          { status: 'processing', leaseUntil: { lt: now } },
        ],
      },
      orderBy: [{ importedAt: 'asc' }, { id: 'asc' }],
    });
    if (!candidate?.artifactPath || !candidate.completionAuditEventId) {
      return false;
    }

    const leaseToken = randomUUID();
    const leaseUntil = new Date(Date.now() + IMPORT_LEASE_MS);
    const claimed = await this.prismaService.priceListImport.updateMany({
      where: {
        id: candidate.id,
        tenantId: candidate.tenantId,
        artifactPath: candidate.artifactPath,
        OR: [
          { status: 'queued' },
          { status: 'processing', leaseUntil: { lt: now } },
        ],
      },
      data: {
        status: 'processing',
        leaseToken,
        leaseUntil,
        attemptCount: { increment: 1 },
        startedAt: candidate.startedAt ?? now,
        failureMessage: null,
      },
    });
    if (claimed.count !== 1) return false;

    const job: ClaimedPriceListImport = {
      id: candidate.id,
      tenantId: candidate.tenantId,
      supplierCompanyId: candidate.supplierCompanyId,
      supplierName: candidate.supplierName,
      fileName: candidate.fileName,
      processedRows: candidate.processedRows,
      matchedRows: candidate.matchedRows ?? 0,
      unmatchedRows: candidate.unmatchedRows ?? 0,
      artifactPath: candidate.artifactPath,
      artifactSha256: candidate.artifactSha256,
      columnMappingJson: candidate.columnMappingJson,
      actorUserId: candidate.actorUserId,
      actorLogin: candidate.actorLogin,
      completionAuditEventId: candidate.completionAuditEventId,
      attemptCount: candidate.attemptCount + 1,
      startedAt: candidate.startedAt,
      leaseToken,
    };

    try {
      await this.tenantContext.run(job.tenantId, () =>
        this.processClaimedImportJob(job),
      );
    } catch (error) {
      await this.handleImportJobFailure(job, error);
    }
    return true;
  }

  private async processClaimedImportJob(
    job: ClaimedPriceListImport,
  ): Promise<void> {
    this.assertArtifactPath(job.artifactPath);
    const mapping = admitPriceListMapping(job.columnMappingJson);
    const fileBuffer = await this.readArtifact(job.artifactPath);
    if (job.artifactSha256) {
      const actualSha256 = createHash('sha256')
        .update(fileBuffer)
        .digest('hex');
      if (actualSha256 !== job.artifactSha256) {
        throw new Error('Price-list import artifact checksum mismatch');
      }
    }

    await admitPriceListFile(fileBuffer, job.fileName);
    const parseResult = await this.parseFile(fileBuffer, job.fileName, mapping);
    if (job.processedRows > parseResult.validRows.length) {
      throw new Error(
        'Price-list import progress exceeds the parsed row count',
      );
    }

    const prepared = await this.prismaService.priceListImport.updateMany({
      where: {
        id: job.id,
        tenantId: job.tenantId,
        status: 'processing',
        leaseToken: job.leaseToken,
      },
      data: {
        totalRows: parseResult.totalRows,
        errorRows: parseResult.errorRows.length,
        errorsJson: parseResult.errorRows as unknown as object,
        leaseUntil: new Date(Date.now() + IMPORT_LEASE_MS),
      },
    });
    if (prepared.count !== 1)
      throw new Error('Price-list import lease was lost');

    let matchedRows = job.matchedRows;
    let unmatchedRows = job.unmatchedRows;
    for (
      let offset = job.processedRows;
      offset < parseResult.validRows.length;
      offset += MATCH_BATCH_SIZE
    ) {
      const batch = parseResult.validRows.slice(
        offset,
        offset + MATCH_BATCH_SIZE,
      );
      await this.prismaService.$transaction(
        async (tx) => {
          const matched = await this.matchParsedRowsInBatches(
            tx,
            job.supplierCompanyId,
            job.id,
            batch,
            'staged',
          );
          const advanced = await tx.priceListImport.updateMany({
            where: {
              id: job.id,
              tenantId: job.tenantId,
              status: 'processing',
              leaseToken: job.leaseToken,
              processedRows: offset,
            },
            data: {
              processedRows: { increment: batch.length },
              matchedRows: { increment: matched.matchedRows },
              unmatchedRows: { increment: matched.unmatchedRows },
              leaseUntil: new Date(Date.now() + IMPORT_LEASE_MS),
            },
          });
          if (advanced.count !== 1) {
            throw new Error('Price-list import progress fence was lost');
          }
          matchedRows += matched.matchedRows;
          unmatchedRows += matched.unmatchedRows;
        },
        { timeout: 30_000 },
      );
    }

    let completedAudit: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;
    await this.prismaService.$transaction(async (tx) => {
      const stagedPriceCount = await tx.priceListImportStagedPrice.count({
        where: {
          importId: job.id,
          tenantId: job.tenantId,
          supplierCompanyId: job.supplierCompanyId,
        },
      });
      const finalized = await tx.priceListImport.updateMany({
        where: {
          id: job.id,
          tenantId: job.tenantId,
          status: 'processing',
          leaseToken: job.leaseToken,
          processedRows: parseResult.validRows.length,
        },
        data: {
          status: 'active',
          leaseToken: null,
          leaseUntil: null,
          completedAt: new Date(),
          failureMessage: null,
        },
      });
      if (finalized.count !== 1) {
        throw new Error('Price-list import finalization fence was lost');
      }
      await this.promoteStagedPrices(
        tx,
        job.id,
        job.supplierCompanyId,
        job.tenantId,
        stagedPriceCount,
      );
      await tx.supplierPriceListProfile.upsert({
        where: { supplierCompanyId: job.supplierCompanyId },
        update: {
          columnMappingJson: mapping as object,
          lastUpdatedAt: new Date(),
        },
        create: {
          id: randomUUID(),
          tenantId: job.tenantId,
          supplierCompanyId: job.supplierCompanyId,
          columnMappingJson: mapping as object,
          lastUpdatedAt: new Date(),
        },
      });
      completedAudit = await this.auditService.recordEventDurably(
        {
          actorUserId: job.actorUserId,
          actorLogin: job.actorLogin,
          action: 'price_list.imported',
          entityType: 'price_list_import',
          entityId: job.id,
          entityLabel: job.fileName,
          detail: {
            supplierCompanyId: job.supplierCompanyId,
            supplierName: job.supplierName,
            totalRows: parseResult.totalRows,
            matchedRows,
            unmatchedRows,
            errorRows: parseResult.errorRows.length,
          },
        },
        job.completionAuditEventId,
        tx,
      );
      await tx.priceListImport.updateMany({
        where: {
          supplierCompanyId: job.supplierCompanyId,
          tenantId: job.tenantId,
          id: { not: job.id },
          status: 'active',
        },
        data: { status: 'stale' },
      });
      await tx.priceListImportStagedPrice.deleteMany({
        where: { importId: job.id, tenantId: job.tenantId },
      });
    });
    if (completedAudit) this.auditService.rememberEvent(completedAudit);
  }

  private async handleImportJobFailure(
    job: ClaimedPriceListImport,
    error: unknown,
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    this.logger.error(`Price-list import ${job.id} failed: ${message}`);
    const terminal =
      error instanceof PriceListImportAdmissionError ||
      job.attemptCount >= IMPORT_MAX_ATTEMPTS;
    let failureAudit: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;

    await this.tenantContext.run(job.tenantId, async () => {
      await this.prismaService.$transaction(async (tx) => {
        if (terminal) {
          failureAudit = await this.auditService.recordEventDurably(
            {
              actorUserId: job.actorUserId,
              actorLogin: job.actorLogin,
              action: 'price_list.import_failed',
              entityType: 'price_list_import',
              entityId: job.id,
              entityLabel: job.fileName,
              detail: {
                failureMessage: message,
                attemptCount: job.attemptCount,
              },
            },
            job.completionAuditEventId,
            tx,
          );
          await tx.priceListImportStagedPrice.deleteMany({
            where: { importId: job.id, tenantId: job.tenantId },
          });
          await tx.priceListUnmatchedItem.deleteMany({
            where: { importId: job.id, tenantId: job.tenantId },
          });
        }
        const released = await tx.priceListImport.updateMany({
          where: {
            id: job.id,
            tenantId: job.tenantId,
            status: 'processing',
            leaseToken: job.leaseToken,
          },
          data: {
            status: terminal ? 'failed' : 'queued',
            leaseToken: null,
            leaseUntil: null,
            failureMessage: message,
            ...(terminal ? { completedAt: new Date() } : {}),
          },
        });
        if (released.count !== 1) {
          throw new Error('Price-list import failure fence was lost');
        }
      });
    });
    if (failureAudit) this.auditService.rememberEvent(failureAudit);
    if (error instanceof PriceListImportAdmissionError) {
      await this.cleanupImportArtifact(job.id, job.tenantId, job.artifactPath);
    }
  }

  private async cleanupCompletedImportArtifacts(): Promise<void> {
    const completed = await this.prismaService.priceListImport.findMany({
      where: {
        artifactPath: { not: null },
        status: { in: ['archived', 'failed'] },
      },
      select: { id: true, tenantId: true, artifactPath: true },
      take: 20,
    });
    for (const row of completed) {
      if (!row.artifactPath) continue;
      await this.cleanupImportArtifact(row.id, row.tenantId, row.artifactPath);
    }
  }

  private async cleanupImportArtifact(
    importId: string,
    tenantId: string,
    artifactPath: string,
  ): Promise<void> {
    try {
      this.assertArtifactPath(artifactPath);
      await cleanupPriceListImportArtifact({ path: artifactPath });
      await this.prismaService.priceListImport.updateMany({
        where: { id: importId, tenantId, artifactPath },
        data: {
          artifactPath: null,
          artifactSize: null,
          artifactSha256: null,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Could not clean price-list artifact for ${importId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async readArtifact(artifactPath: string): Promise<Buffer> {
    return readPriceListImportArtifact(artifactPath);
  }

  private assertArtifactPath(artifactPath: string): void {
    assertPriceListImportArtifactPath(artifactPath);
  }

  async parseFile(
    fileBuffer: Buffer,
    fileName: string,
    mapping: ColumnMapping,
  ): Promise<ParseResult> {
    admitPriceListMapping(mapping);
    const records = await admitPriceListFile(fileBuffer, fileName);
    if (records) {
      return this.parseTabularRows(
        records.length,
        (rowNumber, columnNumber) =>
          records[rowNumber - 1]?.[columnNumber - 1] ?? '',
        mapping,
      );
    }

    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(
        fileBuffer.buffer.slice(
          fileBuffer.byteOffset,
          fileBuffer.byteOffset + fileBuffer.byteLength,
        ) as ArrayBuffer,
      );
    } catch {
      throw new PriceListImportAdmissionError(
        'XLSX workbook cannot be parsed safely',
      );
    }
    const worksheet = workbook.worksheets[0];
    if (!worksheet) return { totalRows: 0, validRows: [], errorRows: [] };

    return this.parseTabularRows(
      worksheet.rowCount,
      (rowNumber, columnNumber) => {
        const value = worksheet.getRow(rowNumber).getCell(columnNumber).value;
        if (value && typeof value === 'object' && 'result' in value) {
          return (value as { result: unknown }).result;
        }
        return value;
      },
      mapping,
    );
  }

  private parseTabularRows(
    rowCount: number,
    getRawCell: (rowNumber: number, columnNumber: number) => unknown,
    mapping: ColumnMapping,
  ): ParseResult {
    const validRows: ParsedPriceRow[] = [];
    const errorRows: Array<{ rowNumber: number; errors: string[] }> = [];
    let totalRows = 0;
    const rejectedCodes = new Set<string>();

    const colIndex = (col: string | null): number | null => {
      if (!col) return null;
      const upper = col.trim().toUpperCase();
      if (/^\d+$/.test(upper)) return parseInt(upper, 10);
      let index = 0;
      for (let i = 0; i < upper.length; i++) {
        index = index * 26 + (upper.charCodeAt(i) - 64);
      }
      return index;
    };

    const supplierCodeCol = colIndex(mapping.supplierCode);
    const productNameCol = colIndex(mapping.productName);
    const unitPriceCol = colIndex(mapping.unitPrice);
    // currencyCode can be a column letter (A-Z) or a fixed currency code (USD, EUR, etc.)
    const isColumnRef =
      mapping.currencyCode && /^[A-Z]{1,2}$/i.test(mapping.currencyCode);
    const currencyCol = isColumnRef ? colIndex(mapping.currencyCode) : null;
    const fixedCurrency =
      !isColumnRef && mapping.currencyCode ? mapping.currencyCode : '';
    const moqCol = colIndex(mapping.moq);
    const leadTimeCol = colIndex(mapping.leadTimeDays);
    const effectiveFromCol = colIndex(mapping.effectiveFromCol);
    const effectiveUntilCol = colIndex(mapping.effectiveUntilCol);

    const getCellValue = (rowNumber: number, colIdx: number | null): string => {
      if (!colIdx) return '';
      return renderTabularCell(getRawCell(rowNumber, colIdx));
    };

    for (
      let rowNumber = mapping.dataStartRow;
      rowNumber <= rowCount;
      rowNumber += 1
    ) {
      const rawSupplierCode = getCellValue(rowNumber, supplierCodeCol).trim();
      const rawProductName = getCellValue(rowNumber, productNameCol).trim();
      const rawUnitPrice = getCellValue(rowNumber, unitPriceCol).trim();
      const rawCurrency = currencyCol
        ? getCellValue(rowNumber, currencyCol).trim()
        : fixedCurrency;

      if (!rawSupplierCode && !rawProductName && !rawUnitPrice) continue;

      totalRows++;
      const errors: string[] = [];

      if (!rawSupplierCode) errors.push('supplierCode is empty');
      if (!rawProductName && mapping.priceTiers?.layout !== 'rows') errors.push('productName is empty');

      // BUG-153: locale-aware parse — the old replace(',', '.') turned a grouped
      // "1,234.56" into "1.234.56" → 1.234. parseMoney resolves grouping vs decimal.
      let priceSchedule: SupplierPriceSchedule | undefined;
      if (mapping.priceTiers) {
        try {
          priceSchedule = readTierCells(mapping.priceTiers, col => getCellValue(rowNumber, colIndex(col)));
        } catch (error) {
          errors.push(error instanceof Error ? error.message : 'Invalid supplier tier');
        }
      }
      const unitPrice = priceSchedule ? Number(priceSchedule.tiers[0]!.unitPrice) : parseMoney(rawUnitPrice);
      if (isNaN(unitPrice) || unitPrice <= 0)
        errors.push('unitPrice must be > 0');

      const row_data: ParsedPriceRow = {
        rowNumber,
        ...(priceSchedule && { priceSchedule }),
        supplierCode: rawSupplierCode,
        productName: rawProductName,
        unitPrice,
        currencyCode: rawCurrency || 'USD',
        validationErrors: [],
      };

      if (moqCol) {
        const moqVal = parseFloat(
          getCellValue(rowNumber, moqCol).replace(',', '.'),
        );
        if (!isNaN(moqVal) && moqVal > 0) row_data.moq = moqVal;
      }

      if (leadTimeCol) {
        const ltVal = parseInt(getCellValue(rowNumber, leadTimeCol), 10);
        if (!isNaN(ltVal) && ltVal > 0) row_data.leadTimeDays = ltVal;
      }

      for (const [field, column] of [['effectiveFrom', effectiveFromCol], ['effectiveUntil', effectiveUntilCol]] as const) {
        if (!column) continue;
        const value = getRawCell(rowNumber, column);
        if (mapping.priceTiers) {
          try {
            row_data[field] = readTierValidity(value, value instanceof Date ? '' : renderTabularCell(value), field === 'effectiveUntil');
          } catch (error) {
            errors.push(field + ': ' + (error instanceof Error ? error.message : 'Invalid supplier price validity'));
          }
        } else {
          const text = getCellValue(rowNumber, column).trim();
          const parsed = value instanceof Date ? value : new Date(text);
          if (text && Number.isFinite(parsed.getTime())) row_data[field] = parsed;
        }
      }
      if (mapping.priceTiers && row_data.effectiveFrom && row_data.effectiveUntil && row_data.effectiveFrom > row_data.effectiveUntil) {
        errors.push('Supplier price validity ends before it starts');
      }
      if (errors.length > 0) {
        rejectedCodes.add(rawSupplierCode);
        errorRows.push({ rowNumber, errors });
        continue;
      }

      validRows.push(row_data);
    }

    const result = { totalRows, validRows, errorRows };
    return mapping.priceTiers ? groupTierRows(result, rejectedCodes) : result;
  }

  async importPriceList(
    supplierCompanyId: string,
    supplierName: string,
    fileBuffer: Buffer,
    fileName: string,
    mapping: ColumnMapping,
    actor: AuthUser,
  ): Promise<PriceListImportRecord> {
    admitPriceListMapping(mapping);
    await admitPriceListFile(fileBuffer, fileName);
    const importId = randomUUID();
    const now = new Date();

    const baseRecord: PriceListImportRecord = {
      id: importId,
      supplierCompanyId,
      supplierName,
      importedAt: now.toISOString(),
      fileName,
      status: 'processing',
      totalRows: 0,
      processedRows: 0,
      progressPercent: 0,
      matchedRows: 0,
      unmatchedRows: 0,
      errorRows: 0,
      attemptCount: 1,
      startedAt: now.toISOString(),
      completedAt: null,
      failureMessage: null,
    };

    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      await this.assertSupplierInTenant(
        this.prismaService,
        supplierCompanyId,
        tenantId,
      );
      await this.prismaService.priceListImport.create({
        data: {
          id: importId,
          tenantId,
          supplierCompanyId,
          supplierName,
          fileName,
          status: 'processing',
          columnMappingJson: mapping as object,
          attemptCount: 1,
          startedAt: now,
        },
      });
    }

    this.imports.unshift(baseRecord);

    let parseResult: ParseResult;
    try {
      parseResult = await this.parseFile(fileBuffer, fileName, mapping);
    } catch (err) {
      this.logger.error(
        `Failed to parse ${fileName}: ${(err as Error).message}`,
      );
      await this.markImportFailed(importId, baseRecord, (err as Error).message);
      throw new BadRequestException(
        `Не удалось прочитать файл "${fileName}". Проверьте формат (xlsx/csv). Ошибка: ${(err as Error).message}`,
      );
    }
    let matchedRows: number;
    let unmatchedRows: number;
    let inMemoryUnmatchedItems: UnmatchedItem[] = [];
    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      try {
        ({ matchedRows, unmatchedRows } = await this.prismaService.$transaction(
          async (tx) => {
            const matched = await this.matchParsedRowsInBatches(
              tx,
              supplierCompanyId,
              importId,
              parseResult.validRows,
            );
            await this.syncLegacyUnmatchedJson(tx, tenantId, importId);
            const finalized = await tx.priceListImport.updateMany({
              where: { id: importId, tenantId, status: 'processing' },
              data: {
                status: 'active',
                totalRows: parseResult.totalRows,
                processedRows: parseResult.validRows.length,
                matchedRows: matched.matchedRows,
                unmatchedRows: matched.unmatchedRows,
                errorRows: parseResult.errorRows.length,
                errorsJson: parseResult.errorRows as unknown as object,
                completedAt: new Date(),
              },
            });
            if (finalized.count !== 1) {
              throw new Error('Price-list import lost its processing lease');
            }
            await tx.priceListImport.updateMany({
              where: {
                supplierCompanyId,
                id: { not: importId },
                status: 'active',
                tenantId,
              },
              data: { status: 'stale' },
            });
            return matched;
          },
          { timeout: 30_000 },
        ));
      } catch (error) {
        await this.markImportFailed(
          importId,
          baseRecord,
          (error as Error).message,
        );
        throw error;
      }
    } else {
      matchedRows = 0;
      inMemoryUnmatchedItems = parseResult.validRows.map((row) =>
        this.toUnmatchedItem(row),
      );
      unmatchedRows = inMemoryUnmatchedItems.length;
    }

    this.markPreviousImportsStaleInMemory(supplierCompanyId, importId);

    const finalRecord: PriceListImportRecord = {
      ...baseRecord,
      status: 'active',
      totalRows: parseResult.totalRows,
      processedRows: parseResult.validRows.length,
      progressPercent: 100,
      matchedRows,
      unmatchedRows,
      errorRows: parseResult.errorRows.length,
      completedAt: new Date().toISOString(),
    };

    Object.assign(baseRecord, finalRecord);
    if (!this.prismaService.connectionEnabled) {
      this.unmatchedByImport.set(importId, inMemoryUnmatchedItems);
    }

    await this.saveSupplierProfile(supplierCompanyId, mapping);

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'price_list.imported',
      entityType: 'price_list_import',
      entityId: importId,
      entityLabel: fileName,
      detail: {
        supplierCompanyId,
        supplierName,
        totalRows: parseResult.totalRows,
        matchedRows,
        unmatchedRows,
        errorRows: parseResult.errorRows.length,
      },
    });

    return finalRecord;
  }

  async getUnmatchedItems(
    importId: string,
    offset = 0,
    limit = 50,
    query?: string,
  ): Promise<PaginatedUnmatchedItems> {
    const normalizedQuery = query?.trim().slice(0, 120) ?? '';
    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      const record = await this.prismaService.priceListImport.findFirst({
        where: { id: importId, tenantId },
        select: {
          id: true,
          supplierCompanyId: true,
          unmatchedRows: true,
          unmatchedJson: true,
        },
      });

      if (!record) throw new NotFoundException('Import not found');

      const where: Prisma.PriceListUnmatchedItemWhereInput = {
        importId,
        tenantId,
        ...(normalizedQuery
          ? {
              OR: [
                {
                  supplierCode: {
                    contains: normalizedQuery,
                    mode: 'insensitive' as const,
                  },
                },
                {
                  productName: {
                    contains: normalizedQuery,
                    mode: 'insensitive' as const,
                  },
                },
              ],
            }
          : {}),
      };
      const total = normalizedQuery
        ? await this.prismaService.priceListUnmatchedItem.count({ where })
        : record.unmatchedRows;
      const rows = await this.prismaService.priceListUnmatchedItem.findMany({
        where,
        orderBy: [{ rowNumber: 'asc' }, { id: 'asc' }],
        skip: offset,
        take: limit,
      });
      if (
        rows.length > 0 ||
        record.unmatchedRows === 0 ||
        offset >= total ||
        record.unmatchedJson == null
      ) {
        return {
          items: rows.map((row) => ({
            id: row.id,
            rowNumber: row.rowNumber,
            supplierCode: row.supplierCode,
            productName: row.productName,
            unitPrice: Number(row.unitPrice),
            ...(row.priceSchedule && { priceSchedule: readSupplierPriceSchedule(row.priceSchedule) }),
            currencyCode: row.currencyCode,
            effectiveFrom: row.effectiveFrom?.toISOString() ?? null,
            effectiveUntil: row.effectiveUntil?.toISOString() ?? null,
          })),
          total,
          limit,
          offset,
          supplierCompanyId: record.supplierCompanyId,
        };
      }

      const legacyItems = (
        (record.unmatchedJson as unknown as LegacyUnmatchedItem[]) ?? []
      ).filter(
        (item) =>
          !normalizedQuery ||
          item.supplierCode
            .toLowerCase()
            .includes(normalizedQuery.toLowerCase()) ||
          item.productName
            .toLowerCase()
            .includes(normalizedQuery.toLowerCase()),
      );
      const page = paginateArray(legacyItems, offset, limit);
      return {
        ...page,
        items: page.items.map((item, index) =>
          this.normalizeLegacyUnmatchedItem(item, offset + index),
        ),
        supplierCompanyId: record.supplierCompanyId,
      };
    }

    const items = this.unmatchedByImport.get(importId);
    if (!items) throw new NotFoundException('Import not found');
    const filteredItems = items.filter(
      (item) =>
        !normalizedQuery ||
        item.supplierCode
          .toLowerCase()
          .includes(normalizedQuery.toLowerCase()) ||
        item.productName.toLowerCase().includes(normalizedQuery.toLowerCase()),
    );

    return {
      ...paginateArray(filteredItems, offset, limit),
      supplierCompanyId:
        this.imports.find((record) => record.id === importId)
          ?.supplierCompanyId ?? '',
    };
  }

  async matchUnmatchedItem(
    command: MatchUnmatchedItemBody,
    actor: AuthUser,
  ): Promise<void> {
    let item: UnmatchedItem | undefined;
    let authoritativeSupplierCompanyId = command.supplierCompanyId;

    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      const result = await this.prismaService.$transaction((tx) =>
        this.matchUnmatchedItemInTransaction(tx, command, tenantId),
      );
      item = result.item;
      authoritativeSupplierCompanyId = result.supplierCompanyId;
    } else {
      const inMemory = this.unmatchedByImport.get(command.importId);
      item = inMemory?.find((candidate) =>
        command.unmatchedItemId
          ? candidate.id === command.unmatchedItemId
          : candidate.supplierCode === command.supplierCode,
      );
      if (!item) throw new NotFoundException('Unmatched item not found');
    }

    const inMemory = this.unmatchedByImport.get(command.importId);
    if (inMemory) {
      this.unmatchedByImport.set(
        command.importId,
        inMemory.filter((candidate) =>
          command.unmatchedItemId
            ? candidate.id !== command.unmatchedItemId
            : candidate.supplierCode !== command.supplierCode,
        ),
      );
    }

    if (!item) throw new NotFoundException('Unmatched item not found');
    await this.recordUnmatchedMatchAudit(
      item,
      command.importId,
      command.productId,
      authoritativeSupplierCompanyId,
      actor,
    );
  }

  async createAndMatchUnmatchedItem(
    command: CreateAndMatchUnmatchedItemBody,
    actor: AuthUser,
  ): Promise<{ productId: string; matched: true }> {
    const productInput = {
      internalCode: command.sku.trim(),
      defaultName: command.productName.trim(),
      brand: '',
      manufacturer: '',
      category: command.categoryId ?? '',
      baseUom: 'pcs',
      isActive: true,
    };

    if (!this.prismaService.connectionEnabled) {
      const candidates = this.unmatchedByImport.get(command.importId) ?? [];
      const exists = candidates.some((candidate) =>
        command.unmatchedItemId
          ? candidate.id === command.unmatchedItemId
          : candidate.supplierCode === command.supplierCode,
      );
      if (!exists) throw new NotFoundException('Unmatched item not found');
      const workspace = await this.productsService.createProduct(
        productInput,
        actor,
      );
      await this.matchUnmatchedItem(
        { ...command, productId: workspace.product.id },
        actor,
      );
      return { productId: workspace.product.id, matched: true };
    }

    const tenantId = this.tenantContext.getTenantId();
    const result = await this.prismaService.$transaction(async (tx) => {
      const workspace = await this.productsService.createProductInTransaction(
        productInput,
        tx,
      );
      const match = await this.matchUnmatchedItemInTransaction(
        tx,
        { ...command, productId: workspace.product.id },
        tenantId,
      );
      return { workspace, match };
    });

    await this.productsService.publishCreatedProduct(result.workspace, actor);
    await this.recordUnmatchedMatchAudit(
      result.match.item,
      command.importId,
      result.workspace.product.id,
      result.match.supplierCompanyId,
      actor,
    );
    return { productId: result.workspace.product.id, matched: true };
  }

  private async matchUnmatchedItemInTransaction(
    tx: Prisma.TransactionClient,
    command: MatchUnmatchedItemBody,
    tenantId: string,
  ): Promise<{ item: UnmatchedItem; supplierCompanyId: string }> {
    const importRecord = await tx.priceListImport.findFirst({
      where: { id: command.importId, tenantId },
      select: { id: true, supplierCompanyId: true, unmatchedJson: true },
    });
    if (!importRecord) throw new NotFoundException('Import not found');
    if (command.supplierCompanyId !== importRecord.supplierCompanyId) {
      throw new BadRequestException(
        'Supplier does not match the price-list import',
      );
    }

    const supplierCompanyId = importRecord.supplierCompanyId;
    await this.assertSupplierInTenant(tx, supplierCompanyId, tenantId);
    const normalized = command.unmatchedItemId
      ? await tx.priceListUnmatchedItem.findFirst({
          where: {
            id: command.unmatchedItemId,
            importId: command.importId,
            tenantId,
          },
        })
      : await tx.priceListUnmatchedItem.findFirst({
          where: {
            importId: command.importId,
            tenantId,
            supplierCode: command.supplierCode,
          },
          orderBy: [{ rowNumber: 'asc' }, { id: 'asc' }],
        });
    const legacyItems =
      (importRecord.unmatchedJson as unknown as LegacyUnmatchedItem[]) ?? [];
    const legacyIndex = normalized
      ? -1
      : legacyItems.findIndex(
          (candidate) => candidate.supplierCode === command.supplierCode,
        );
    const item = normalized
      ? {
          id: normalized.id,
          rowNumber: normalized.rowNumber,
          supplierCode: normalized.supplierCode,
          productName: normalized.productName,
          unitPrice: Number(normalized.unitPrice),
          ...(normalized.priceSchedule && { priceSchedule: readSupplierPriceSchedule(normalized.priceSchedule) }),
          currencyCode: normalized.currencyCode,
          effectiveFrom: normalized.effectiveFrom?.toISOString() ?? null,
          effectiveUntil: normalized.effectiveUntil?.toISOString() ?? null,
        }
      : legacyIndex >= 0
        ? this.normalizeLegacyUnmatchedItem(
            legacyItems[legacyIndex] as LegacyUnmatchedItem,
            legacyIndex,
          )
        : undefined;
    if (!item) throw new NotFoundException('Unmatched item not found');

    const product = await tx.catalogProduct.findFirst({
      where: { id: command.productId, tenantId },
      select: { id: true },
    });
    if (!product) throw new NotFoundException('Catalog product not found');

    const existing = await tx.catalogSupplierProductLink.findFirst({
      where: {
        supplierCompanyId,
        productId: command.productId,
        supplierCompany: { tenantId },
      },
    });
    const linkData = {
      supplierProductCode: item.supplierCode,
      lastKnownPrice: item.priceSchedule?.tiers[0]?.unitPrice ?? item.unitPrice,
      priceSchedule: item.priceSchedule ?? Prisma.DbNull,
      lastPriceCurrencyCode: item.currencyCode,
      effectiveFrom: item.effectiveFrom ? new Date(item.effectiveFrom) : null,
      effectiveUntil: item.effectiveUntil
        ? new Date(item.effectiveUntil)
        : null,
    };
    if (existing) {
      await tx.catalogSupplierProductLink.update({
        where: { id: existing.id },
        data: linkData,
      });
    } else {
      await tx.catalogSupplierProductLink.create({
        data: {
          id: randomUUID(),
          supplierCompanyId,
          productId: command.productId,
          ...linkData,
        },
      });
    }

    if (normalized) {
      const deleted = await tx.priceListUnmatchedItem.deleteMany({
        where: { id: normalized.id, importId: command.importId, tenantId },
      });
      if (deleted.count !== 1)
        throw new NotFoundException('Unmatched item not found');
      const updated = await tx.priceListImport.updateMany({
        where: {
          id: command.importId,
          tenantId,
          unmatchedRows: { gt: 0 },
        },
        data: {
          matchedRows: { increment: 1 },
          unmatchedRows: { decrement: 1 },
        },
      });
      if (updated.count !== 1) throw new NotFoundException('Import not found');
      await this.syncLegacyUnmatchedJson(tx, tenantId, command.importId);
    } else {
      const updatedUnmatched = legacyItems.filter(
        (_candidate, index) => index !== legacyIndex,
      );
      const updated = await tx.priceListImport.updateMany({
        where: {
          id: command.importId,
          tenantId,
          unmatchedRows: { gt: 0 },
        },
        data: {
          unmatchedJson: updatedUnmatched as unknown as object,
          matchedRows: { increment: 1 },
          unmatchedRows: { decrement: 1 },
        },
      });
      if (updated.count !== 1) throw new NotFoundException('Import not found');
    }

    return { item, supplierCompanyId };
  }

  private async recordUnmatchedMatchAudit(
    item: UnmatchedItem,
    importId: string,
    productId: string,
    supplierCompanyId: string,
    actor: AuthUser,
  ): Promise<void> {
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'price_list.unmatched_item_linked',
      entityType: 'price_list_import',
      entityId: importId,
      entityLabel: item.supplierCode,
      detail: {
        supplierCode: item.supplierCode,
        productId,
        supplierCompanyId,
      },
    });
  }

  private toUnmatchedItem(row: ParsedPriceRow): UnmatchedItem {
    return {
      id: randomUUID(),
      rowNumber: row.rowNumber,
      supplierCode: row.supplierCode,
      productName: row.productName,
      unitPrice: row.unitPrice,
      ...(row.priceSchedule && { priceSchedule: row.priceSchedule }),
      currencyCode: row.currencyCode,
      effectiveFrom: row.effectiveFrom?.toISOString() ?? null,
      effectiveUntil: row.effectiveUntil?.toISOString() ?? null,
    };
  }

  private normalizeLegacyUnmatchedItem(
    item: LegacyUnmatchedItem,
    zeroBasedIndex: number,
  ): UnmatchedItem {
    return {
      ...item,
      id: item.id ?? `legacy-${zeroBasedIndex}-${item.supplierCode}`,
      rowNumber: item.rowNumber ?? zeroBasedIndex + 1,
    };
  }

  private async matchParsedRowsInBatches(
    client: Prisma.TransactionClient,
    supplierCompanyId: string,
    importId: string,
    rows: ParsedPriceRow[],
    destination: 'live' | 'staged' = 'live',
  ): Promise<{ matchedRows: number; unmatchedRows: number }> {
    const tenantId = this.tenantContext.getTenantId();
    const codes = [...new Set(rows.map((row) => row.supplierCode))];
    const linksByCode = new Map<string, Array<{ id: string }>>();

    for (const codeBatch of chunks(codes, MATCH_BATCH_SIZE)) {
      const links = await client.catalogSupplierProductLink.findMany({
        where: {
          supplierCompanyId,
          supplierProductCode: { in: codeBatch },
          supplierCompany: { tenantId },
        },
        select: { id: true, supplierProductCode: true },
      });
      for (const link of links) {
        if (!link.supplierProductCode) continue;
        const existing = linksByCode.get(link.supplierProductCode) ?? [];
        existing.push({ id: link.id });
        linksByCode.set(link.supplierProductCode, existing);
      }
    }

    let matchedRows = 0;
    let unmatchedRows = 0;
    const unmatchedBatch: UnmatchedItem[] = [];
    const latestUpdateByLink = new Map<string, MatchedPriceRow>();
    for (const row of rows) {
      const matchingLinks = linksByCode.get(row.supplierCode) ?? [];
      if (matchingLinks.length !== 1) {
        unmatchedRows += 1;
        unmatchedBatch.push(this.toUnmatchedItem(row));
        if (unmatchedBatch.length === MATCH_BATCH_SIZE) {
          await this.persistUnmatchedItems(
            client,
            tenantId,
            importId,
            unmatchedBatch,
          );
          unmatchedBatch.length = 0;
        }
        continue;
      }
      matchedRows += 1;
      const matchingLink = matchingLinks[0];
      if (!matchingLink) continue;
      latestUpdateByLink.set(matchingLink.id, {
        linkId: matchingLink.id,
        row,
      });
    }

    for (const updateBatch of chunks(
      [...latestUpdateByLink.values()],
      MATCH_BATCH_SIZE,
    )) {
      if (destination === 'staged') {
        await this.stageMatchedRows(
          client,
          importId,
          supplierCompanyId,
          tenantId,
          updateBatch,
        );
      } else {
        await this.bulkUpdateMatchedRows(
          client,
          supplierCompanyId,
          tenantId,
          updateBatch,
        );
      }
    }

    if (unmatchedBatch.length > 0) {
      await this.persistUnmatchedItems(
        client,
        tenantId,
        importId,
        unmatchedBatch,
      );
    }

    return { matchedRows, unmatchedRows };
  }

  private async stageMatchedRows(
    client: Prisma.TransactionClient,
    importId: string,
    supplierCompanyId: string,
    tenantId: string,
    updates: MatchedPriceRow[],
  ): Promise<void> {
    if (updates.length === 0) return;
    const payload = JSON.stringify(
      updates.map(({ linkId, row }) => ({
        link_id: linkId,
        unit_price: row.priceSchedule?.tiers[0]?.unitPrice ?? row.unitPrice,
        price_schedule: row.priceSchedule ?? null,
        currency_code: row.currencyCode,
        moq: row.moq ?? null,
        moq_present: row.moq !== undefined,
        lead_time_days: row.leadTimeDays ?? null,
        lead_time_present: row.leadTimeDays !== undefined,
        effective_from: row.effectiveFrom?.toISOString() ?? null,
        effective_until: row.effectiveUntil?.toISOString() ?? null,
        source_row_number: row.rowNumber,
      })),
    );

    await client.$executeRaw(Prisma.sql`
      INSERT INTO "price_list_import_staged_prices" (
        "tenantId",
        "importId",
        "linkId",
        "supplierCompanyId",
        "unitPrice",
        "priceSchedule",
        "currencyCode",
        "moq",
        "moqPresent",
        "leadTimeDays",
        "leadTimePresent",
        "effectiveFrom",
        "effectiveUntil",
        "sourceRowNumber",
        "updatedAt"
      )
      SELECT
        ${tenantId},
        ${importId}::uuid,
        batch.link_id,
        ${supplierCompanyId}::uuid,
        batch.unit_price,
        batch.price_schedule,
        batch.currency_code,
        batch.moq,
        batch.moq_present,
        batch.lead_time_days,
        batch.lead_time_present,
        batch.effective_from,
        batch.effective_until,
        batch.source_row_number,
        CURRENT_TIMESTAMP
      FROM jsonb_to_recordset(${payload}::jsonb) AS batch(
        link_id uuid,
        unit_price decimal(18, 6),
        price_schedule jsonb,
        currency_code text,
        moq decimal(18, 4),
        moq_present boolean,
        lead_time_days integer,
        lead_time_present boolean,
        effective_from timestamp(3),
        effective_until timestamp(3),
        source_row_number integer
      )
      ON CONFLICT ("importId", "linkId") DO UPDATE
      SET
        "unitPrice" = EXCLUDED."unitPrice",
        "priceSchedule" = EXCLUDED."priceSchedule",
        "currencyCode" = EXCLUDED."currencyCode",
        "moq" = EXCLUDED."moq",
        "moqPresent" = EXCLUDED."moqPresent",
        "leadTimeDays" = EXCLUDED."leadTimeDays",
        "leadTimePresent" = EXCLUDED."leadTimePresent",
        "effectiveFrom" = EXCLUDED."effectiveFrom",
        "effectiveUntil" = EXCLUDED."effectiveUntil",
        "sourceRowNumber" = EXCLUDED."sourceRowNumber",
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE EXCLUDED."sourceRowNumber" >=
        "price_list_import_staged_prices"."sourceRowNumber"
    `);
  }

  private async promoteStagedPrices(
    client: Prisma.TransactionClient,
    importId: string,
    supplierCompanyId: string,
    tenantId: string,
    expectedCount: number,
  ): Promise<void> {
    const updatedCount = await client.$executeRaw(Prisma.sql`
      UPDATE "catalog_supplier_product_links" AS link
      SET
        "lastKnownPrice" = staged."unitPrice",
        "priceSchedule" = staged."priceSchedule",
        "lastPriceCurrencyCode" = staged."currencyCode",
        "moq" = CASE
          WHEN staged."moqPresent" THEN staged."moq"
          ELSE link."moq"
        END,
        "leadTimeDays" = CASE
          WHEN staged."leadTimePresent" THEN staged."leadTimeDays"
          ELSE link."leadTimeDays"
        END,
        "effectiveFrom" = staged."effectiveFrom",
        "effectiveUntil" = staged."effectiveUntil",
        "updatedAt" = CURRENT_TIMESTAMP
      FROM "price_list_import_staged_prices" AS staged
      WHERE staged."importId" = ${importId}::uuid
        AND staged."tenantId" = ${tenantId}
        AND staged."supplierCompanyId" = ${supplierCompanyId}::uuid
        AND link."id" = staged."linkId"
        AND link."supplierCompanyId" = ${supplierCompanyId}::uuid
        AND EXISTS (
          SELECT 1
          FROM "crm_companies" AS company
          WHERE company."id" = link."supplierCompanyId"
            AND company."tenantId" = ${tenantId}
        )
    `);
    if (updatedCount !== expectedCount) {
      throw new Error(
        `Price-list promotion updated ${updatedCount} of ${expectedCount} staged links`,
      );
    }
  }

  private async persistUnmatchedItems(
    client: Prisma.TransactionClient,
    tenantId: string,
    importId: string,
    items: UnmatchedItem[],
  ): Promise<void> {
    await client.priceListUnmatchedItem.createMany({
      data: items.map((item) => ({
        id: item.id,
        tenantId,
        importId,
        rowNumber: item.rowNumber,
        supplierCode: item.supplierCode,
        productName: item.productName,
        unitPrice: item.priceSchedule?.tiers[0]?.unitPrice ?? item.unitPrice,
        priceSchedule: item.priceSchedule ?? Prisma.DbNull,
        currencyCode: item.currencyCode,
        effectiveFrom: item.effectiveFrom ? new Date(item.effectiveFrom) : null,
        effectiveUntil: item.effectiveUntil
          ? new Date(item.effectiveUntil)
          : null,
      })),
    });
  }

  private async bulkUpdateMatchedRows(
    client: Prisma.TransactionClient,
    supplierCompanyId: string,
    tenantId: string,
    updates: MatchedPriceRow[],
  ): Promise<void> {
    if (updates.length === 0) return;
    const payload = JSON.stringify(
      updates.map(({ linkId, row }) => ({
        id: linkId,
        unit_price: row.priceSchedule?.tiers[0]?.unitPrice ?? row.unitPrice,
        price_schedule: row.priceSchedule ?? null,
        currency_code: row.currencyCode,
        moq: row.moq ?? null,
        moq_present: row.moq !== undefined,
        lead_time_days: row.leadTimeDays ?? null,
        lead_time_present: row.leadTimeDays !== undefined,
        effective_from: row.effectiveFrom?.toISOString() ?? null,
        effective_until: row.effectiveUntil?.toISOString() ?? null,
      })),
    );

    const updatedCount = await client.$executeRaw(Prisma.sql`
      UPDATE "catalog_supplier_product_links" AS link
      SET
        "lastKnownPrice" = batch.unit_price,
        "priceSchedule" = batch.price_schedule,
        "lastPriceCurrencyCode" = batch.currency_code,
        "moq" = CASE WHEN batch.moq_present THEN batch.moq ELSE link."moq" END,
        "leadTimeDays" = CASE
          WHEN batch.lead_time_present THEN batch.lead_time_days
          ELSE link."leadTimeDays"
        END,
        "effectiveFrom" = batch.effective_from,
        "effectiveUntil" = batch.effective_until,
        "updatedAt" = CURRENT_TIMESTAMP
      FROM jsonb_to_recordset(${payload}::jsonb) AS batch(
        id uuid,
        unit_price decimal(18, 6),
        price_schedule jsonb,
        currency_code text,
        moq decimal(18, 4),
        moq_present boolean,
        lead_time_days integer,
        lead_time_present boolean,
        effective_from timestamp(3),
        effective_until timestamp(3)
      )
      WHERE link."id" = batch.id
        AND link."supplierCompanyId" = ${supplierCompanyId}::uuid
        AND EXISTS (
          SELECT 1
          FROM "crm_companies" AS company
          WHERE company."id" = link."supplierCompanyId"
            AND company."tenantId" = ${tenantId}
        )
    `);
    if (updatedCount !== updates.length) {
      throw new Error(
        `Price-list batch updated ${updatedCount} of ${updates.length} links`,
      );
    }
  }

  private async assertSupplierInTenant(
    client: Prisma.TransactionClient | PrismaService,
    supplierCompanyId: string,
    tenantId: string,
  ): Promise<void> {
    const supplier = await client.crmCompany.findFirst({
      where: { id: supplierCompanyId, tenantId },
      select: { id: true },
    });
    if (!supplier) throw new NotFoundException('Supplier company not found');
  }

  private async syncLegacyUnmatchedJson(
    client: Prisma.TransactionClient,
    tenantId: string,
    importId: string,
  ): Promise<void> {
    await client.$executeRaw(Prisma.sql`
      UPDATE "price_list_imports" AS import_row
      SET "unmatchedJson" = COALESCE(
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'id', item."id",
              'rowNumber', item."rowNumber",
              'supplierCode', item."supplierCode",
              'productName', item."productName",
              'unitPrice', item."unitPrice",
              'priceSchedule', item."priceSchedule",
              'currencyCode', item."currencyCode",
              'effectiveFrom', item."effectiveFrom",
              'effectiveUntil', item."effectiveUntil"
            )
            ORDER BY item."rowNumber", item."id"
          )
          FROM "price_list_unmatched_items" AS item
          WHERE item."importId" = ${importId}::uuid
            AND item."tenantId" = ${tenantId}
        ),
        '[]'::jsonb
      )
      WHERE import_row."id" = ${importId}::uuid
        AND import_row."tenantId" = ${tenantId}
    `);
  }

  async updateImportStatus(
    importId: string,
    status: 'active' | 'stale' | 'archived',
    _actor: AuthUser,
  ): Promise<void> {
    void _actor;
    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      const persisted = await this.prismaService.priceListImport.findFirst({
        where: { id: importId, tenantId },
        select: { id: true, status: true, artifactPath: true },
      });
      if (!persisted) throw new NotFoundException('Import not found');
      if (['queued', 'processing'].includes(persisted.status)) {
        throw new BadRequestException(
          `Price-list import cannot be ${status} while it is in flight`,
        );
      }
      if (persisted.status !== status) {
        const allowedFrom: Record<typeof status, string[]> = {
          active: ['stale'],
          stale: ['active'],
          archived: ['active', 'stale', 'failed'],
        };
        if (!allowedFrom[status].includes(persisted.status)) {
          throw new BadRequestException(
            `Price-list import cannot transition from ${persisted.status} to ${status}`,
          );
        }
        const updated = await this.prismaService.priceListImport.updateMany({
          where: { id: importId, tenantId, status: persisted.status },
          data: { status },
        });
        if (updated.count !== 1) {
          throw new ConflictException(
            'Price-list import status changed concurrently',
          );
        }
      }

      const record = this.imports.find(
        (candidate) => candidate.id === importId,
      );
      if (record) record.status = status;
      if (status === 'archived' && persisted.artifactPath) {
        await this.cleanupImportArtifact(
          importId,
          tenantId,
          persisted.artifactPath,
        );
      }
      return;
    }

    const record = this.imports.find((candidate) => candidate.id === importId);
    if (!record) throw new NotFoundException('Import not found');
    if (['queued', 'processing'].includes(record.status)) {
      throw new BadRequestException(
        `Price-list import cannot be ${status} while it is in flight`,
      );
    }
    record.status = status;
  }

  private markPreviousImportsStaleInMemory(
    supplierCompanyId: string,
    currentImportId: string,
  ): void {
    const previous = this.imports.filter(
      (i) =>
        i.supplierCompanyId === supplierCompanyId &&
        i.id !== currentImportId &&
        i.status === 'active',
    );

    for (const imp of previous) {
      imp.status = 'stale';
    }
  }

  private async markImportFailed(
    importId: string,
    record: PriceListImportRecord,
    message: string,
  ): Promise<void> {
    record.status = 'failed';
    record.errorRows = Math.max(1, record.errorRows);
    if (this.prismaService.connectionEnabled) {
      await this.prismaService.priceListImport.updateMany({
        where: {
          id: importId,
          tenantId: this.tenantContext.getTenantId(),
          status: 'processing',
        },
        data: {
          status: 'failed',
          errorRows: { increment: 1 },
          errorsJson: [{ rowNumber: 0, errors: [message] }],
        },
      });
    }
  }

  private async loadFromPrisma(): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();

    const rows = await this.prismaService.priceListImport.findMany({
      where: { tenantId },
      orderBy: { importedAt: 'desc' },
      take: 200,
    });

    this.imports = rows.map((row) => this.toImportRecord(row));

    const profiles = await this.prismaService.supplierPriceListProfile.findMany(
      {
        where: { tenantId },
      },
    );

    for (const p of profiles) {
      this.profiles.set(
        p.supplierCompanyId,
        p.columnMappingJson as unknown as ColumnMapping,
      );
    }
  }

  private toImportRecord(row: {
    id: string;
    supplierCompanyId: string;
    supplierName: string;
    importedAt: Date;
    fileName: string;
    status: string;
    totalRows: number;
    processedRows?: number;
    matchedRows: number;
    unmatchedRows: number;
    errorRows: number;
    attemptCount?: number;
    startedAt?: Date | null;
    completedAt?: Date | null;
    failureMessage?: string | null;
  }): PriceListImportRecord {
    const processedRows = row.processedRows ?? 0;
    const progressPercent =
      row.status === 'active' ||
      row.status === 'stale' ||
      row.status === 'archived'
        ? 100
        : row.totalRows > 0
          ? Math.min(99, Math.floor((processedRows / row.totalRows) * 100))
          : 0;
    return {
      id: row.id,
      supplierCompanyId: row.supplierCompanyId,
      supplierName: row.supplierName,
      importedAt: row.importedAt.toISOString(),
      fileName: row.fileName,
      status: row.status,
      totalRows: row.totalRows,
      processedRows,
      progressPercent,
      matchedRows: row.matchedRows,
      unmatchedRows: row.unmatchedRows,
      errorRows: row.errorRows,
      attemptCount: row.attemptCount ?? 0,
      startedAt: row.startedAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
      failureMessage: row.failureMessage ?? null,
    };
  }
}

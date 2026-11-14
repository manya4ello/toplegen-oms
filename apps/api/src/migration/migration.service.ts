import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { admitMigrationFile, admitMigrationMapping } from './migration-import.admission';
import type {
  BalanceImportRow,
  CompanyImportRow,
  ImportResult,
  MigrationStatus,
  ProductImportRow,
} from './migration.types';

type ColumnMap = Record<string, string | null>;

@Injectable()
export class MigrationService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  // ─── helpers ───────────────────────────────────────────────────────────────

  private colIndex(col: string | null | undefined): number | null {
    if (!col) return null;
    const upper = col.trim().toUpperCase();
    if (/^\d+$/.test(upper)) return parseInt(upper, 10);
    let index = 0;
    for (let i = 0; i < upper.length; i++) {
      index = index * 26 + (upper.charCodeAt(i) - 64);
    }
    return index;
  }

  private getCellValue(row: ExcelJS.Row, colIdx: number | null): string {
    if (!colIdx) return '';
    const cell = row.getCell(colIdx);
    if (cell.value === null || cell.value === undefined) return '';
    if (typeof cell.value === 'object' && 'result' in cell.value) {
      return String((cell.value as { result: unknown }).result ?? '');
    }
    return String(cell.value);
  }

  private async loadWorksheet(fileBuffer: Buffer): Promise<ExcelJS.Worksheet | null> {
    await admitMigrationFile(fileBuffer);
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(
        fileBuffer.buffer.slice(
          fileBuffer.byteOffset,
          fileBuffer.byteOffset + fileBuffer.byteLength,
        ) as ArrayBuffer,
      );
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException({ code: 'INVALID_MIGRATION_IMPORT', message: 'XLSX workbook cannot be parsed' });
    }
    return workbook.worksheets[0] ?? null;
  }

  private isEmptyRow(values: string[]): boolean {
    return values.every((v) => !v.trim());
  }

  // ─── importCompanies ───────────────────────────────────────────────────────

  async importCompanies(
    fileBuffer: Buffer,
    mapping: ColumnMap,
    _actor: AuthUser,
  ): Promise<ImportResult> {
    mapping = admitMigrationMapping('companies', mapping);
    const start = Date.now();
    const tenantId = this.tenantContext.getTenantId();
    const result: ImportResult = { total: 0, imported: 0, skipped: 0, errors: [], duration: '' };

    const worksheet = await this.loadWorksheet(fileBuffer);
    if (!worksheet) return { ...result, duration: '0s' };

    const colLegalName = this.colIndex(mapping['legalName']);
    const colDisplayName = this.colIndex(mapping['displayName']);
    const colRole = this.colIndex(mapping['role']);
    const colTaxId = this.colIndex(mapping['taxId']);
    const colCountry = this.colIndex(mapping['countryCode']);
    const colCity = this.colIndex(mapping['city']);
    const colManager = this.colIndex(mapping['managerName']);
    const colNotes = this.colIndex(mapping['notes']);

    for (const [rowNumber, row] of this.iterRows(worksheet)) {
      const legalName = this.getCellValue(row, colLegalName).trim();
      const role = this.getCellValue(row, colRole).trim();
      const taxId = this.getCellValue(row, colTaxId).trim() || undefined;

      if (this.isEmptyRow([legalName, role])) continue;

      result.total++;

      if (!legalName) {
        result.errors.push({ row: rowNumber, reason: 'legalName is required' });
        continue;
      }

      if (!role || !['customer', 'supplier', 'dealer'].includes(role)) {
        result.errors.push({
          row: rowNumber,
          reason: `role must be customer|supplier|dealer, got: "${role}"`,
        });
        continue;
      }

      const row_data: CompanyImportRow = {
        legalName,
        displayName: this.getCellValue(row, colDisplayName).trim() || legalName,
        role: role as CompanyImportRow['role'],
        taxId,
        countryCode: this.getCellValue(row, colCountry).trim() || undefined,
        city: this.getCellValue(row, colCity).trim() || undefined,
        managerName: this.getCellValue(row, colManager).trim() || undefined,
        notes: this.getCellValue(row, colNotes).trim() || undefined,
      };

      if (!this.prismaService.connectionEnabled) {
        result.imported++;
        continue;
      }

      try {
        let companyId: string;

        // Look up existing company: by taxId first (if provided), then by legalName
        const existingCompany = taxId
          ? await this.prismaService.crmCompany.findFirst({
              where: { tenantId, taxId },
              select: { id: true },
            })
          : await this.prismaService.crmCompany.findFirst({
              where: { tenantId, legalName: row_data.legalName },
              select: { id: true },
            });

        if (existingCompany) {
          companyId = existingCompany.id;
          result.skipped++;
        } else {
          const created = await this.prismaService.crmCompany.create({
            data: {
              id: randomUUID(),
              tenantId,
              legalName: row_data.legalName,
              displayName: row_data.displayName ?? row_data.legalName,
              taxId: row_data.taxId,
              countryCode: row_data.countryCode,
              city: row_data.city,
              managerName: row_data.managerName,
              notes: row_data.notes,
            },
            select: { id: true },
          });
          companyId = created.id;
          result.imported++;
        }

        await this.prismaService.crmCompanyRole.upsert({
          where: { companyId_roleType: { companyId, roleType: row_data.role } },
          create: { id: randomUUID(), companyId, roleType: row_data.role },
          update: {},
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        result.errors.push({ row: rowNumber, reason: msg });
      }
    }

    result.duration = `${((Date.now() - start) / 1000).toFixed(1)}s`;
    return result;
  }

  // ─── importProducts ────────────────────────────────────────────────────────

  async importProducts(
    fileBuffer: Buffer,
    mapping: ColumnMap,
    _actor: AuthUser,
  ): Promise<ImportResult> {
    mapping = admitMigrationMapping('products', mapping);
    const start = Date.now();
    const tenantId = this.tenantContext.getTenantId();
    const result: ImportResult = { total: 0, imported: 0, skipped: 0, errors: [], duration: '' };

    const worksheet = await this.loadWorksheet(fileBuffer);
    if (!worksheet) return { ...result, duration: '0s' };

    const colInternalCode = this.colIndex(mapping['internalCode']);
    const colDefaultName = this.colIndex(mapping['defaultName']);
    const colBrand = this.colIndex(mapping['brandName']);
    const colManufacturer = this.colIndex(mapping['manufacturerName']);
    const colCategory = this.colIndex(mapping['categoryName']);
    const colUom = this.colIndex(mapping['baseUomCode']);
    const colDescription = this.colIndex(mapping['description']);

    for (const [rowNumber, row] of this.iterRows(worksheet)) {
      const defaultName = this.getCellValue(row, colDefaultName).trim();
      const internalCode = this.getCellValue(row, colInternalCode).trim() || undefined;
      const baseUomCode = this.getCellValue(row, colUom).trim();

      if (this.isEmptyRow([defaultName, internalCode ?? '', baseUomCode])) continue;

      result.total++;

      if (!defaultName) {
        result.errors.push({ row: rowNumber, reason: 'defaultName is required' });
        continue;
      }

      if (!baseUomCode) {
        result.errors.push({ row: rowNumber, reason: 'baseUomCode is required' });
        continue;
      }

      const row_data: ProductImportRow = {
        internalCode,
        defaultName,
        brandName: this.getCellValue(row, colBrand).trim() || undefined,
        manufacturerName: this.getCellValue(row, colManufacturer).trim() || undefined,
        categoryName: this.getCellValue(row, colCategory).trim() || undefined,
        baseUomCode,
        description: this.getCellValue(row, colDescription).trim() || undefined,
      };

      if (!this.prismaService.connectionEnabled) {
        result.imported++;
        continue;
      }

      try {
        if (internalCode) {
          const existing = await this.prismaService.catalogProduct.findFirst({
            where: { tenantId, internalCode },
            select: { id: true },
          });
          if (existing) {
            result.skipped++;
          } else {
            await this.prismaService.catalogProduct.create({
              data: {
              id: randomUUID(),
              tenantId,
              internalCode,
              defaultName: row_data.defaultName,
              brandName: row_data.brandName,
              manufacturerName: row_data.manufacturerName,
              categoryName: row_data.categoryName,
              baseUomCode: row_data.baseUomCode,
              description: row_data.description,
            },
            });
            result.imported++;
          }
        } else {
          const existing = await this.prismaService.catalogProduct.findFirst({
            where: { tenantId, defaultName: row_data.defaultName },
            select: { id: true },
          });
          if (existing) {
            result.skipped++;
          } else {
            await this.prismaService.catalogProduct.create({
              data: {
                id: randomUUID(),
                tenantId,
                defaultName: row_data.defaultName,
                brandName: row_data.brandName,
                manufacturerName: row_data.manufacturerName,
                categoryName: row_data.categoryName,
                baseUomCode: row_data.baseUomCode,
                description: row_data.description,
              },
            });
            result.imported++;
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        result.errors.push({ row: rowNumber, reason: msg });
      }
    }

    result.duration = `${((Date.now() - start) / 1000).toFixed(1)}s`;
    return result;
  }

  // ─── importBalances ────────────────────────────────────────────────────────

  async importBalances(
    fileBuffer: Buffer,
    mapping: ColumnMap,
    _actor: AuthUser,
  ): Promise<ImportResult> {
    mapping = admitMigrationMapping('balances', mapping);
    const start = Date.now();
    const tenantId = this.tenantContext.getTenantId();
    const result: ImportResult = { total: 0, imported: 0, skipped: 0, errors: [], duration: '' };

    const worksheet = await this.loadWorksheet(fileBuffer);
    if (!worksheet) return { ...result, duration: '0s' };

    const colCompany = this.colIndex(mapping['companyName']);
    const colKind = this.colIndex(mapping['kind']);
    const colRefNo = this.colIndex(mapping['referenceNo']);
    const colCurrency = this.colIndex(mapping['currencyCode']);
    const colAmount = this.colIndex(mapping['amount']);
    const colDueDate = this.colIndex(mapping['dueDate']);
    const colNotes = this.colIndex(mapping['notes']);

    for (const [rowNumber, row] of this.iterRows(worksheet)) {
      const companyName = this.getCellValue(row, colCompany).trim();
      const kind = this.getCellValue(row, colKind).trim();
      const referenceNo = this.getCellValue(row, colRefNo).trim();
      const currencyCode = this.getCellValue(row, colCurrency).trim();
      const amountRaw = this.getCellValue(row, colAmount).trim();
      const dueDate = this.getCellValue(row, colDueDate).trim();

      if (this.isEmptyRow([companyName, referenceNo, amountRaw, dueDate])) continue;

      result.total++;

      if (!['receivable', 'payable'].includes(kind)) {
        result.errors.push({
          row: rowNumber,
          reason: `kind must be receivable|payable, got: "${kind}"`,
        });
        continue;
      }

      const amountNum = parseFloat(amountRaw.replace(',', '.'));
      if (isNaN(amountNum)) {
        result.errors.push({ row: rowNumber, reason: `amount is not a number: "${amountRaw}"` });
        continue;
      }

      if (!dueDate.match(/^\d{4}-\d{2}-\d{2}$/)) {
        result.errors.push({
          row: rowNumber,
          reason: `dueDate must be YYYY-MM-DD, got: "${dueDate}"`,
        });
        continue;
      }

      const row_data: BalanceImportRow = {
        companyName,
        kind: kind as BalanceImportRow['kind'],
        referenceNo,
        currencyCode: currencyCode || 'ILS',
        amount: amountRaw,
        dueDate,
        notes: this.getCellValue(row, colNotes).trim() || undefined,
      };

      if (!this.prismaService.connectionEnabled) {
        result.imported++;
        continue;
      }

      try {
        const company = await this.prismaService.crmCompany.findFirst({
          where: {
            tenantId,
            legalName: { contains: row_data.companyName, mode: 'insensitive' },
          },
          select: { id: true, legalName: true },
        });

        if (!company) {
          result.errors.push({
            row: rowNumber,
            reason: `company not found: "${row_data.companyName}"`,
          });
          continue;
        }

        // Idempotency: skip if entry with same referenceNo+kind already exists
        const existing = await this.prismaService.finBalanceEntry.findFirst({
          where: { referenceNo: row_data.referenceNo, kind: row_data.kind, tenantId },
          select: { id: true },
        });

        if (existing) {
          result.skipped++;
          continue;
        }

        await this.prismaService.$transaction(async (tx) => {
          const entryId = randomUUID();
          await tx.finBalanceEntry.create({
            data: {
            id: entryId,
            tenantId,
            companyId: company.id,
            companyName: company.legalName,
            kind: row_data.kind,
            referenceType: 'opening_balance',
            referenceNo: row_data.referenceNo,
            currencyCode: row_data.currencyCode,
            amount: row_data.amount,
            originalAmount: row_data.amount,
            openAmount: row_data.amount,
            settledAmount: 0,
            revision: 0,
            dueDate: row_data.dueDate,
            status: 'current',
            note: row_data.notes ?? '',
            },
          });
          await tx.finBalanceEvent.create({
            data: {
              id: randomUUID(),
              tenantId,
              balanceEntryId: entryId,
              eventType: 'obligation_created',
              signedAmount: row_data.amount,
              currencyCode: row_data.currencyCode,
              openAmountAfter: row_data.amount,
              sourceType: 'opening_balance',
              sourceId: entryId,
              sourceNo: row_data.referenceNo,
              actorName: 'migration_import',
              occurredAt: new Date(),
              detailJson: { imported: true, source: 'opening_balance' },
            },
          });
        });

        result.imported++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        result.errors.push({ row: rowNumber, reason: msg });
      }
    }

    result.duration = `${((Date.now() - start) / 1000).toFixed(1)}s`;
    return result;
  }

  // ─── getStatus ─────────────────────────────────────────────────────────────

  async getStatus(): Promise<MigrationStatus> {
    if (!this.prismaService.connectionEnabled) {
      return { companies: 0, products: 0, balanceEntries: 0, lastImportAt: null };
    }
    const tenantId = this.tenantContext.getTenantId();

    const [companies, products, balanceEntries, lastBalance] = await Promise.all([
      this.prismaService.crmCompany.count({ where: { tenantId } }),
      this.prismaService.catalogProduct.count({ where: { tenantId } }),
      this.prismaService.finBalanceEntry.count({ where: { tenantId } }),
      this.prismaService.finBalanceEntry.findFirst({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
    ]);

    return {
      companies,
      products,
      balanceEntries,
      lastImportAt: lastBalance?.createdAt.toISOString() ?? null,
    };
  }

  // ─── row iterator ──────────────────────────────────────────────────────────

  private *iterRows(worksheet: ExcelJS.Worksheet): Iterable<[number, ExcelJS.Row]> {
    const rows: Array<[number, ExcelJS.Row]> = [];
    worksheet.eachRow((row, rowNumber) => {
      rows.push([rowNumber, row]);
    });
    yield* rows;
  }
}

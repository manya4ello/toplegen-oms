import type { SupplierPriceSchedule } from '../procurement/supplier-price-tiers';
export interface ColumnMapping {
  priceTiers?: { layout: 'columns' | 'rows'; mode: SupplierPriceSchedule['mode']; columns: { quantity: string; price: string }[] };
  supplierCode: string | null;
  productName: string | null;
  unitPrice: string | null;
  currencyCode: string | null;
  moq: string | null;
  leadTimeDays: string | null;
  effectiveFromCol: string | null;
  effectiveUntilCol: string | null;
  headerRow: number;
  dataStartRow: number;
}

export interface ParsedPriceRow {
  priceSchedule?: SupplierPriceSchedule;
  rowNumber: number;
  supplierCode: string;
  productName: string;
  unitPrice: number;
  currencyCode: string;
  moq?: number;
  leadTimeDays?: number;
  effectiveFrom?: Date | null;
  effectiveUntil?: Date | null;
  validationErrors: string[];
}

export interface ParseResult {
  totalRows: number;
  validRows: ParsedPriceRow[];
  errorRows: Array<{ rowNumber: number; errors: string[] }>;
}

export interface UnmatchedItem {
  priceSchedule?: SupplierPriceSchedule;
  id: string;
  rowNumber: number;
  supplierCode: string;
  productName: string;
  unitPrice: number;
  currencyCode: string;
  effectiveFrom?: string | null;
  effectiveUntil?: string | null;
}

export interface LegacyUnmatchedItem {
  priceSchedule?: SupplierPriceSchedule;
  id?: string;
  rowNumber?: number;
  supplierCode: string;
  productName: string;
  unitPrice: number;
  currencyCode: string;
  effectiveFrom?: string | null;
  effectiveUntil?: string | null;
}

export interface PaginatedUnmatchedItems extends PagedResponse<UnmatchedItem> {
  supplierCompanyId: string;
}

export interface PriceListImportRecord {
  id: string;
  supplierCompanyId: string;
  supplierName: string;
  importedAt: string;
  fileName: string;
  status: string;
  totalRows: number;
  processedRows: number;
  progressPercent: number;
  matchedRows: number;
  unmatchedRows: number;
  errorRows: number;
  attemptCount: number;
  startedAt: string | null;
  completedAt: string | null;
  failureMessage: string | null;
}

export interface DurablePriceListArtifact {
  path: string;
  originalname: string;
  size: number;
}

export interface ImportPriceListBody {
  supplierCompanyId: string;
  supplierName: string;
  mappingJson: string;
}

export interface MatchUnmatchedItemBody {
  importId: string;
  unmatchedItemId?: string;
  supplierCode: string;
  productId: string;
  supplierCompanyId: string;
}

export interface CreateAndMatchUnmatchedItemBody {
  importId: string;
  unmatchedItemId?: string;
  supplierCode: string;
  supplierCompanyId: string;
  productName: string;
  sku: string;
  categoryId?: string;
}

export interface LinePriceItem {
  supplierCompanyId: string;
  priceSchedule?: SupplierPriceSchedule | null;
  productId: string;
  lastKnownPrice: string | null;
  lastPriceCurrencyCode: string | null;
  effectiveFrom: string | null;
  effectiveUntil: string | null;
}
import type { PagedResponse } from '../common/pagination';

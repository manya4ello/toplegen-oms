export interface ImportResult {
  total: number;
  imported: number;
  skipped: number;
  errors: Array<{ row: number; reason: string }>;
  duration: string;
}

export interface CompanyImportRow {
  legalName: string;
  displayName?: string;
  role: 'customer' | 'supplier' | 'dealer';
  taxId?: string;
  countryCode?: string;
  city?: string;
  managerName?: string;
  notes?: string;
}

export interface ProductImportRow {
  internalCode?: string;
  defaultName: string;
  brandName?: string;
  manufacturerName?: string;
  categoryName?: string;
  baseUomCode: string;
  description?: string;
}

export interface BalanceImportRow {
  companyName: string;
  kind: 'receivable' | 'payable';
  referenceNo: string;
  currencyCode: string;
  amount: string;
  dueDate: string;
  notes?: string;
}

export interface MigrationStatus {
  companies: number;
  products: number;
  balanceEntries: number;
  lastImportAt: string | null;
}

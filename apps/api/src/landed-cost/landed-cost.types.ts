export type CostType = 'freight' | 'customs' | 'insurance' | 'handling' | 'other';
export type DistributionMethod = 'by_value' | 'by_weight' | 'equal';
export type LinkedEntityType = 'shipment' | 'purchase_order';

export interface LandedCostEntryRecord {
  id: string;
  tenantId: string;
  linkedEntityType: LinkedEntityType;
  linkedEntityId: string;
  linkedEntityNo: string;
  costType: CostType;
  description: string;
  amount: string;
  currencyCode: string;
  distributionMethod: DistributionMethod;
  distributionMethodActual?: string;
  distributionWarning?: string;
  distributedJson: DistributedCostLine[] | null;
  notes: string | null;
  createdBy: string;
  createdAt: string;
  baseCurrencyCode?: string;
  baseAmount?: string | null;
  fxRate?: string | null;
  fxRateDate?: string | null;
  fxRateSource?: string | null;
  status?: 'active' | 'voided';
  revision?: number;
  allocations?: LandedCostAllocationRecord[];
}

export interface LandedCostAllocationRecord {
  id: string;
  lineKey: string;
  lineNo: number;
  productName: string;
  quantity: string;
  allocationBasis: string;
  allocationRatio: string;
  amount: string;
  currencyCode: string;
  baseAmount: string | null;
  baseCurrencyCode: string;
  salesOrderId: string | null;
  purchaseOrderId: string | null;
  purchaseOrderLineId: string | null;
  sourceSalesOrderLineId: string | null;
  productId: string | null;
}

export interface MarginSnapshotRecord {
  salesOrderId: string;
  currencyCode: string;
  revenueAmount: string | null;
  plannedCostAmount: string | null;
  expectedCostAmount: string | null;
  actualCostAmount: string | null;
  landedCostAmount: string | null;
  currencyEffectAmount: string | null;
  returnCreditAmount: string;
  plannedMarginAmount: string | null;
  expectedMarginAmount: string | null;
  actualMarginAmount: string | null;
  plannedMarginPct: string | null;
  expectedMarginPct: string | null;
  actualMarginPct: string | null;
  calculationState: 'available' | 'partial' | 'unavailable';
  unavailableReasons: string[];
  calculatedAt: string;
}

export interface DistributedCostLine {
  lineNo: number;
  productName: string;
  quantity: number;
  costShare: string;
  costPerUnit: string;
}

export interface LandedCostSummary {
  linkedEntityType: LinkedEntityType;
  linkedEntityId: string;
  linkedEntityNo: string;
  entries: LandedCostEntryRecord[];
  totalLandedCost: string;
  perLineSummary: LandedCostPerLine[];
  distributionWarnings: string[];
  baseCurrencyCode?: string;
  totalBaseLandedCost?: string | null;
  unavailableEntryCount?: number;
  marginSnapshot?: MarginSnapshotRecord | null;
}

export interface LandedCostPerLine {
  lineNo: number;
  productName: string;
  poUnitPrice: string;
  totalLandedCostPerUnit: string;
  landedCostAdded: string;
}

export interface CreateLandedCostEntryRequest {
  linkedEntityType: LinkedEntityType;
  linkedEntityId: string;
  linkedEntityNo: string;
  costType: CostType;
  description: string;
  amount: string;
  currencyCode: string;
  distributionMethod: DistributionMethod;
  notes?: string;
}

export interface EntityLine {
  lineNo: number;
  productName: string;
  quantity: number;
  unitPrice: string;
  weightKg?: number;
}

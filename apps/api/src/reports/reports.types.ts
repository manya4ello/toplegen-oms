export interface ReportsWorkspace {
  financialControl: {
    overdueReceivablesCount: number;
    overduePayablesCount: number;
    scheduledAdvancesCount: number;
    goodsObligationsCount: number;
    criticalFollowUpsCount: number;
    itemsWithoutOwnerCount: number;
    evidencePendingCount: number;
    readyForResolutionCount: number;
    candidateMatchCount: number;
  };
  operations: {
    activeShipmentsCount: number;
    shipmentsAwaitingReceiptCount: number;
    partialDeliveryCount: number;
    openAlertsCount: number;
  };
  sales: {
    openRfqsCount: number;
    quotationsPendingApprovalCount: number;
    openSalesOrdersCount: number;
  };
  headline: Array<{
    label: string;
    value: string;
    tone: 'neutral' | 'attention' | 'critical';
  }>;
  quickLinks: Array<{
    label: string;
    href: string;
    helper: string;
  }>;
}

export interface ReportFilter {
  dateFrom?: string; // ISO date YYYY-MM-DD
  dateTo?: string;
  managerName?: string;
  companyId?: string;
  companyName?: string;
}

// --- Report 1: Sales ---
export interface SalesReportLine {
  orderNo: string;
  customerName: string;
  managerName: string;
  confirmedAt: string;
  totalAmount: string;
  currencyCode: string;
  status: string;
}
export interface SalesReport {
  filter: ReportFilter;
  lines: SalesReportLine[];
  totals: Record<string, string>; // { USD: '12500.00', ILS: '45000.00' }
  generatedAt: string;
}

// --- Report 2: AR (receivables) ---
export interface ArReportLine {
  companyName: string;
  totalOwed: string;
  overdueAmount: string;
  oldestDueDate: string;
  currencyCode: string;
  followUpOwner: string | null;
}
export interface ArReport {
  filter: ReportFilter;
  lines: ArReportLine[];
  totalOwed: string;
  totalOverdue: string;
  generatedAt: string;
}

// --- Report 3: AP (payables) ---
export interface ApReportLine {
  companyName: string;
  totalOwed: string;
  overdueAmount: string;
  oldestDueDate: string;
  currencyCode: string;
}
export interface ApReport {
  filter: ReportFilter;
  lines: ApReportLine[];
  generatedAt: string;
}

// --- Report 4: Shipment delays ---
export interface ShipmentDelayLine {
  orderNo: string;
  customerName: string;
  managerName: string;
  promisedDate: string;
  daysOverdue: number;
  shipmentStatus: string;
}
export interface ShipmentDelayReport {
  lines: ShipmentDelayLine[];
  generatedAt: string;
}

// --- Report 5: Open obligations ---
export interface OpenObligationLine {
  orderNo: string;
  customerName: string;
  productName: string;
  openQty: number;
  uom: string;
  promisedDate: string;
}
export interface OpenObligationsReport {
  lines: OpenObligationLine[];
  generatedAt: string;
}

// --- Report 6: RFQ conversion ---
export interface RfqConversionReport {
  filter: ReportFilter;
  total: number;
  inProgress: number;
  won: number;
  lost: number;
  conversionRate: string; // "34.5%"
  averageResponseHours: string;
  generatedAt: string;
}

// --- QB Export ---
export type QbExportType = 'invoice' | 'bill' | 'payment';

export interface QbExportFilter {
  dateFrom?: string;   // YYYY-MM-DD
  dateTo?: string;
  type: QbExportType;
}

// --- Report 7: Margin plan vs actual ---
export interface MarginReportLine {
  orderNo: string;
  customerName: string;
  managerName: string;
  confirmedAt: string;
  totalAmount: string;
  currencyCode: string;
  baseCurrencyCode: string | null;
  revenueAmount: string | null;
  plannedCostAmount: string | null;
  expectedCostAmount: string | null;
  actualCostAmount: string | null;
  landedCostAmount: string | null;
  currencyEffectAmount: string | null;
  returnCreditAmount: string | null;
  plannedMarginPct: number | null;
  expectedMarginPct: number | null;
  actualMarginPct: number | null;
  deviation: number | null; // actualMarginPct - plannedMarginPct
  hasLandedCost: boolean;
  calculationState: 'available' | 'partial' | 'unavailable';
  unavailableReasons: string[];
  calculatedAt: string | null;
}

export type ManagementDataState = 'available' | 'partial' | 'unavailable';

export interface ManagementPictureQuery extends ReportFilter {
  workLimit: number;
  workOffset: number;
  portfolioLimit: number;
  portfolioOffset: number;
  processKey?: string;
  responsibleRoleCode?: string;
  responsibleUserId?: string;
  dueFrom?: string;
  dueTo?: string;
  waitingPartyType?: 'customer' | 'supplier' | 'internal' | 'system' | 'other';
  exception?: boolean;
  overdue?: boolean;
  minMarginPct?: number;
  maxMarginPct?: number;
  search?: string;
}

export interface ManagementLineage {
  state: ManagementDataState;
  generatedAt: string;
  freshnessAt: string | null;
  stale: boolean;
  unavailableReasons: string[];
  sources: Array<{
    code: string;
    label: string;
    drilldownHref: string;
  }>;
}

export interface ManagementMoneyTotal {
  currencyCode: string;
  amount: string;
}

export interface ManagementQuantityTotal {
  uom: string;
  quantity: number;
}

export interface ManagementPicture {
  filter: ManagementPictureQuery;
  generatedAt: string;
  openWork: {
    lineage: ManagementLineage;
    total: number;
    limit: number;
    offset: number;
    summary: {
      total: number;
      open: number;
      waiting: number;
      overdue: number;
      stale: number;
      exceptions: number;
      uncontrolled: number;
    };
    items: Array<{
      id: string;
      taskNo: string;
      title: string;
      status: string;
      priority: string;
      processKey: string | null;
      responsibleRoleCode: string | null;
      assigneeName: string | null;
      waitingPartyType: string | null;
      waitingPartyName: string | null;
      waitingReason: string | null;
      dueDate: string | null;
      isOverdue: boolean;
      isException: boolean;
      exceptionReason: string | null;
      nextAction: string | null;
      companyName: string | null;
    }>;
  };
  orderIntake: {
    lineage: ManagementLineage;
    count: number;
    nativeTotals: ManagementMoneyTotal[];
    baseCurrencyCode: string;
    baseRevenueAmount: string | null;
    avgPlannedMarginPct: number | null;
    avgExpectedMarginPct: number | null;
    avgActualMarginPct: number | null;
  };
  unshippedPortfolio: {
    lineage: ManagementLineage;
    total: number;
    /** Past-due open commitments across the whole filtered portfolio, not just
     *  the current page — the top-level Overdue KPI counts tasks, so a late
     *  sales order never reached it (BUG-191). */
    overdueCount: number;
    limit: number;
    offset: number;
    nativeTotals: ManagementMoneyTotal[];
    items: Array<{
      id: string;
      orderNo: string;
      customerName: string;
      status: string;
      ageDays: number;
      promisedDate: string;
      overdue: boolean;
      amount: string;
      currencyCode: string;
      marginState: ManagementDataState;
      plannedMarginPct: number | null;
      expectedMarginPct: number | null;
      actualMarginPct: number | null;
      calculatedAt: string | null;
    }>;
  };
  workingCapital: {
    lineage: ManagementLineage;
    stages: Array<{
      code:
        | 'ordered_not_shipped'
        | 'in_transit'
        | 'received_allocated'
        | 'free_stock'
        | 'slow_or_excess_stock';
      state: ManagementDataState;
      itemCount: number;
      quantities: ManagementQuantityTotal[];
      nativeAmounts: ManagementMoneyTotal[];
      unavailableReasons: string[];
      drilldownHref: string;
    }>;
  };
  receivables: {
    lineage: ManagementLineage;
    nativeTotals: ManagementMoneyTotal[];
    overdueNativeTotals: ManagementMoneyTotal[];
    items: Array<{
      id: string;
      referenceNo: string;
      customerName: string;
      dueDate: string;
      overdue: boolean;
      openAmount: string;
      currencyCode: string;
      owner: string | null;
      relatedOpenWorkCount: number;
    }>;
  };
  vatRecovery: {
    lineage: ManagementLineage;
    enabled: boolean;
    stages: Array<{
      status: string;
      itemCount: number;
      nativeTotals: ManagementMoneyTotal[];
    }>;
  };
  liquidity: {
    lineage: ManagementLineage;
    state: ManagementDataState;
    baseCurrencyCode: string;
    totalBaseAmount: string | null;
    accounts: Array<{
      id: string;
      accountName: string;
      accountType: 'bank' | 'cash';
      currencyCode: string;
      balanceAmount: string | null;
      baseAmount: string | null;
      status: 'available' | 'unavailable';
      source: string;
      freshnessAt: string;
      stale: boolean;
      unavailableReason: string | null;
    }>;
  };
  margin: {
    lineage: ManagementLineage;
    avgPlannedMarginPct: number | null;
    avgExpectedMarginPct: number | null;
    avgActualMarginPct: number | null;
    partialCount: number;
    unavailableCount: number;
    ordersCount: number;
  };
  interventions: {
    lineage: ManagementLineage;
    total: number;
    byCause: Array<{
      cause:
        | 'product_failure'
        | 'missing_automation'
        | 'insufficient_permissions'
        | 'poor_model_output'
        | 'manager_decision';
      count: number;
    }>;
    evidence: Array<{
      sourceType: 'capture' | 'ai_execution';
      sourceId: string;
      cause: string;
      occurredAt: string;
    }>;
  };
  measurement: {
    lineage: ManagementLineage;
    window: { from: string; to: string };
    metrics: Array<{
      code: string;
      state: ManagementDataState;
      value: number | null;
      unit: string;
      unavailableReason: string | null;
      sampleSize: number | null;
    }>;
    managementPictureReadiness: {
      state: ManagementDataState;
      value: number;
      availableSections: number;
      requiredSections: number;
      unavailableSections: string[];
    };
  };
}

export interface MarginReport {
  filter: ReportFilter;
  lines: MarginReportLine[];
  avgPlannedMarginPct: number | null;
  avgExpectedMarginPct: number | null;
  avgActualMarginPct: number | null;
  partialCount: number;
  unavailableCount: number;
  generatedAt: string;
}

// --- Dashboard widgets ---
export interface DashboardWidgets {
  openRfqsCount: number;
  overdueRfqsCount: number;
  openOrdersCount: number;
  overduePaymentsInCount: number;
  overduePaymentsOutCount: number;
  activeAlertsCount: number;
  shipmentsInTransitCount: number;
  totalArIls: number;
  totalApIls: number;
}

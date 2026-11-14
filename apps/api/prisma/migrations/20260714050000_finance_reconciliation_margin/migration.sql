-- U18: authoritative finance event ledger, reconciliation concurrency fences,
-- normalized landed-cost allocations, VAT recovery, liquidity, and margin snapshots.

ALTER TABLE "fin_balance_entries"
  ADD COLUMN "originalAmount" DECIMAL(18,2),
  ADD COLUMN "openAmount" DECIMAL(18,2),
  ADD COLUMN "settledAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0;

UPDATE "fin_balance_entries"
SET
  "originalAmount" = CASE
    WHEN regexp_replace("amount", '[^0-9.-]', '', 'g') ~ '^-?[0-9]+(\.[0-9]+)?$'
      THEN regexp_replace("amount", '[^0-9.-]', '', 'g')::DECIMAL(18,2)
    ELSE 0
  END,
  "openAmount" = CASE
    WHEN regexp_replace("amount", '[^0-9.-]', '', 'g') ~ '^-?[0-9]+(\.[0-9]+)?$'
      THEN regexp_replace("amount", '[^0-9.-]', '', 'g')::DECIMAL(18,2)
    ELSE 0
  END;

ALTER TABLE "fin_balance_entries"
  ALTER COLUMN "originalAmount" SET NOT NULL,
  ALTER COLUMN "openAmount" SET NOT NULL,
  ADD CONSTRAINT "fin_balance_amounts_nonnegative"
    CHECK ("originalAmount" >= 0 AND "openAmount" >= 0 AND "settledAmount" >= 0),
  ADD CONSTRAINT "fin_balance_open_not_over_original"
    CHECK ("openAmount" <= "originalAmount");

CREATE TABLE "fin_balance_operations" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "balanceEntryId" UUID NOT NULL,
  "actorUserId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "operationKeyHash" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "expectedRevision" INTEGER,
  "responseJson" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fin_balance_operations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "fin_balance_events" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "balanceEntryId" UUID NOT NULL,
  "operationId" UUID,
  "eventType" TEXT NOT NULL,
  "signedAmount" DECIMAL(18,2) NOT NULL,
  "currencyCode" TEXT NOT NULL,
  "openAmountAfter" DECIMAL(18,2) NOT NULL,
  "sourceType" TEXT NOT NULL,
  "sourceId" TEXT NOT NULL,
  "sourceNo" TEXT,
  "sourceFiscalDocumentId" UUID,
  "sourceReturnId" UUID,
  "evidenceDocumentId" UUID,
  "evidenceDocumentNo" TEXT,
  "actorUserId" UUID,
  "actorName" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "detailJson" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fin_balance_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fin_balance_event_open_nonnegative" CHECK ("openAmountAfter" >= 0)
);

CREATE TABLE "fin_balance_discrepancies" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "balanceEntryId" UUID NOT NULL,
  "openedOperationId" UUID NOT NULL,
  "resolvedOperationId" UUID,
  "discrepancyType" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "description" TEXT NOT NULL,
  "owner" TEXT NOT NULL,
  "resolution" TEXT,
  "evidenceDocumentId" UUID,
  "evidenceDocumentNo" TEXT,
  "openedByUserId" UUID NOT NULL,
  "openedByName" TEXT NOT NULL,
  "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedByUserId" UUID,
  "resolvedByName" TEXT,
  "resolvedAt" TIMESTAMP(3),
  "revision" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "fin_balance_discrepancies_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "fin_balance_operation_dedup"
  ON "fin_balance_operations"("tenantId", "actorUserId", "balanceEntryId", "kind", "operationKeyHash");
CREATE INDEX "fin_balance_operation_entry_idx"
  ON "fin_balance_operations"("tenantId", "balanceEntryId", "createdAt");
CREATE UNIQUE INDEX "fin_balance_events_operation_key" ON "fin_balance_events"("operationId");
CREATE UNIQUE INDEX "fin_balance_events_source_key"
  ON "fin_balance_events"("tenantId", "eventType", "sourceType", "sourceId");
CREATE INDEX "fin_balance_events_entry_idx"
  ON "fin_balance_events"("tenantId", "balanceEntryId", "occurredAt");
CREATE INDEX "fin_balance_events_fiscal_idx"
  ON "fin_balance_events"("tenantId", "sourceFiscalDocumentId");
CREATE INDEX "fin_balance_events_return_idx"
  ON "fin_balance_events"("tenantId", "sourceReturnId");
CREATE UNIQUE INDEX "fin_balance_discrepancy_open_op" ON "fin_balance_discrepancies"("openedOperationId");
CREATE UNIQUE INDEX "fin_balance_discrepancy_resolve_op" ON "fin_balance_discrepancies"("resolvedOperationId");
CREATE INDEX "fin_balance_discrepancy_entry_idx"
  ON "fin_balance_discrepancies"("tenantId", "balanceEntryId", "status");
CREATE INDEX "fin_balance_discrepancy_owner_idx"
  ON "fin_balance_discrepancies"("tenantId", "owner", "status");

ALTER TABLE "fin_balance_operations"
  ADD CONSTRAINT "fin_balance_operations_entry_fkey"
  FOREIGN KEY ("balanceEntryId") REFERENCES "fin_balance_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fin_balance_events"
  ADD CONSTRAINT "fin_balance_events_entry_fkey"
  FOREIGN KEY ("balanceEntryId") REFERENCES "fin_balance_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "fin_balance_events_operation_fkey"
  FOREIGN KEY ("operationId") REFERENCES "fin_balance_operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "fin_balance_events_fiscal_fkey"
  FOREIGN KEY ("sourceFiscalDocumentId") REFERENCES "fiscal_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "fin_balance_events_return_fkey"
  FOREIGN KEY ("sourceReturnId") REFERENCES "return_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "fin_balance_discrepancies"
  ADD CONSTRAINT "fin_balance_discrepancies_entry_fkey"
  FOREIGN KEY ("balanceEntryId") REFERENCES "fin_balance_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "fin_balance_discrepancies_open_op_fkey"
  FOREIGN KEY ("openedOperationId") REFERENCES "fin_balance_operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "fin_balance_discrepancies_resolve_op_fkey"
  FOREIGN KEY ("resolvedOperationId") REFERENCES "fin_balance_operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO "fin_balance_events" (
  "id", "tenantId", "balanceEntryId", "eventType", "signedAmount", "currencyCode",
  "openAmountAfter", "sourceType", "sourceId", "sourceNo", "actorName", "occurredAt", "detailJson"
)
SELECT
  gen_random_uuid(), "tenantId", "id", 'obligation_created', "originalAmount", "currencyCode",
  "openAmount",
  CASE WHEN "sourceSalesOrderId" IS NOT NULL THEN 'sales_order' ELSE 'purchase_order' END,
  COALESCE("sourceSalesOrderId"::TEXT, "sourcePurchaseOrderId"::TEXT),
  "referenceNo", 'migration-95', "createdAt", jsonb_build_object('backfilled', true)
FROM "fin_balance_entries"
WHERE "sourceSalesOrderId" IS NOT NULL OR "sourcePurchaseOrderId" IS NOT NULL;

ALTER TABLE "landed_cost_entries"
  ADD COLUMN "createdByUserId" UUID,
  ADD COLUMN "operationKeyHash" TEXT,
  ADD COLUMN "requestHash" TEXT,
  ADD COLUMN "baseCurrencyCode" TEXT NOT NULL DEFAULT 'ILS',
  ADD COLUMN "baseAmount" DECIMAL(18,2),
  ADD COLUMN "fxRate" DECIMAL(18,8),
  ADD COLUMN "fxRateDate" DATE,
  ADD COLUMN "fxRateSource" TEXT,
  ADD COLUMN "sourceEvidenceJson" JSONB,
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "voidedAt" TIMESTAMP(3),
  ADD COLUMN "voidedByUserId" UUID;

UPDATE "landed_cost_entries"
SET "baseAmount" = "amount", "fxRate" = 1, "fxRateDate" = "createdAt"::DATE, "fxRateSource" = 'identity'
WHERE "currencyCode" = 'ILS';

CREATE UNIQUE INDEX "landed_cost_operation_dedup"
  ON "landed_cost_entries"("tenantId", "createdByUserId", "operationKeyHash");
CREATE INDEX "landed_cost_status_idx" ON "landed_cost_entries"("tenantId", "status", "createdAt");

CREATE TABLE "landed_cost_allocations" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "landedCostEntryId" UUID NOT NULL,
  "salesOrderId" UUID,
  "purchaseOrderId" UUID,
  "purchaseOrderLineId" UUID,
  "sourceSalesOrderLineId" TEXT,
  "productId" UUID,
  "lineKey" TEXT NOT NULL,
  "lineNo" INTEGER NOT NULL,
  "productName" TEXT NOT NULL,
  "quantity" DECIMAL(18,6) NOT NULL,
  "allocationBasis" TEXT NOT NULL,
  "allocationRatio" DECIMAL(18,10) NOT NULL,
  "amount" DECIMAL(18,2) NOT NULL,
  "currencyCode" TEXT NOT NULL,
  "baseAmount" DECIMAL(18,2),
  "baseCurrencyCode" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "landed_cost_allocations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "landed_cost_allocation_line_key"
  ON "landed_cost_allocations"("tenantId", "landedCostEntryId", "lineKey");
CREATE INDEX "landed_cost_allocation_order_idx"
  ON "landed_cost_allocations"("tenantId", "salesOrderId");
CREATE INDEX "landed_cost_allocation_po_idx"
  ON "landed_cost_allocations"("tenantId", "purchaseOrderId", "purchaseOrderLineId");
ALTER TABLE "landed_cost_allocations"
  ADD CONSTRAINT "landed_cost_allocations_entry_fkey"
  FOREIGN KEY ("landedCostEntryId") REFERENCES "landed_cost_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "landed_cost_allocations_sales_order_fkey"
  FOREIGN KEY ("salesOrderId") REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "landed_cost_allocations_purchase_order_fkey"
  FOREIGN KEY ("purchaseOrderId") REFERENCES "proc_purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "fin_margin_snapshots" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "salesOrderId" UUID NOT NULL,
  "currencyCode" TEXT NOT NULL,
  "revenueAmount" DECIMAL(18,2) NOT NULL,
  "plannedCostAmount" DECIMAL(18,2),
  "expectedCostAmount" DECIMAL(18,2),
  "actualCostAmount" DECIMAL(18,2),
  "landedCostAmount" DECIMAL(18,2),
  "currencyEffectAmount" DECIMAL(18,2),
  "returnCreditAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "plannedMarginAmount" DECIMAL(18,2),
  "expectedMarginAmount" DECIMAL(18,2),
  "actualMarginAmount" DECIMAL(18,2),
  "plannedMarginPct" DECIMAL(9,4),
  "expectedMarginPct" DECIMAL(9,4),
  "actualMarginPct" DECIMAL(9,4),
  "calculationState" TEXT NOT NULL,
  "unavailableReasonsJson" JSONB,
  "evidenceJson" JSONB NOT NULL,
  "calculatedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "fin_margin_snapshots_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fin_margin_snapshots_sales_order_key" ON "fin_margin_snapshots"("salesOrderId");
CREATE INDEX "fin_margin_snapshots_calculated_idx" ON "fin_margin_snapshots"("tenantId", "calculatedAt");
CREATE INDEX "fin_margin_snapshots_state_idx" ON "fin_margin_snapshots"("tenantId", "calculationState");
ALTER TABLE "fin_margin_snapshots"
  ADD CONSTRAINT "fin_margin_snapshots_sales_order_fkey"
  FOREIGN KEY ("salesOrderId") REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "fin_vat_recoveries" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "sourceFiscalDocumentId" UUID NOT NULL,
  "sourcePurchaseOrderId" UUID,
  "companyId" UUID,
  "status" TEXT NOT NULL,
  "currencyCode" TEXT NOT NULL,
  "vatAmount" DECIMAL(18,2),
  "source" TEXT NOT NULL,
  "sourceReference" TEXT NOT NULL,
  "sourceFreshAt" TIMESTAMP(3),
  "unavailableReason" TEXT,
  "submittedAt" TIMESTAMP(3),
  "confirmedAt" TIMESTAMP(3),
  "expectedAt" TIMESTAMP(3),
  "receivedAt" TIMESTAMP(3),
  "revision" INTEGER NOT NULL DEFAULT 1,
  "evidenceJson" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "fin_vat_recoveries_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fin_vat_recoveries_fiscal_key" ON "fin_vat_recoveries"("sourceFiscalDocumentId");
CREATE INDEX "fin_vat_recoveries_state_idx" ON "fin_vat_recoveries"("tenantId", "status", "updatedAt");
CREATE INDEX "fin_vat_recoveries_company_idx" ON "fin_vat_recoveries"("tenantId", "companyId");
ALTER TABLE "fin_vat_recoveries"
  ADD CONSTRAINT "fin_vat_recoveries_fiscal_fkey"
  FOREIGN KEY ("sourceFiscalDocumentId") REFERENCES "fiscal_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "fin_vat_recoveries_purchase_order_fkey"
  FOREIGN KEY ("sourcePurchaseOrderId") REFERENCES "proc_purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "fin_liquidity_snapshots" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "sourceSnapshotKey" TEXT NOT NULL,
  "accountKey" TEXT NOT NULL,
  "accountName" TEXT NOT NULL,
  "accountType" TEXT NOT NULL,
  "currencyCode" TEXT NOT NULL,
  "balanceAmount" DECIMAL(18,2),
  "baseAmount" DECIMAL(18,2),
  "baseCurrencyCode" TEXT NOT NULL DEFAULT 'ILS',
  "status" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "capturedAt" TIMESTAMP(3) NOT NULL,
  "sourceFreshAt" TIMESTAMP(3),
  "unavailableReason" TEXT,
  "evidenceJson" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fin_liquidity_snapshots_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fin_liquidity_snapshot_source_key"
  ON "fin_liquidity_snapshots"("tenantId", "source", "sourceSnapshotKey");
CREATE INDEX "fin_liquidity_snapshot_account_idx"
  ON "fin_liquidity_snapshots"("tenantId", "accountKey", "capturedAt" DESC);
CREATE INDEX "fin_liquidity_snapshot_status_idx"
  ON "fin_liquidity_snapshots"("tenantId", "status", "capturedAt" DESC);

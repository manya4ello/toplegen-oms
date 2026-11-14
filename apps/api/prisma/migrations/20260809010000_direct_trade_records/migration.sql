CREATE TABLE "proc_direct_trade_records" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "recordNo" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'historical_completed',
    "status" TEXT NOT NULL DEFAULT 'recorded',
    "supplierCompanyId" UUID,
    "supplierCompanyName" TEXT NOT NULL,
    "customerCompanyId" UUID,
    "customerCompanyName" TEXT,
    "purchaseReference" TEXT,
    "purchaseDate" TIMESTAMP(3),
    "purchaseCurrencyCode" TEXT NOT NULL,
    "purchaseGoodsAmount" DECIMAL(18,2),
    "purchaseAdditionalCost" DECIMAL(18,2),
    "purchaseTotalAmount" DECIMAL(18,2),
    "saleReference" TEXT,
    "saleDate" TIMESTAMP(3),
    "saleCurrencyCode" TEXT,
    "saleTotalAmount" DECIMAL(18,2),
    "incoterm" TEXT,
    "carrierName" TEXT,
    "trackingRef" TEXT,
    "linesJson" JSONB NOT NULL,
    "notes" TEXT,
    "sourceThreadId" UUID,
    "sourceMessageId" UUID,
    "sourceActivityId" UUID,
    "createdByUserId" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "operationKeyHash" TEXT,
    "requestHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proc_direct_trade_records_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "proc_direct_trade_records_tenantId_recordNo_key"
ON "proc_direct_trade_records"("tenantId", "recordNo");

CREATE UNIQUE INDEX "proc_direct_trade_records_operation_key"
ON "proc_direct_trade_records"("tenantId", "createdByUserId", "operationKeyHash");

CREATE INDEX "proc_direct_trade_records_tenantId_createdAt_idx"
ON "proc_direct_trade_records"("tenantId", "createdAt" DESC);

CREATE INDEX "proc_direct_trade_records_tenantId_mode_status_idx"
ON "proc_direct_trade_records"("tenantId", "mode", "status");

CREATE INDEX "proc_direct_trade_records_tenantId_supplierCompanyId_idx"
ON "proc_direct_trade_records"("tenantId", "supplierCompanyId");

CREATE INDEX "proc_direct_trade_records_tenantId_customerCompanyId_idx"
ON "proc_direct_trade_records"("tenantId", "customerCompanyId");

CREATE INDEX "proc_direct_trade_records_tenantId_trackingRef_idx"
ON "proc_direct_trade_records"("tenantId", "trackingRef");

CREATE INDEX "proc_direct_trade_records_tenantId_sourceMessageId_idx"
ON "proc_direct_trade_records"("tenantId", "sourceMessageId");

-- FEAT-135 step 1: reconciliation-act adjustments recorded beside the balance.
--
-- Deliberately standalone: no foreign key to fin_balance_entries and no effect
-- on open_amount, so the AR/AP roll-up remains a pure snapshot. Whether an
-- adjustment should reduce the balance itself is an accounting decision that
-- has not been taken; recording it beside the balance keeps that door open.
CREATE TABLE "fin_balance_adjustments" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "companyId" UUID NOT NULL,
    "companyName" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "documentDate" TEXT NOT NULL,
    "documentRef" TEXT,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'recorded',
    "voidedAt" TIMESTAMP(3),
    "voidedByUserId" UUID,
    "voidedByName" TEXT,
    "voidReason" TEXT,
    "createdByUserId" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "operationKeyHash" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fin_balance_adjustments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "fin_balance_adjustments_tenantId_createdByUserId_operationK_key"
    ON "fin_balance_adjustments"("tenantId", "createdByUserId", "operationKeyHash");

CREATE INDEX "fin_balance_adjustments_tenantId_companyId_documentDate_idx"
    ON "fin_balance_adjustments"("tenantId", "companyId", "documentDate" DESC);

CREATE INDEX "fin_balance_adjustments_tenantId_status_idx"
    ON "fin_balance_adjustments"("tenantId", "status");

ALTER TABLE "fin_balance_adjustments"
    ADD CONSTRAINT "fin_balance_adjustments_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "crm_companies"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

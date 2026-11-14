ALTER TABLE "price_list_imports"
  ADD COLUMN "processedRows" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "artifactPath" TEXT,
  ADD COLUMN "artifactSize" INTEGER,
  ADD COLUMN "artifactSha256" TEXT,
  ADD COLUMN "actorUserId" TEXT,
  ADD COLUMN "actorLogin" TEXT,
  ADD COLUMN "completionAuditEventId" UUID,
  ADD COLUMN "attemptCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "leaseToken" UUID,
  ADD COLUMN "leaseUntil" TIMESTAMP(3),
  ADD COLUMN "startedAt" TIMESTAMP(3),
  ADD COLUMN "completedAt" TIMESTAMP(3),
  ADD COLUMN "failureMessage" TEXT;

CREATE INDEX "price_list_imports_status_leaseUntil_importedAt_idx"
  ON "price_list_imports"("status", "leaseUntil", "importedAt");

CREATE TABLE "price_list_import_staged_prices" (
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "importId" UUID NOT NULL,
  "linkId" UUID NOT NULL,
  "supplierCompanyId" UUID NOT NULL,
  "unitPrice" DECIMAL(18, 6) NOT NULL,
  "currencyCode" TEXT NOT NULL,
  "moq" DECIMAL(18, 4),
  "moqPresent" BOOLEAN NOT NULL,
  "leadTimeDays" INTEGER,
  "leadTimePresent" BOOLEAN NOT NULL,
  "effectiveFrom" TIMESTAMP(3),
  "effectiveUntil" TIMESTAMP(3),
  "sourceRowNumber" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "price_list_import_staged_prices_pkey"
    PRIMARY KEY ("importId", "linkId"),
  CONSTRAINT "price_list_import_staged_prices_importId_fkey"
    FOREIGN KEY ("importId") REFERENCES "price_list_imports"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "price_list_import_staged_prices_tenantId_importId_idx"
  ON "price_list_import_staged_prices"("tenantId", "importId");

CREATE INDEX "price_list_import_staged_prices_tenantId_supplierCompanyId_idx"
  ON "price_list_import_staged_prices"("tenantId", "supplierCompanyId");

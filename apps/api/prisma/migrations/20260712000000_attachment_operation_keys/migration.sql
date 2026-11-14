BEGIN;

ALTER TABLE "attachments"
  ADD COLUMN "operationKeyHash" TEXT,
  ADD COLUMN "operationRequestHash" TEXT,
  ADD COLUMN "contentHash" TEXT,
  ADD COLUMN "uploadState" TEXT NOT NULL DEFAULT 'ready',
  ADD COLUMN "uploadLeaseToken" TEXT,
  ADD COLUMN "uploadLeaseUntil" TIMESTAMP(3);

CREATE INDEX "attachments_tenantId_uploadState_uploadLeaseUntil_idx"
  ON "attachments"("tenantId", "uploadState", "uploadLeaseUntil");

CREATE UNIQUE INDEX "attachments_tenantId_uploadedByUserId_operationKeyHash_key"
  ON "attachments"("tenantId", "uploadedByUserId", "operationKeyHash");

COMMIT;

-- Add requesterCompanyId to sales_quotations for reliable portal filtering
-- (replaces string-based requesterCompanyName matching which can collide)

ALTER TABLE "sales_quotations" ADD COLUMN "requesterCompanyId" UUID;
CREATE INDEX "sales_quotations_requesterCompanyId_idx" ON "sales_quotations"("requesterCompanyId");

-- Backfill from linked RFQ's requesterCompanyId where available
UPDATE "sales_quotations" sq
SET "requesterCompanyId" = r."requesterCompanyId"
FROM "sales_rfqs" r
WHERE sq."linkedRfqId" = r."id"
  AND r."requesterCompanyId" IS NOT NULL
  AND sq."requesterCompanyId" IS NULL;

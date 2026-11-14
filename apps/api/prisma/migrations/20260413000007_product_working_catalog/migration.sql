-- Working catalog model: MPN, cost/msrp prices, lifecycle status, completeness

ALTER TABLE "catalog_products" ADD COLUMN "manufacturerPartNumber" TEXT;
ALTER TABLE "catalog_products" ADD COLUMN "costPrice" DECIMAL(18,6);
ALTER TABLE "catalog_products" ADD COLUMN "costCurrencyCode" TEXT;
ALTER TABLE "catalog_products" ADD COLUMN "msrpPrice" DECIMAL(18,6);
ALTER TABLE "catalog_products" ADD COLUMN "msrpCurrencyCode" TEXT;
ALTER TABLE "catalog_products" ADD COLUMN "lifecycleStatus" TEXT NOT NULL DEFAULT 'active';
ALTER TABLE "catalog_products" ADD COLUMN "completenessScore" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "catalog_products" ADD COLUMN "usageCount" INTEGER NOT NULL DEFAULT 0;

-- Existing products default to 'active' (they were already in use)
-- New products from RFQ/import will start as 'candidate'

CREATE INDEX "catalog_products_manufacturerPartNumber_idx" ON "catalog_products"("manufacturerPartNumber");
CREATE INDEX "catalog_products_lifecycleStatus_idx" ON "catalog_products"("lifecycleStatus");

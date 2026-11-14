-- Pricing engine: contours, tiers, brand discounts, margin floors, contract prices, calculation log

ALTER TABLE "tenants" ADD COLUMN "globalMinMarginPct" DECIMAL(5,2);
ALTER TABLE "crm_companies" ADD COLUMN "pricingTierId" UUID;

CREATE TABLE "pricing_contours" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    CONSTRAINT "pricing_contours_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "pricing_contours_tenantId_code_key" ON "pricing_contours"("tenantId", "code");
CREATE INDEX "pricing_contours_tenantId_idx" ON "pricing_contours"("tenantId");

CREATE TABLE "pricing_tiers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contourId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "pricing_tiers_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "pricing_tiers_contourId_idx" ON "pricing_tiers"("contourId");
ALTER TABLE "pricing_tiers" ADD CONSTRAINT "pricing_tiers_contourId_fkey"
    FOREIGN KEY ("contourId") REFERENCES "pricing_contours"("id") ON DELETE CASCADE;

CREATE TABLE "brand_tier_discounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" TEXT NOT NULL,
    "tierId" UUID NOT NULL,
    "brandName" TEXT,
    "discountPct" DECIMAL(5,2) NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "brand_tier_discounts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "brand_tier_discounts_tenantId_tierId_brandName_key"
    ON "brand_tier_discounts"("tenantId", "tierId", "brandName");
CREATE INDEX "brand_tier_discounts_tenantId_idx" ON "brand_tier_discounts"("tenantId");
CREATE INDEX "brand_tier_discounts_tierId_idx" ON "brand_tier_discounts"("tierId");
ALTER TABLE "brand_tier_discounts" ADD CONSTRAINT "brand_tier_discounts_tierId_fkey"
    FOREIGN KEY ("tierId") REFERENCES "pricing_tiers"("id") ON DELETE CASCADE;

CREATE TABLE "supplier_margin_floors" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" TEXT NOT NULL,
    "supplierCompanyId" UUID NOT NULL,
    "minMarginPct" DECIMAL(5,2) NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "supplier_margin_floors_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "supplier_margin_floors_tenantId_supplierCompanyId_key"
    ON "supplier_margin_floors"("tenantId", "supplierCompanyId");
CREATE INDEX "supplier_margin_floors_tenantId_idx" ON "supplier_margin_floors"("tenantId");

CREATE TABLE "contract_prices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" TEXT NOT NULL,
    "companyId" UUID NOT NULL,
    "productId" UUID,
    "brandName" TEXT,
    "discountPct" DECIMAL(5,2),
    "fixedPrice" DECIMAL(18,6),
    "fixedCurrency" TEXT,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "notes" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "contract_prices_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "contract_prices_tenantId_idx" ON "contract_prices"("tenantId");
CREATE INDEX "contract_prices_companyId_idx" ON "contract_prices"("companyId");
CREATE INDEX "contract_prices_tenantId_companyId_productId_idx"
    ON "contract_prices"("tenantId", "companyId", "productId");

CREATE TABLE "price_calculation_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" TEXT NOT NULL,
    "productId" TEXT,
    "companyId" TEXT,
    "inputMsrp" DECIMAL(18,6) NOT NULL,
    "inputCost" DECIMAL(18,6),
    "tierDiscount" DECIMAL(5,2),
    "contractDiscount" DECIMAL(5,2),
    "finalPrice" DECIMAL(18,6) NOT NULL,
    "marginPct" DECIMAL(5,2),
    "marginFloorPct" DECIMAL(5,2),
    "floorBreached" BOOLEAN NOT NULL DEFAULT false,
    "overridePrice" DECIMAL(18,6),
    "overrideBy" TEXT,
    "overrideReason" TEXT,
    "stepsJson" JSONB NOT NULL,
    "calculatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "price_calculation_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "price_calculation_logs_tenantId_idx" ON "price_calculation_logs"("tenantId");
CREATE INDEX "price_calculation_logs_companyId_idx" ON "price_calculation_logs"("companyId");
CREATE INDEX "price_calculation_logs_calculatedAt_idx" ON "price_calculation_logs"("calculatedAt");

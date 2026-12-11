-- Existing scalar prices and historical commercial documents retain their recorded values.
ALTER TABLE "proc_supplier_response_revision_lines" ADD COLUMN "priceSchedule" JSONB;
ALTER TABLE "proc_supplier_offer_lines" ADD COLUMN "priceSchedule" JSONB;
ALTER TABLE "proc_supplier_offer_lines" ADD COLUMN "tierFxRate" TEXT;
ALTER TABLE "proc_demand_awards" ADD COLUMN "tierPricingBasis" JSONB;
ALTER TABLE "catalog_supplier_product_links" ADD COLUMN "priceSchedule" JSONB;
ALTER TABLE "proc_supplier_inquiry_lines" ADD COLUMN "priceSchedule" JSONB;
ALTER TABLE "price_list_import_staged_prices" ADD COLUMN "priceSchedule" JSONB;
ALTER TABLE "price_list_unmatched_items" ADD COLUMN "priceSchedule" JSONB;

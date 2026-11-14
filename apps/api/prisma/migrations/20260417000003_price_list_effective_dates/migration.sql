-- AlterTable
ALTER TABLE "catalog_supplier_product_links" ADD COLUMN "effectiveFrom" TIMESTAMP(3);
ALTER TABLE "catalog_supplier_product_links" ADD COLUMN "effectiveUntil" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "catalog_supplier_product_links_effectiveFrom_effectiveUntil_idx" ON "catalog_supplier_product_links"("effectiveFrom", "effectiveUntil");

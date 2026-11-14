-- FEAT-041: a product may be tracked by serial number and/or by batch, and the
-- inventory ledger carries that identity on the movement itself.
--
-- Both flags default to false and every existing movement keeps a NULL identity.
-- Stock received before this migration genuinely has none; back-filling an
-- invented batch would put fabricated evidence into an append-only ledger, and
-- the ledger is what every balance in the system is derived from.

ALTER TABLE "catalog_products" ADD COLUMN "tracksSerial" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "catalog_products" ADD COLUMN "tracksBatch" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "log_inventory_movements" ADD COLUMN "serialNumber" TEXT;
ALTER TABLE "log_inventory_movements" ADD COLUMN "batchNumber" TEXT;

-- Tenant-first: a serial is unique within a tenant, never globally, and neither
-- lookup can cross a tenant even if a caller forgets to scope it. The names are
-- fixed here and in the schema so `migrate diff` cannot report drift; the
-- contract is pinned by inventory-tracking.migration.spec.ts.
CREATE INDEX "lim_tenant_product_batch_idx" ON "log_inventory_movements"("tenantId", "productId", "batchNumber");
CREATE INDEX "lim_tenant_serial_idx" ON "log_inventory_movements"("tenantId", "serialNumber");

-- FEAT-041 U4: a reservation names which units it holds, not merely how many.
--
-- Without this a reservation of "four of product X" cannot say whether the
-- damaged batch or the good one is spoken for, so the guarantee made when
-- stock is allocated is lost again before it ships.
--
-- Nullable and unbackfilled: reservations made before this carry no identity,
-- because the stock they hold has none either.

ALTER TABLE "log_inventory_allocations" ADD COLUMN "serialNumber" TEXT;
ALTER TABLE "log_inventory_allocations" ADD COLUMN "batchNumber" TEXT;

-- Tenant-first, matching the ledger's own indexes from
-- 20260907140000_inventory_tracking_identity.
CREATE INDEX "lia_tenant_product_batch_idx" ON "log_inventory_allocations"("tenantId", "productId", "batchNumber");
CREATE INDEX "lia_tenant_serial_idx" ON "log_inventory_allocations"("tenantId", "serialNumber");

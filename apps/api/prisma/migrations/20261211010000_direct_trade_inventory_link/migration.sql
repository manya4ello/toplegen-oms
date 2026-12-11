ALTER TABLE "log_inventory_movements" ADD COLUMN "sourceDirectTradeNo" TEXT;
ALTER TABLE "log_inventory_movements" ADD CONSTRAINT "log_inventory_movements_tenantId_sourceDirectTradeNo_fkey"
  FOREIGN KEY ("tenantId", "sourceDirectTradeNo") REFERENCES "proc_direct_trade_records" ("tenantId", "recordNo")
  ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "lim_tenant_direct_trade_idx" ON "log_inventory_movements" ("tenantId", "sourceDirectTradeNo");

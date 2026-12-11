ALTER TABLE "proc_direct_trade_records" ADD COLUMN "contractId" UUID;
CREATE UNIQUE INDEX "crm_contracts_tenant_id_key" ON "crm_contracts" ("tenantId", "id");
CREATE UNIQUE INDEX "log_shipments_tenant_id_key" ON "log_shipments" ("tenantId", "id");
CREATE UNIQUE INDEX "proc_direct_trade_tenant_id_key" ON "proc_direct_trade_records" ("tenantId", "id");
CREATE INDEX "direct_trade_contract_idx" ON "proc_direct_trade_records" ("tenantId", "contractId", "id");
ALTER TABLE "proc_direct_trade_records"
  ADD CONSTRAINT "proc_direct_trade_records_tenantId_contractId_fkey" FOREIGN KEY ("tenantId","contractId")
    REFERENCES "crm_contracts" ("tenantId","id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "direct_trade_shipment_links" (
  "tenantId" TEXT NOT NULL,
  "tradeId" UUID NOT NULL,
  "shipmentId" UUID NOT NULL,
  PRIMARY KEY ("tenantId", "tradeId", "shipmentId"),
  CONSTRAINT "direct_trade_shipment_links_tenantId_tradeId_fkey" FOREIGN KEY ("tenantId", "tradeId") REFERENCES "proc_direct_trade_records" ("tenantId", "id") ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT "direct_trade_shipment_links_tenantId_shipmentId_fkey" FOREIGN KEY ("tenantId", "shipmentId") REFERENCES "log_shipments" ("tenantId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "direct_trade_shipment_idx" ON "direct_trade_shipment_links" ("tenantId", "shipmentId");

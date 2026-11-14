ALTER TABLE "proc_purchase_order_receipt_imports" ADD COLUMN "baselineJson" JSONB;
ALTER TABLE "proc_purchase_order_receipt_imports" ADD COLUMN "workflowStateHash" TEXT;
ALTER TABLE "proc_purchase_order_receipt_imports" ADD COLUMN "applicationOrder" INTEGER;
CREATE UNIQUE INDEX "pori_tenant_po_application_order_key" ON "proc_purchase_order_receipt_imports"("tenantId", "purchaseOrderId", "applicationOrder");
CREATE UNIQUE INDEX "pori_tenant_id_key" ON "proc_purchase_order_receipt_imports"("tenantId", "id");
CREATE TABLE "proc_purchase_order_receipt_reversals" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "importId" UUID NOT NULL,
  "actorUserId" UUID NOT NULL,
  "operationKeyHash" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "responseJson" JSONB NOT NULL,
  "reversedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "proc_purchase_order_receipt_reversals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "porr_tenant_import_fkey" FOREIGN KEY ("tenantId", "importId") REFERENCES "proc_purchase_order_receipt_imports"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "porr_tenant_import_key" ON "proc_purchase_order_receipt_reversals"("tenantId", "importId");
CREATE UNIQUE INDEX "porr_tenant_actor_operation_key" ON "proc_purchase_order_receipt_reversals"("tenantId", "actorUserId", "operationKeyHash");

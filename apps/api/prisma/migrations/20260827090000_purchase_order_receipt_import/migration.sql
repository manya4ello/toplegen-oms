CREATE TABLE "proc_purchase_order_receipt_imports" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "purchaseOrderId" UUID NOT NULL,
    "actorUserId" UUID NOT NULL,
    "appliedByUserId" UUID,
    "status" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "mimeType" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "attachmentId" UUID NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "previewOperationKeyHash" TEXT NOT NULL,
    "previewRequestHash" TEXT NOT NULL,
    "mappingJson" JSONB NOT NULL,
    "rowsJson" JSONB NOT NULL,
    "columnsJson" JSONB NOT NULL,
    "countsJson" JSONB NOT NULL,
    "previewHash" TEXT NOT NULL,
    "applyOperationKeyHash" TEXT,
    "applyRequestHash" TEXT,
    "responseJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "appliedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proc_purchase_order_receipt_imports_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "pori_tenant_po_created_idx"
ON "proc_purchase_order_receipt_imports"("tenantId", "purchaseOrderId", "createdAt");

CREATE INDEX "pori_tenant_actor_status_idx"
ON "proc_purchase_order_receipt_imports"("tenantId", "actorUserId", "status");

CREATE INDEX "pori_tenant_content_hash_idx"
ON "proc_purchase_order_receipt_imports"("tenantId", "contentHash");

CREATE UNIQUE INDEX "pori_tenant_po_fingerprint_key"
ON "proc_purchase_order_receipt_imports"("tenantId", "purchaseOrderId", "fingerprint");

CREATE UNIQUE INDEX "pori_tenant_actor_preview_key"
ON "proc_purchase_order_receipt_imports"("tenantId", "actorUserId", "previewOperationKeyHash");

CREATE UNIQUE INDEX "pori_tenant_attachment_key"
ON "proc_purchase_order_receipt_imports"("tenantId", "attachmentId");

ALTER TABLE "proc_purchase_order_receipt_imports"
ADD CONSTRAINT "proc_purchase_order_receipt_imports_purchaseOrderId_fkey"
FOREIGN KEY ("purchaseOrderId") REFERENCES "proc_purchase_orders"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_purchase_order_receipt_imports"
ADD CONSTRAINT "pori_tenant_attachment_fkey"
FOREIGN KEY ("tenantId", "attachmentId") REFERENCES "attachments"("tenantId", "id")
ON DELETE RESTRICT ON UPDATE CASCADE;
-- Inventory movements are an accounting ledger. Preserve the same six-decimal
-- quantity contract as purchase-order lines instead of accumulating Float drift.
ALTER TABLE "log_inventory_movements"
  ALTER COLUMN "quantity" TYPE DECIMAL(18, 6)
  USING ROUND("quantity"::numeric, 6);

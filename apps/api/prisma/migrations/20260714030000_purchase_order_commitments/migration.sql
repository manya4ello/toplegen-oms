-- U16: make awarded demand -> purchase order -> supplier commitment durable,
-- idempotent and traceable without invalidating legacy JSON-backed PO rows.

ALTER TABLE "proc_purchase_orders"
  ADD COLUMN "supplierCompanyId" UUID,
  ADD COLUMN "currencyCode" TEXT NOT NULL DEFAULT 'USD',
  ADD COLUMN "sourceDemandGroupId" UUID,
  ADD COLUMN "conversionOperationId" UUID,
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "sentAt" TIMESTAMP(3),
  ADD COLUMN "sentByUserId" UUID,
  ADD COLUMN "sentCommunicationJson" JSONB,
  ADD COLUMN "supplierConfirmationJson" JSONB,
  ADD COLUMN "supplierExceptionJson" JSONB,
  ADD COLUMN "canceledAt" TIMESTAMP(3),
  ADD COLUMN "canceledByUserId" UUID,
  ADD COLUMN "cancelReason" TEXT;

UPDATE "proc_purchase_orders"
SET "currencyCode" = substring("totalAmount" FROM '^([A-Z]{3})[[:space:]]')
WHERE "totalAmount" ~ '^[A-Z]{3}[[:space:]]';

UPDATE "proc_purchase_orders" AS po
SET "supplierCompanyId" = inquiry."supplierCompanyId"
FROM "proc_supplier_offers" AS offer
JOIN "proc_supplier_inquiries" AS inquiry
  ON inquiry."id" = offer."supplierInquiryId"
 AND inquiry."tenantId" = offer."tenantId"
WHERE po."sourceOfferId" = offer."id"
  AND po."tenantId" = offer."tenantId"
  AND inquiry."supplierCompanyId" IS NOT NULL;

CREATE TABLE "proc_purchase_order_operations" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "kind" TEXT NOT NULL,
  "demandGroupId" UUID,
  "purchaseOrderId" UUID,
  "actorUserId" UUID NOT NULL,
  "operationKeyHash" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "responseJson" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "proc_purchase_order_operations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "proc_purchase_order_lines" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "purchaseOrderId" UUID NOT NULL,
  "demandAwardId" UUID NOT NULL,
  "demandItemId" UUID NOT NULL,
  "sourceOfferLineId" UUID NOT NULL,
  "sourceSalesOrderLineId" UUID,
  "productId" UUID,
  "description" TEXT NOT NULL,
  "quantity" DECIMAL(18,6) NOT NULL,
  "confirmedQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "receivedQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "uom" TEXT NOT NULL,
  "unitCost" DECIMAL(18,6) NOT NULL,
  "currencyCode" TEXT NOT NULL,
  "lineTotal" DECIMAL(18,6) NOT NULL,
  "sourceEvidenceJson" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "proc_purchase_order_lines_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "proc_purchase_order_communications" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "purchaseOrderId" UUID NOT NULL,
  "operationId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "counterparty" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "externalRef" TEXT NOT NULL,
  "note" TEXT,
  "evidenceJson" JSONB NOT NULL,
  "actorUserId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "proc_purchase_order_communications_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "fin_balance_entries"
  ADD COLUMN "sourcePurchaseOrderId" UUID;

CREATE UNIQUE INDEX "proc_purchase_order_operations_tenantId_actorUserId_kind_operationKeyHash_key"
  ON "proc_purchase_order_operations"("tenantId", "actorUserId", "kind", "operationKeyHash");
CREATE INDEX "proc_purchase_order_operations_tenantId_demandGroupId_kind_idx"
  ON "proc_purchase_order_operations"("tenantId", "demandGroupId", "kind");
CREATE INDEX "proc_purchase_order_operations_tenantId_purchaseOrderId_kind_idx"
  ON "proc_purchase_order_operations"("tenantId", "purchaseOrderId", "kind");

CREATE UNIQUE INDEX "proc_purchase_order_lines_demandAwardId_key"
  ON "proc_purchase_order_lines"("demandAwardId");
CREATE INDEX "proc_purchase_order_lines_tenantId_purchaseOrderId_idx"
  ON "proc_purchase_order_lines"("tenantId", "purchaseOrderId");
CREATE INDEX "proc_purchase_order_lines_tenantId_demandItemId_idx"
  ON "proc_purchase_order_lines"("tenantId", "demandItemId");
CREATE INDEX "proc_purchase_order_lines_sourceOfferLineId_idx"
  ON "proc_purchase_order_lines"("sourceOfferLineId");

CREATE UNIQUE INDEX "proc_purchase_order_communications_operationId_key"
  ON "proc_purchase_order_communications"("operationId");
CREATE INDEX "proc_purchase_order_communications_tenantId_purchaseOrderId_occurredAt_idx"
  ON "proc_purchase_order_communications"("tenantId", "purchaseOrderId", "occurredAt");
CREATE INDEX "proc_purchase_order_communications_tenantId_externalRef_idx"
  ON "proc_purchase_order_communications"("tenantId", "externalRef");

CREATE INDEX "proc_purchase_orders_tenantId_sourceDemandGroupId_idx"
  ON "proc_purchase_orders"("tenantId", "sourceDemandGroupId");
CREATE INDEX "proc_purchase_orders_tenantId_supplierCompanyId_currencyCode_idx"
  ON "proc_purchase_orders"("tenantId", "supplierCompanyId", "currencyCode");
CREATE INDEX "proc_purchase_orders_conversionOperationId_idx"
  ON "proc_purchase_orders"("conversionOperationId");

CREATE UNIQUE INDEX "fin_balance_entries_sourcePurchaseOrderId_key"
  ON "fin_balance_entries"("sourcePurchaseOrderId");
CREATE INDEX "fin_balance_entries_tenantId_sourcePurchaseOrderId_idx"
  ON "fin_balance_entries"("tenantId", "sourcePurchaseOrderId");

ALTER TABLE "proc_purchase_orders"
  ADD CONSTRAINT "proc_purchase_orders_supplierCompanyId_fkey"
  FOREIGN KEY ("supplierCompanyId") REFERENCES "crm_companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "proc_purchase_orders_sourceDemandGroupId_fkey"
  FOREIGN KEY ("sourceDemandGroupId") REFERENCES "proc_demand_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "proc_purchase_orders_conversionOperationId_fkey"
  FOREIGN KEY ("conversionOperationId") REFERENCES "proc_purchase_order_operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_purchase_order_operations"
  ADD CONSTRAINT "proc_purchase_order_operations_demandGroupId_fkey"
  FOREIGN KEY ("demandGroupId") REFERENCES "proc_demand_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "proc_purchase_order_operations_purchaseOrderId_fkey"
  FOREIGN KEY ("purchaseOrderId") REFERENCES "proc_purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_purchase_order_lines"
  ADD CONSTRAINT "proc_purchase_order_lines_purchaseOrderId_fkey"
  FOREIGN KEY ("purchaseOrderId") REFERENCES "proc_purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "proc_purchase_order_lines_demandAwardId_fkey"
  FOREIGN KEY ("demandAwardId") REFERENCES "proc_demand_awards"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "proc_purchase_order_lines_demandItemId_fkey"
  FOREIGN KEY ("demandItemId") REFERENCES "proc_demand_group_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "proc_purchase_order_lines_sourceOfferLineId_fkey"
  FOREIGN KEY ("sourceOfferLineId") REFERENCES "proc_supplier_offer_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "proc_purchase_order_lines_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "catalog_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_purchase_order_communications"
  ADD CONSTRAINT "proc_purchase_order_communications_purchaseOrderId_fkey"
  FOREIGN KEY ("purchaseOrderId") REFERENCES "proc_purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "proc_purchase_order_communications_operationId_fkey"
  FOREIGN KEY ("operationId") REFERENCES "proc_purchase_order_operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "fin_balance_entries"
  ADD CONSTRAINT "fin_balance_entries_sourcePurchaseOrderId_fkey"
  FOREIGN KEY ("sourcePurchaseOrderId") REFERENCES "proc_purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

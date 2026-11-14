-- U17: normalized, idempotent logistics and inventory movement ledger.
-- Existing JSON shipment rows remain readable as direction='legacy'; new flows
-- use the normalized line/event/allocation/discrepancy tables below.

ALTER TABLE "log_inventory_movements"
  ADD COLUMN "purchaseOrderId" UUID,
  ADD COLUMN "purchaseOrderLineId" UUID,
  ADD COLUMN "salesOrderId" UUID,
  ADD COLUMN "shipmentEventId" UUID,
  ADD COLUMN "shipmentId" UUID,
  ADD COLUMN "shipmentLineId" UUID,
  ADD COLUMN "sourceSalesOrderLineId" UUID;

ALTER TABLE "log_shipments"
  ADD COLUMN "direction" TEXT NOT NULL DEFAULT 'legacy',
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "sourcePurchaseOrderId" UUID,
  ADD COLUMN "sourceSalesOrderId" UUID;

ALTER TABLE "proc_purchase_order_lines"
  ADD COLUMN "supplierDispatchedQty" DECIMAL(18,6) NOT NULL DEFAULT 0;

CREATE TABLE "log_shipment_operations" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "kind" TEXT NOT NULL,
  "shipmentId" UUID,
  "actorUserId" UUID NOT NULL,
  "operationKeyHash" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "responseJson" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "log_shipment_operations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "log_shipment_lines" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "shipmentId" UUID NOT NULL,
  "purchaseOrderLineId" UUID,
  "inventoryAllocationId" UUID,
  "demandItemId" UUID,
  "sourceSalesOrderLineId" UUID,
  "productId" UUID,
  "description" TEXT NOT NULL,
  "quantity" DECIMAL(18,6) NOT NULL,
  "supplierDispatchedQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "receivedQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "customerDispatchedQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "deliveredQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "damagedQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "shortageQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "uom" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'planned',
  "operatorBucket" TEXT NOT NULL DEFAULT 'standard',
  "operatorPriority" TEXT NOT NULL DEFAULT 'normal',
  "holdReason" TEXT,
  "sourceEvidenceJson" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "log_shipment_lines_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "log_shipment_events" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "shipmentId" UUID NOT NULL,
  "shipmentLineId" UUID,
  "operationId" UUID NOT NULL,
  "eventType" TEXT NOT NULL,
  "quantity" DECIMAL(18,6),
  "fromBucket" TEXT,
  "toBucket" TEXT,
  "location" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "evidenceJson" JSONB NOT NULL,
  "actorUserId" UUID NOT NULL,
  "actorName" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "log_shipment_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "log_inventory_allocations" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "operationId" UUID NOT NULL,
  "salesOrderId" UUID NOT NULL,
  "sourceSalesOrderLineId" UUID NOT NULL,
  "demandItemId" UUID,
  "productId" UUID,
  "productName" TEXT NOT NULL,
  "quantity" DECIMAL(18,6) NOT NULL,
  "releasedQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "dispatchedQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "deliveredQty" DECIMAL(18,6) NOT NULL DEFAULT 0,
  "uom" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'allocated',
  "note" TEXT NOT NULL,
  "createdByUserId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "log_inventory_allocations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "log_shipment_discrepancies" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "operationId" UUID NOT NULL,
  "shipmentId" UUID NOT NULL,
  "shipmentLineId" UUID,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "quantity" DECIMAL(18,6),
  "note" TEXT NOT NULL,
  "evidenceJson" JSONB NOT NULL,
  "resolutionNote" TEXT,
  "createdByUserId" UUID NOT NULL,
  "resolvedByUserId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMP(3),
  CONSTRAINT "log_shipment_discrepancies_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "log_shipment_operations_tenantId_shipmentId_kind_idx"
  ON "log_shipment_operations"("tenantId", "shipmentId", "kind");
CREATE UNIQUE INDEX "log_shipment_operations_tenantId_actorUserId_kind_op_key"
  ON "log_shipment_operations"("tenantId", "actorUserId", "kind", "operationKeyHash");

CREATE INDEX "log_shipment_lines_tenantId_shipmentId_idx"
  ON "log_shipment_lines"("tenantId", "shipmentId");
CREATE INDEX "log_shipment_lines_tenantId_purchaseOrderLineId_idx"
  ON "log_shipment_lines"("tenantId", "purchaseOrderLineId");
CREATE INDEX "log_shipment_lines_tenantId_inventoryAllocationId_idx"
  ON "log_shipment_lines"("tenantId", "inventoryAllocationId");
CREATE INDEX "log_shipment_lines_tenantId_demandItemId_idx"
  ON "log_shipment_lines"("tenantId", "demandItemId");
CREATE INDEX "log_shipment_lines_tenantId_sourceSalesOrderLineId_idx"
  ON "log_shipment_lines"("tenantId", "sourceSalesOrderLineId");
CREATE INDEX "log_shipment_lines_tenantId_productId_idx"
  ON "log_shipment_lines"("tenantId", "productId");

CREATE UNIQUE INDEX "log_shipment_events_operationId_key"
  ON "log_shipment_events"("operationId");
CREATE INDEX "log_shipment_events_tenantId_shipmentId_occurredAt_idx"
  ON "log_shipment_events"("tenantId", "shipmentId", "occurredAt");
CREATE INDEX "log_shipment_events_tenantId_shipmentLineId_occurredAt_idx"
  ON "log_shipment_events"("tenantId", "shipmentLineId", "occurredAt");
CREATE INDEX "log_shipment_events_tenantId_eventType_idx"
  ON "log_shipment_events"("tenantId", "eventType");

CREATE UNIQUE INDEX "log_inventory_allocations_operationId_key"
  ON "log_inventory_allocations"("operationId");
CREATE INDEX "log_inventory_allocations_tenantId_salesOrderId_sourceSales_idx"
  ON "log_inventory_allocations"("tenantId", "salesOrderId", "sourceSalesOrderLineId");
CREATE INDEX "log_inventory_allocations_tenantId_productId_status_idx"
  ON "log_inventory_allocations"("tenantId", "productId", "status");

CREATE UNIQUE INDEX "log_shipment_discrepancies_operationId_key"
  ON "log_shipment_discrepancies"("operationId");
CREATE INDEX "log_shipment_discrepancies_tenantId_shipmentId_status_idx"
  ON "log_shipment_discrepancies"("tenantId", "shipmentId", "status");
CREATE INDEX "log_shipment_discrepancies_tenantId_kind_status_idx"
  ON "log_shipment_discrepancies"("tenantId", "kind", "status");

CREATE UNIQUE INDEX "log_inventory_movements_shipmentEventId_key"
  ON "log_inventory_movements"("shipmentEventId");
CREATE INDEX "log_inventory_movements_tenantId_shipmentId_idx"
  ON "log_inventory_movements"("tenantId", "shipmentId");
CREATE INDEX "log_inventory_movements_tenantId_shipmentLineId_idx"
  ON "log_inventory_movements"("tenantId", "shipmentLineId");
CREATE INDEX "log_inventory_movements_tenantId_purchaseOrderId_purchaseOr_idx"
  ON "log_inventory_movements"("tenantId", "purchaseOrderId", "purchaseOrderLineId");
CREATE INDEX "log_inventory_movements_tenantId_salesOrderId_sourceSalesOr_idx"
  ON "log_inventory_movements"("tenantId", "salesOrderId", "sourceSalesOrderLineId");

CREATE INDEX "log_shipments_tenantId_sourcePurchaseOrderId_idx"
  ON "log_shipments"("tenantId", "sourcePurchaseOrderId");
CREATE INDEX "log_shipments_tenantId_sourceSalesOrderId_idx"
  ON "log_shipments"("tenantId", "sourceSalesOrderId");
CREATE INDEX "log_shipments_tenantId_direction_status_idx"
  ON "log_shipments"("tenantId", "direction", "status");

ALTER TABLE "log_shipments" ADD CONSTRAINT "log_shipments_sourcePurchaseOrderId_fkey"
  FOREIGN KEY ("sourcePurchaseOrderId") REFERENCES "proc_purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_shipments" ADD CONSTRAINT "log_shipments_sourceSalesOrderId_fkey"
  FOREIGN KEY ("sourceSalesOrderId") REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_shipment_operations" ADD CONSTRAINT "log_shipment_operations_shipmentId_fkey"
  FOREIGN KEY ("shipmentId") REFERENCES "log_shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_shipment_lines" ADD CONSTRAINT "log_shipment_lines_shipmentId_fkey"
  FOREIGN KEY ("shipmentId") REFERENCES "log_shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_shipment_lines" ADD CONSTRAINT "log_shipment_lines_purchaseOrderLineId_fkey"
  FOREIGN KEY ("purchaseOrderLineId") REFERENCES "proc_purchase_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_shipment_lines" ADD CONSTRAINT "log_shipment_lines_inventoryAllocationId_fkey"
  FOREIGN KEY ("inventoryAllocationId") REFERENCES "log_inventory_allocations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_shipment_lines" ADD CONSTRAINT "log_shipment_lines_demandItemId_fkey"
  FOREIGN KEY ("demandItemId") REFERENCES "proc_demand_group_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_shipment_lines" ADD CONSTRAINT "log_shipment_lines_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "catalog_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_shipment_events" ADD CONSTRAINT "log_shipment_events_shipmentId_fkey"
  FOREIGN KEY ("shipmentId") REFERENCES "log_shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_shipment_events" ADD CONSTRAINT "log_shipment_events_shipmentLineId_fkey"
  FOREIGN KEY ("shipmentLineId") REFERENCES "log_shipment_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_shipment_events" ADD CONSTRAINT "log_shipment_events_operationId_fkey"
  FOREIGN KEY ("operationId") REFERENCES "log_shipment_operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_inventory_allocations" ADD CONSTRAINT "log_inventory_allocations_operationId_fkey"
  FOREIGN KEY ("operationId") REFERENCES "log_shipment_operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_inventory_allocations" ADD CONSTRAINT "log_inventory_allocations_salesOrderId_fkey"
  FOREIGN KEY ("salesOrderId") REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_inventory_allocations" ADD CONSTRAINT "log_inventory_allocations_demandItemId_fkey"
  FOREIGN KEY ("demandItemId") REFERENCES "proc_demand_group_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_inventory_allocations" ADD CONSTRAINT "log_inventory_allocations_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "catalog_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_shipment_discrepancies" ADD CONSTRAINT "log_shipment_discrepancies_operationId_fkey"
  FOREIGN KEY ("operationId") REFERENCES "log_shipment_operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_shipment_discrepancies" ADD CONSTRAINT "log_shipment_discrepancies_shipmentId_fkey"
  FOREIGN KEY ("shipmentId") REFERENCES "log_shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_shipment_discrepancies" ADD CONSTRAINT "log_shipment_discrepancies_shipmentLineId_fkey"
  FOREIGN KEY ("shipmentLineId") REFERENCES "log_shipment_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_inventory_movements" ADD CONSTRAINT "log_inventory_movements_shipmentId_fkey"
  FOREIGN KEY ("shipmentId") REFERENCES "log_shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_inventory_movements" ADD CONSTRAINT "log_inventory_movements_shipmentLineId_fkey"
  FOREIGN KEY ("shipmentLineId") REFERENCES "log_shipment_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "log_inventory_movements" ADD CONSTRAINT "log_inventory_movements_shipmentEventId_fkey"
  FOREIGN KEY ("shipmentEventId") REFERENCES "log_shipment_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

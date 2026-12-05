CREATE TABLE "sales_delivery_commitments" (
  "id" UUID NOT NULL PRIMARY KEY, "tenantId" TEXT NOT NULL, "orderId" UUID NOT NULL REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "revision" INTEGER NOT NULL CHECK ("revision" > 0), "operationId" UUID NOT NULL, "requestHash" TEXT NOT NULL,
  "factsHash" TEXT NOT NULL, "agreedFacts" JSONB NOT NULL,
  "agreedOn" VARCHAR(10) NOT NULL,
  "dueDate" VARCHAR(10), "timeZone" TEXT, "source" TEXT NOT NULL, "reason" TEXT NOT NULL, "linesJson" JSONB NOT NULL,
  CHECK (("dueDate" IS NULL) = ("timeZone" IS NULL)),
  "actorId" UUID NOT NULL, "actorName" TEXT NOT NULL, "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "sales_delivery_commitments_tenantId_orderId_revision_key" ON "sales_delivery_commitments"("tenantId","orderId","revision");
CREATE UNIQUE INDEX "sales_delivery_commitments_tenantId_operationId_key" ON "sales_delivery_commitments"("tenantId","operationId");
CREATE INDEX "sales_delivery_commitments_tenantId_dueDate_idx" ON "sales_delivery_commitments"("tenantId","dueDate");
CREATE TABLE "shipment_quality_releases" (
  "id" UUID NOT NULL PRIMARY KEY, "tenantId" TEXT NOT NULL, "shipmentId" UUID NOT NULL REFERENCES "log_shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "loadId" TEXT NOT NULL, "orderLineId" TEXT NOT NULL, "commitmentId" UUID NOT NULL REFERENCES "sales_delivery_commitments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "loadFactsHash" TEXT NOT NULL,
  "quantity" DECIMAL(18,6) NOT NULL CHECK ("quantity">0), "consumed" DECIMAL(18,6) NOT NULL DEFAULT 0 CHECK ("consumed">=0 AND "consumed"<="quantity"),
  "finding" TEXT NOT NULL, "evidence" TEXT NOT NULL, "operationId" UUID NOT NULL, "requestHash" TEXT NOT NULL,
  "actorId" UUID NOT NULL, "actorName" TEXT NOT NULL, "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "shipment_quality_releases_tenantId_operationId_key" ON "shipment_quality_releases"("tenantId","operationId");
CREATE INDEX "shipment_quality_releases_tenantId_shipmentId_loadId_commit_idx" ON "shipment_quality_releases"("tenantId","shipmentId","loadId","commitmentId");
CREATE TABLE "shipment_delivery_proofs" (
  "id" UUID NOT NULL PRIMARY KEY, "tenantId" TEXT NOT NULL, "shipmentId" UUID NOT NULL REFERENCES "log_shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "eventId" TEXT NOT NULL, "orderId" UUID NOT NULL REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE, "orderLineId" TEXT NOT NULL, "productId" UUID NOT NULL, "uom" TEXT NOT NULL,
  "quantity" DECIMAL(18,6) NOT NULL CHECK ("quantity">0), "receivedOn" VARCHAR(10) NOT NULL, "receiver" TEXT NOT NULL, "source" TEXT NOT NULL,
  "sourceKey" TEXT NOT NULL, "operationId" UUID NOT NULL, "requestHash" TEXT NOT NULL, "actorId" UUID NOT NULL, "actorName" TEXT NOT NULL,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "shipment_delivery_proofs_tenantId_operationId_key" ON "shipment_delivery_proofs"("tenantId","operationId");
CREATE UNIQUE INDEX "shipment_delivery_proofs_tenantId_shipmentId_eventId_source_key" ON "shipment_delivery_proofs"("tenantId","shipmentId","eventId","sourceKey");
CREATE INDEX "shipment_delivery_proofs_tenantId_orderId_orderLineId_idx" ON "shipment_delivery_proofs"("tenantId","orderId","orderLineId");
CREATE UNIQUE INDEX "shipment_delivery_proofs_order_line_source_key" ON "shipment_delivery_proofs"("tenantId","orderId","orderLineId","sourceKey");

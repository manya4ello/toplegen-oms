-- Additive sourcing foundation for atomically creating line-complete draft
-- supplier inquiries from an RFQ. Existing inquiry and demand-group rows remain
-- valid because every new column on an existing table is nullable.

CREATE TABLE "proc_sourcing_operations" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "rfqId" UUID NOT NULL,
    "actorUserId" UUID NOT NULL,
    "operationKeyHash" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "responseJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proc_sourcing_operations_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "proc_demand_groups"
    ADD COLUMN "sourceRfqId" UUID,
    ADD COLUMN "sourcingOperationId" UUID,
    ADD COLUMN "sourceRfqNoSnapshot" TEXT,
    ADD COLUMN "sourceRequesterCompanyNameSnapshot" TEXT;

ALTER TABLE "proc_supplier_inquiries"
    ADD COLUMN "supplierCompanyId" UUID,
    ADD COLUMN "sourceRfqId" UUID,
    ADD COLUMN "demandGroupId" UUID,
    ADD COLUMN "sourcingOperationId" UUID,
    ADD COLUMN "selectionCriteriaJson" JSONB,
    ADD COLUMN "notes" TEXT;

CREATE TABLE "proc_supplier_inquiry_lines" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "inquiryId" UUID NOT NULL,
    "demandItemId" UUID,
    "sourceRfqLineId" UUID,
    "productId" UUID,
    "supplierProductLinkId" UUID,
    "lineNo" INTEGER NOT NULL,
    "requestedText" TEXT NOT NULL,
    "quantity" DECIMAL(18,6) NOT NULL,
    "uom" TEXT NOT NULL,
    "requestedDueDate" TIMESTAMP(3),
    "supplierProductCode" TEXT,
    "moq" DECIMAL(18,6),
    "qtyMultiple" DECIMAL(18,6),
    "leadTimeDays" INTEGER,
    "lastKnownPrice" DECIMAL(18,6),
    "currency" TEXT,
    "effectiveFrom" TIMESTAMP(3),
    "effectiveUntil" TIMESTAMP(3),
    "eligibilityCriteriaJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proc_supplier_inquiry_lines_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "proc_sourcing_operations_tenantId_actorUserId_operationKeyH_key" ON "proc_sourcing_operations"("tenantId", "actorUserId", "operationKeyHash");
CREATE INDEX "proc_sourcing_operations_tenantId_rfqId_idx" ON "proc_sourcing_operations"("tenantId", "rfqId");
CREATE INDEX "proc_sourcing_operations_createdAt_idx" ON "proc_sourcing_operations"("createdAt" DESC);

CREATE UNIQUE INDEX "proc_demand_groups_sourcingOperationId_key" ON "proc_demand_groups"("sourcingOperationId");
CREATE INDEX "proc_demand_groups_tenantId_sourceRfqId_idx" ON "proc_demand_groups"("tenantId", "sourceRfqId");

CREATE UNIQUE INDEX "proc_supplier_inquiries_sourcingOperationId_supplierCompany_key" ON "proc_supplier_inquiries"("sourcingOperationId", "supplierCompanyId");
CREATE INDEX "proc_supplier_inquiries_tenantId_demandGroupId_status_idx" ON "proc_supplier_inquiries"("tenantId", "demandGroupId", "status");
CREATE INDEX "proc_supplier_inquiries_tenantId_supplierCompanyId_status_idx" ON "proc_supplier_inquiries"("tenantId", "supplierCompanyId", "status");

CREATE UNIQUE INDEX "proc_supplier_inquiry_lines_inquiryId_lineNo_key" ON "proc_supplier_inquiry_lines"("inquiryId", "lineNo");
CREATE UNIQUE INDEX "proc_supplier_inquiry_lines_inquiryId_demandItemId_key" ON "proc_supplier_inquiry_lines"("inquiryId", "demandItemId");
CREATE INDEX "proc_supplier_inquiry_lines_tenantId_inquiryId_idx" ON "proc_supplier_inquiry_lines"("tenantId", "inquiryId");
CREATE INDEX "proc_supplier_inquiry_lines_tenantId_demandItemId_idx" ON "proc_supplier_inquiry_lines"("tenantId", "demandItemId");
CREATE INDEX "proc_supplier_inquiry_lines_sourceRfqLineId_idx" ON "proc_supplier_inquiry_lines"("sourceRfqLineId");
CREATE INDEX "proc_supplier_inquiry_lines_productId_idx" ON "proc_supplier_inquiry_lines"("productId");
CREATE INDEX "proc_supplier_inquiry_lines_supplierProductLinkId_idx" ON "proc_supplier_inquiry_lines"("supplierProductLinkId");

ALTER TABLE "proc_sourcing_operations"
    ADD CONSTRAINT "proc_sourcing_operations_rfqId_fkey"
    FOREIGN KEY ("rfqId") REFERENCES "sales_rfqs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_demand_groups"
    ADD CONSTRAINT "proc_demand_groups_sourceRfqId_fkey"
    FOREIGN KEY ("sourceRfqId") REFERENCES "sales_rfqs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "proc_demand_groups_sourcingOperationId_fkey"
    FOREIGN KEY ("sourcingOperationId") REFERENCES "proc_sourcing_operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_supplier_inquiries"
    ADD CONSTRAINT "proc_supplier_inquiries_supplierCompanyId_fkey"
    FOREIGN KEY ("supplierCompanyId") REFERENCES "crm_companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "proc_supplier_inquiries_sourceRfqId_fkey"
    FOREIGN KEY ("sourceRfqId") REFERENCES "sales_rfqs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "proc_supplier_inquiries_demandGroupId_fkey"
    FOREIGN KEY ("demandGroupId") REFERENCES "proc_demand_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "proc_supplier_inquiries_sourcingOperationId_fkey"
    FOREIGN KEY ("sourcingOperationId") REFERENCES "proc_sourcing_operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_supplier_inquiry_lines"
    ADD CONSTRAINT "proc_supplier_inquiry_lines_inquiryId_fkey"
    FOREIGN KEY ("inquiryId") REFERENCES "proc_supplier_inquiries"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "proc_supplier_inquiry_lines_demandItemId_fkey"
    FOREIGN KEY ("demandItemId") REFERENCES "proc_demand_group_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "proc_supplier_inquiry_lines_sourceRfqLineId_fkey"
    FOREIGN KEY ("sourceRfqLineId") REFERENCES "sales_rfq_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "proc_supplier_inquiry_lines_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "catalog_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "proc_supplier_inquiry_lines_supplierProductLinkId_fkey"
    FOREIGN KEY ("supplierProductLinkId") REFERENCES "catalog_supplier_product_links"("id") ON DELETE SET NULL ON UPDATE CASCADE;

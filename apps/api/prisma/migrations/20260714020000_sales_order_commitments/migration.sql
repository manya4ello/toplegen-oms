ALTER TABLE "sales_orders"
ADD COLUMN "responsibleUserId" UUID,
ADD COLUMN "origin" TEXT NOT NULL DEFAULT 'legacy',
ADD COLUMN "sourceType" TEXT,
ADD COLUMN "sourceReference" TEXT,
ADD COLUMN "approvalContextJson" JSONB,
ADD COLUMN "commitmentSnapshotJson" JSONB,
ADD COLUMN "sourceQuotationRevisionId" TEXT,
ADD COLUMN "sourceQuotationRevisionNo" INTEGER,
ADD COLUMN "confirmedAt" TIMESTAMP(3),
ADD COLUMN "confirmedByUserId" UUID;

ALTER TABLE "sales_orders"
ADD CONSTRAINT "sales_orders_origin_check" CHECK (
  "origin" IN ('legacy', 'quotation', 'direct', 'trial')
),
ADD CONSTRAINT "sales_orders_source_revision_check" CHECK (
  ("sourceQuotationRevisionNo" IS NULL OR "sourceQuotationRevisionNo" > 0)
  AND ("sourceQuotationRevisionId" IS NULL OR length(trim("sourceQuotationRevisionId")) > 0)
),
ADD CONSTRAINT "sales_orders_snapshot_shape_check" CHECK (
  "approvalContextJson" IS NULL OR jsonb_typeof("approvalContextJson") = 'object'
),
ADD CONSTRAINT "sales_orders_commitment_snapshot_shape_check" CHECK (
  "commitmentSnapshotJson" IS NULL OR jsonb_typeof("commitmentSnapshotJson") = 'object'
),
ADD CONSTRAINT "sales_orders_tenant_id_key" UNIQUE ("tenantId", "id");

ALTER TABLE "proc_demand_groups"
ADD COLUMN "sourceSalesOrderId" UUID,
ADD COLUMN "sourceSalesOrderNoSnapshot" TEXT;

ALTER TABLE "fin_balance_entries"
ADD COLUMN "sourceSalesOrderId" UUID;

CREATE UNIQUE INDEX "proc_demand_groups_source_sales_order_key"
ON "proc_demand_groups"("sourceSalesOrderId");

CREATE INDEX "proc_demand_groups_tenant_source_sales_order_idx"
ON "proc_demand_groups"("tenantId", "sourceSalesOrderId");

CREATE UNIQUE INDEX "fin_balance_entries_source_sales_order_key"
ON "fin_balance_entries"("sourceSalesOrderId");

CREATE INDEX "fin_balance_entries_tenant_source_sales_order_idx"
ON "fin_balance_entries"("tenantId", "sourceSalesOrderId");

ALTER TABLE "proc_demand_groups"
ADD CONSTRAINT "proc_demand_groups_source_sales_order_fkey"
FOREIGN KEY ("sourceSalesOrderId") REFERENCES "sales_orders"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "fin_balance_entries"
ADD CONSTRAINT "fin_balance_entries_source_sales_order_fkey"
FOREIGN KEY ("sourceSalesOrderId") REFERENCES "sales_orders"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

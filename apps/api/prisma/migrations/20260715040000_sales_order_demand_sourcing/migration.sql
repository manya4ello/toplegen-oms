-- A sourcing operation may originate from an RFQ or from the demand group
-- created atomically when a sales order is confirmed. Existing RFQ operations
-- keep their foreign key; sales-order operations attach through
-- proc_demand_groups.sourcing_operation_id.
BEGIN;

ALTER TABLE "proc_sourcing_operations"
  ALTER COLUMN "rfqId" DROP NOT NULL,
  ADD COLUMN "demandGroupId" UUID;

CREATE INDEX "proc_sourcing_operations_tenantId_demandGroupId_idx"
  ON "proc_sourcing_operations"("tenantId", "demandGroupId");

ALTER TABLE "proc_sourcing_operations"
  ADD CONSTRAINT "proc_sourcing_operations_demandGroupId_fkey"
  FOREIGN KEY ("demandGroupId") REFERENCES "proc_demand_groups"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_sourcing_operations"
  ADD CONSTRAINT "proc_sourcing_operations_source_check"
  CHECK ("rfqId" IS NOT NULL OR "demandGroupId" IS NOT NULL);

CREATE UNIQUE INDEX "proc_demand_group_items_demandGroupId_sourceType_sourceId_key"
  ON "proc_demand_group_items"("demandGroupId", "sourceType", "sourceId");

COMMIT;

ALTER TABLE "log_inventory_movements"
  ADD COLUMN "sourceMovementId" UUID,
  ADD CONSTRAINT "log_inventory_movements_sourceMovementId_fkey"
    FOREIGN KEY ("sourceMovementId") REFERENCES "log_inventory_movements"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "lim_tenant_source_movement_idx"
  ON "log_inventory_movements" ("tenantId", "sourceMovementId");

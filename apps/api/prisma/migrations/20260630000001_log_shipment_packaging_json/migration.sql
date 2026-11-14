-- BUG-139: shipment packaging (boxes / pallets / containers) was held only in
-- memory — log_shipments had no column for it, so every add/remove was lost on
-- the next restart. Add a nullable JSONB column so persistShipment can write it
-- alongside the other JSON aggregates. Nullable: existing rows have no packaging.
ALTER TABLE "log_shipments" ADD COLUMN "packagingJson" JSONB;

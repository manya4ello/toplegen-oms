-- Preserve the buyer's reason and source-line text when an RFQ line is
-- intentionally excluded from supplier sourcing. Existing groups remain valid.
ALTER TABLE "proc_demand_groups"
  ADD COLUMN "excludedRfqLinesJson" JSONB;

ALTER TABLE "proc_direct_trade_records"
  ADD COLUMN "expectedArrivalDate" TIMESTAMP(3),
  ADD COLUMN "trackingStage" TEXT;

ALTER TABLE "external_sync_logs" ADD COLUMN "reportJson" JSONB;

ALTER TABLE "proc_direct_trade_records"
  ADD CONSTRAINT "proc_direct_trade_records_tracking_stage_check"
  CHECK ("trackingStage" IS NULL OR "trackingStage" IN
    ('quoted', 'client_confirmed', 'supplier_ordered', 'shipped', 'delivered', 'closed'));

ALTER TABLE "sales_orders" ADD COLUMN "historicalFactsJson" JSONB;
ALTER TABLE "sales_orders"
DROP CONSTRAINT "sales_orders_origin_check",
ADD CONSTRAINT "sales_orders_origin_check" CHECK (
  "origin" IN ('legacy', 'quotation', 'direct', 'trial', 'external_history')
),
DROP CONSTRAINT "sales_orders_commitment_snapshot_shape_check",
ADD CONSTRAINT "sales_orders_commitment_snapshot_shape_check" CHECK (
  (
    "origin" = 'external_history' AND "status" = 'historical_executed'
    AND "confirmedAt" IS NULL AND "confirmedByUserId" IS NULL
    AND COALESCE("commitmentSnapshotJson", 'null'::jsonb) = 'null'::jsonb
  ) OR (
    "origin" <> 'external_history' AND "status" <> 'historical_executed'
    AND ("commitmentSnapshotJson" IS NULL OR jsonb_typeof("commitmentSnapshotJson") = 'object')
  )
);
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_order_history_pair"
CHECK ((origin = 'external_history') = (status = 'historical_executed'));
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_order_history_source"
CHECK (origin <> 'external_history' OR (
  "historicalFactsJson" IS NOT NULL
  AND "historicalFactsJson"->>'executionAssessment' = 'executed'
  AND "sourceType" = 'customer_purchase_order'
  AND "sourceIssuedAt" IS NOT NULL AND "sourceDocumentHash" IS NOT NULL
  AND "sourceReferenceNormalized" IS NOT NULL
  AND "confirmedAt" IS NULL AND "confirmedByUserId" IS NULL
  AND "pricesLockedAt" IS NULL AND COALESCE("lockedPricesJson", 'null'::jsonb) = 'null'::jsonb
  AND "promisedDate" = '' AND "linkedQuotationId" IS NULL
  AND "plannedMarginPct" IS NULL AND "actualMarginPct" IS NULL AND "qbId" IS NULL
  AND "fulfillmentJson" = '{"reservedQty":0,"procuredQty":0,"deliveredQty":0,"openQty":0}'::jsonb
) IS TRUE);
CREATE FUNCTION prevent_historical_customer_order_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.origin = 'external_history' OR OLD.status = 'historical_executed' THEN
    RAISE EXCEPTION 'Historical customer orders are immutable source evidence';
  END IF;
  IF NEW.origin = 'external_history' OR NEW.status = 'historical_executed' THEN
    RAISE EXCEPTION 'Operational customer orders cannot be converted to history';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER historical_customer_order_immutable
BEFORE UPDATE ON "sales_orders" FOR EACH ROW
EXECUTE FUNCTION prevent_historical_customer_order_update();

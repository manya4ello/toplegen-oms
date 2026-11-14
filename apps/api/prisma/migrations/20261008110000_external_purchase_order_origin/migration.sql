-- U4: additive native external sourcing foundation. Existing rows backfill as sourced.
-- Keep all existing FKs and the unique non-null demandAwardId index intact.
ALTER TABLE proc_purchase_orders
  ADD COLUMN origin TEXT NOT NULL DEFAULT 'sourced',
  ADD COLUMN "historicalFactsJson" JSONB,
  ALTER COLUMN "sourceOfferId" DROP NOT NULL;
ALTER TABLE proc_purchase_order_lines
  ALTER COLUMN "demandAwardId" DROP NOT NULL,
  ALTER COLUMN "demandItemId" DROP NOT NULL,
  ALTER COLUMN "sourceOfferLineId" DROP NOT NULL;
ALTER TABLE log_shipments
  ADD COLUMN origin TEXT NOT NULL DEFAULT 'sourced',
  ADD COLUMN "historicalFactsJson" JSONB;

ALTER TABLE proc_purchase_orders ADD CONSTRAINT po_origin_sourcing_check CHECK (
  (origin = 'sourced' AND "sourceOfferId" IS NOT NULL)
  OR (origin IN ('external_document', 'external_history') AND "sourceOfferId" IS NULL
      AND "sourceDemandGroupId" IS NULL AND "linkedOrderNo" = ''
      AND "sourceOfferJson" = 'null'::jsonb AND "linkedSalesOrderJson" = 'null'::jsonb)
);
ALTER TABLE proc_purchase_orders ADD CONSTRAINT po_history_pair_check CHECK (
  (origin = 'external_history') = (status = 'historical_executed')
);
ALTER TABLE proc_purchase_orders ADD CONSTRAINT po_history_no_commitment_check CHECK (
  origin <> 'external_history' OR ("supplierConfirmedAt" IS NULL AND "sentAt" IS NULL
    AND "sentByUserId" IS NULL AND ("supplierConfirmationJson" IS NULL OR "supplierConfirmationJson" = 'null'::jsonb))
);
ALTER TABLE proc_purchase_order_lines ADD CONSTRAINT po_line_sourcing_triple_check CHECK (
  num_nonnulls("demandAwardId", "demandItemId", "sourceOfferLineId") IN (0, 3)
);
ALTER TABLE log_shipments ADD CONSTRAINT shipment_origin_check CHECK (
  origin IN ('sourced', 'external_document', 'external_history')
);
ALTER TABLE log_shipments ADD CONSTRAINT shipment_history_pair_check CHECK (
  (origin = 'external_history') = (status = 'historical_executed')
);

CREATE FUNCTION u4_po_origin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.origin IS DISTINCT FROM NEW.origin OR OLD."tenantId" IS DISTINCT FROM NEW."tenantId" THEN
      RAISE EXCEPTION 'PO origin and tenant are immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD.origin = 'external_history' THEN
      RAISE EXCEPTION 'Historical PO is read-only' USING ERRCODE = '23514';
    END IF;
    -- UPDATE holds the parent row lock; child validation takes FOR SHARE.
    IF OLD."sourceDemandGroupId" IS DISTINCT FROM NEW."sourceDemandGroupId"
      AND EXISTS (SELECT 1 FROM proc_purchase_order_lines WHERE "purchaseOrderId" = OLD.id) THEN
      RAISE EXCEPTION 'Referenced PO demand group is immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."sourceOfferId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM proc_supplier_offers WHERE id = NEW."sourceOfferId" AND "tenantId" = NEW."tenantId"
  ) THEN RAISE EXCEPTION 'PO source offer tenant mismatch' USING ERRCODE = '23514'; END IF;
  IF NEW."supplierCompanyId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM crm_companies WHERE id = NEW."supplierCompanyId" AND "tenantId" = NEW."tenantId"
  ) THEN RAISE EXCEPTION 'PO supplier tenant mismatch' USING ERRCODE = '23514'; END IF;
  IF NEW."sourceDemandGroupId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM proc_demand_groups WHERE id = NEW."sourceDemandGroupId" AND "tenantId" = NEW."tenantId"
  ) THEN RAISE EXCEPTION 'PO demand tenant mismatch' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER po_origin_guard BEFORE INSERT OR UPDATE ON proc_purchase_orders
  FOR EACH ROW EXECUTE FUNCTION u4_po_origin_guard();

CREATE FUNCTION u4_po_line_origin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent proc_purchase_orders%ROWTYPE;
BEGIN
  -- Serialize child validation against parent writes; no single-offer-per-PO assumption.
  SELECT * INTO parent FROM proc_purchase_orders WHERE id = NEW."purchaseOrderId" FOR SHARE;
  IF NOT FOUND OR parent."tenantId" <> NEW."tenantId" THEN
    RAISE EXCEPTION 'PO line parent tenant mismatch' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (OLD."purchaseOrderId" IS DISTINCT FROM NEW."purchaseOrderId" OR OLD."tenantId" IS DISTINCT FROM NEW."tenantId")
      AND EXISTS (SELECT 1 FROM log_shipment_lines WHERE "purchaseOrderLineId" = OLD.id) THEN
      RAISE EXCEPTION 'Referenced PO line parent is immutable' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM proc_purchase_orders WHERE id = OLD."purchaseOrderId" AND origin = 'external_history') THEN
      RAISE EXCEPTION 'Historical PO line is read-only' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF parent.origin = 'sourced' THEN
    IF num_nonnulls(NEW."demandAwardId", NEW."demandItemId", NEW."sourceOfferLineId") <> 3 THEN
      RAISE EXCEPTION 'Sourced PO requires complete line sourcing' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM proc_demand_awards a
      JOIN proc_demand_group_items i ON i.id = a."demandItemId"
      JOIN proc_demand_groups g ON g.id = i."demandGroupId"
      JOIN proc_supplier_offer_lines l ON l.id = a."offerLineId"
      JOIN proc_supplier_offers o ON o.id = l."offerId"
      WHERE a.id = NEW."demandAwardId" AND a."tenantId" = NEW."tenantId"
        AND g."tenantId" = NEW."tenantId" AND o."tenantId" = NEW."tenantId"
        AND a."demandItemId" = NEW."demandItemId" AND a."offerLineId" = NEW."sourceOfferLineId"
        AND a."offerId" = o.id AND a."demandGroupId" = g.id
        AND l."demandItemId" = i.id
        AND (parent."sourceDemandGroupId" IS NULL OR parent."sourceDemandGroupId" = g.id)
    ) THEN RAISE EXCEPTION 'PO line sourcing identity or tenant mismatch' USING ERRCODE = '23514'; END IF;
  ELSE
    IF num_nonnulls(NEW."demandAwardId", NEW."demandItemId", NEW."sourceOfferLineId", NEW."sourceSalesOrderLineId") <> 0 THEN
      RAISE EXCEPTION 'External PO cannot carry sourcing links' USING ERRCODE = '23514';
    END IF;
    IF NEW."productId" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM catalog_products WHERE id = NEW."productId" AND "tenantId" = NEW."tenantId"
    ) THEN RAISE EXCEPTION 'External PO product tenant mismatch' USING ERRCODE = '23514'; END IF;
    IF parent.origin = 'external_history' AND (NEW."confirmedQty" <> 0 OR NEW."supplierDispatchedQty" <> 0 OR NEW."receivedQty" <> 0) THEN
      RAISE EXCEPTION 'Historical line cannot project operational quantities' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER po_line_origin_guard BEFORE INSERT OR UPDATE ON proc_purchase_order_lines
  FOR EACH ROW EXECUTE FUNCTION u4_po_line_origin_guard();

CREATE FUNCTION u4_shipment_origin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.origin IS DISTINCT FROM NEW.origin OR OLD."tenantId" IS DISTINCT FROM NEW."tenantId" THEN
      RAISE EXCEPTION 'Shipment origin and tenant are immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD.origin = 'external_history' THEN
      RAISE EXCEPTION 'Historical shipment is read-only' USING ERRCODE = '23514';
    END IF;
    IF OLD."sourcePurchaseOrderId" IS DISTINCT FROM NEW."sourcePurchaseOrderId"
      AND EXISTS (SELECT 1 FROM log_shipment_lines WHERE "shipmentId" = OLD.id AND "purchaseOrderLineId" IS NOT NULL) THEN
      RAISE EXCEPTION 'Referenced shipment PO is immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.origin = 'external_history' AND (NEW.direction <> 'incoming' OR NEW."sourcePurchaseOrderId" IS NULL OR NEW."sourceSalesOrderId" IS NOT NULL) THEN
    RAISE EXCEPTION 'Historical inbound requires its real historical PO' USING ERRCODE = '23514';
  END IF;
  IF NEW."sourcePurchaseOrderId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM proc_purchase_orders p WHERE p.id = NEW."sourcePurchaseOrderId" AND p."tenantId" = NEW."tenantId"
      AND ((p.origin = 'external_history') = (NEW.origin = 'external_history'))
  ) THEN RAISE EXCEPTION 'Shipment PO tenant or history mismatch' USING ERRCODE = '23514'; END IF;
  IF NEW."sourcePurchaseOrderId" IS NOT NULL AND EXISTS (
    SELECT 1 FROM proc_purchase_orders p WHERE p.id = NEW."sourcePurchaseOrderId" AND p.origin <> 'sourced'
  ) AND (NEW."sourceSalesOrderId" IS NOT NULL OR (NEW."linkedSalesOrderJson" IS NOT NULL AND NEW."linkedSalesOrderJson" <> 'null'::jsonb)) THEN
    RAISE EXCEPTION 'External inbound cannot fabricate a sales-order source' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shipment_origin_guard BEFORE INSERT OR UPDATE ON log_shipments
  FOR EACH ROW EXECUTE FUNCTION u4_shipment_origin_guard();

-- History shipment counters must not become active through a child-row write.
CREATE FUNCTION u4_shipment_line_origin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent log_shipments%ROWTYPE;
  source_line proc_purchase_order_lines%ROWTYPE;
BEGIN
  SELECT * INTO parent FROM log_shipments WHERE id = NEW."shipmentId" FOR SHARE;
  IF NOT FOUND OR parent."tenantId" <> NEW."tenantId" THEN
    RAISE EXCEPTION 'Shipment line parent tenant mismatch' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM log_shipments WHERE id = OLD."shipmentId" AND origin = 'external_history') THEN
    RAISE EXCEPTION 'Historical shipment line is read-only' USING ERRCODE = '23514';
  END IF;
  IF parent.origin = 'external_history' AND (NEW."supplierDispatchedQty" <> 0 OR NEW."receivedQty" <> 0
    OR NEW."customerDispatchedQty" <> 0 OR NEW."deliveredQty" <> 0 OR NEW."damagedQty" <> 0 OR NEW."shortageQty" <> 0) THEN
    RAISE EXCEPTION 'Historical shipment line cannot project operational quantities' USING ERRCODE = '23514';
  END IF;
  IF NEW."purchaseOrderLineId" IS NOT NULL THEN
    -- Serialize with PO-line reparenting; its UPDATE checks existing references.
    SELECT * INTO source_line FROM proc_purchase_order_lines WHERE id = NEW."purchaseOrderLineId" FOR SHARE;
    IF NOT FOUND OR source_line."tenantId" IS DISTINCT FROM NEW."tenantId"
      OR source_line."purchaseOrderId" IS DISTINCT FROM parent."sourcePurchaseOrderId" THEN
      RAISE EXCEPTION 'Shipment line PO identity mismatch' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shipment_line_origin_guard BEFORE INSERT OR UPDATE ON log_shipment_lines
  FOR EACH ROW EXECUTE FUNCTION u4_shipment_line_origin_guard();

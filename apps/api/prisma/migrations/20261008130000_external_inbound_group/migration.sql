-- Permanent supplier/reference group; native shipment remains one actual PO leg.
CREATE TABLE external_inbound_groups (
  id UUID PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "supplierCompanyId" UUID NOT NULL REFERENCES crm_companies(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "referenceNormalized" TEXT NOT NULL CHECK (length("referenceNormalized") > 0),
  "sourceHash" TEXT NOT NULL CHECK ("sourceHash" ~ '^[a-f0-9]{64}$'),
  "sourceJson" JSONB NOT NULL CHECK (jsonb_typeof("sourceJson") = 'object'),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX inbound_group_source_key ON external_inbound_groups("tenantId", "supplierCompanyId", "referenceNormalized");
ALTER TABLE log_shipments ADD COLUMN "externalGroupId" UUID REFERENCES external_inbound_groups(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD COLUMN "externalSourceJson" JSONB;
CREATE UNIQUE INDEX inbound_group_parent_key ON log_shipments("externalGroupId", "sourcePurchaseOrderId");
ALTER TABLE log_shipments ADD CONSTRAINT inbound_source_pair_check CHECK (
  ("externalGroupId" IS NULL AND "externalSourceJson" IS NULL)
  OR ("externalGroupId" IS NOT NULL AND "externalSourceJson" IS NOT NULL AND "sourcePurchaseOrderId" IS NOT NULL AND direction = 'incoming')
);

CREATE FUNCTION u6_group_source_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Inbound source group is permanent and immutable' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM crm_companies c WHERE c.id = NEW."supplierCompanyId" AND c."tenantId" = NEW."tenantId") THEN
    RAISE EXCEPTION 'Inbound supplier tenant mismatch' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM external_intake_previews p
    WHERE p."tenantId" = NEW."tenantId" AND p.kind = 'inbound_shipment' AND p.status = 'applying'
      AND p.id::text = NEW."sourceJson"->>'createdByPreviewId'
      AND p."leaseToken"::text = current_setting('toplegen.external_intake_lease_token', true)
      AND p."leaseGeneration"::text = current_setting('toplegen.external_intake_lease_generation', true)
      AND p."leaseUntil" > clock_timestamp()
      AND p."inputJson" = NEW."sourceJson"->'input'
      AND p."inputJson"->>'supplierCompanyId' = NEW."supplierCompanyId"::text
      AND p."inputJson"->>'normalizedReference' = NEW."referenceNormalized"
      AND p."filesJson" = (SELECT jsonb_agg(f - 'storageIdentity') FROM jsonb_array_elements(NEW."sourceJson"->'files') f)
  ) THEN RAISE EXCEPTION 'Inbound group requires live reviewed lease' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inbound_group_source_guard BEFORE INSERT OR UPDATE OR DELETE ON external_inbound_groups
  FOR EACH ROW EXECUTE FUNCTION u6_group_source_guard();

CREATE FUNCTION u6_leg_source_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE g external_inbound_groups%ROWTYPE; p proc_purchase_orders%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."externalGroupId" IS NOT NULL THEN RAISE EXCEPTION 'Inbound source leg is permanent' USING ERRCODE = '23514'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF ROW(NEW."externalGroupId", NEW."externalSourceJson") IS DISTINCT FROM ROW(OLD."externalGroupId", OLD."externalSourceJson")
      OR (OLD."externalGroupId" IS NOT NULL AND ROW(NEW."tenantId", NEW."sourcePurchaseOrderId", NEW.origin, NEW.direction) IS DISTINCT FROM ROW(OLD."tenantId", OLD."sourcePurchaseOrderId", OLD.origin, OLD.direction)) THEN
      RAISE EXCEPTION 'Inbound source binding is immutable; legacy cannot be claimed' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."externalGroupId" IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO g FROM external_inbound_groups WHERE id = NEW."externalGroupId" FOR SHARE;
  SELECT * INTO p FROM proc_purchase_orders WHERE id = NEW."sourcePurchaseOrderId" FOR SHARE;
  IF g.id IS NULL OR p.id IS NULL OR g."tenantId" <> NEW."tenantId" OR p."tenantId" <> NEW."tenantId"
    OR p."supplierCompanyId" IS DISTINCT FROM g."supplierCompanyId"
    OR NEW."externalSourceJson"->'input' IS DISTINCT FROM g."sourceJson"->'input'
    OR NEW."externalSourceJson"->'files' IS DISTINCT FROM g."sourceJson"->'files'
    OR NEW."externalSourceJson"->>'parentPurchaseOrderId' IS DISTINCT FROM p.id::text
    OR (NEW.origin = 'external_history') <> (g."sourceJson"->'input'->>'executionAssessment' = 'historical')
    OR (NEW.origin = 'external_history') <> (p.origin = 'external_history')
    OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(g."sourceJson"->'input'->'lines') l WHERE l->>'purchaseOrderId' = p.id::text)
  THEN RAISE EXCEPTION 'Inbound leg must bind its actual reviewed parent and immutable group' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM external_intake_previews v WHERE v."tenantId" = NEW."tenantId" AND v.kind = 'inbound_shipment' AND v.status = 'applying'
    AND v."leaseToken"::text = current_setting('toplegen.external_intake_lease_token', true)
    AND v."leaseGeneration"::text = current_setting('toplegen.external_intake_lease_generation', true)
    AND v."leaseUntil" > clock_timestamp()) THEN RAISE EXCEPTION 'Inbound leg requires live lease' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inbound_leg_source_guard BEFORE INSERT OR UPDATE OR DELETE ON log_shipments
  FOR EACH ROW EXECUTE FUNCTION u6_leg_source_guard();

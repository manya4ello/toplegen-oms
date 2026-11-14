-- U5 permanent native identity; no legacy row is claimed or rewritten.
ALTER TABLE proc_purchase_orders
  ADD COLUMN "externalSourceReference" TEXT,
  ADD COLUMN "externalSourceReferenceNormalized" TEXT,
  ADD COLUMN "externalSourceIssuedAt" TEXT,
  ADD COLUMN "externalSourceHash" TEXT,
  ADD COLUMN "externalSourceJson" JSONB;
CREATE UNIQUE INDEX "po_tenant_supplier_external_source_key"
  ON proc_purchase_orders ("tenantId", "supplierCompanyId", "externalSourceReferenceNormalized");
ALTER TABLE proc_purchase_orders ADD CONSTRAINT po_external_source_complete CHECK (
  ("externalSourceReference" IS NULL AND "externalSourceReferenceNormalized" IS NULL
   AND "externalSourceIssuedAt" IS NULL AND "externalSourceHash" IS NULL AND "externalSourceJson" IS NULL)
  OR (origin IN ('external_document', 'external_history') AND "supplierCompanyId" IS NOT NULL
   AND num_nonnulls("externalSourceReference", "externalSourceReferenceNormalized", "externalSourceHash", "externalSourceJson") = 4
   AND length("externalSourceReference") > 0 AND length("externalSourceReferenceNormalized") > 0
   AND "externalSourceHash" ~ '^[a-f0-9]{64}$' AND jsonb_typeof("externalSourceJson") = 'object'
   AND jsonb_typeof("externalSourceJson"->'files') = 'array'
   AND jsonb_array_length("externalSourceJson"->'files') BETWEEN 1 AND 10)
);
CREATE FUNCTION u5_po_source_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."externalSourceHash" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM external_intake_previews p
      WHERE p."tenantId" = NEW."tenantId" AND p.kind = 'supplier_po' AND p.status = 'applying'
        AND p."leaseToken"::text = current_setting('toplegen.external_intake_lease_token', true)
        AND p."leaseGeneration"::text = current_setting('toplegen.external_intake_lease_generation', true)
        AND p."leaseUntil" > clock_timestamp()
        AND p."inputJson" = NEW."externalSourceJson"->'input'
        AND p."inputJson"->>'sourceReference' = NEW."externalSourceReference"
        AND p."inputJson"->>'normalizedReference' = NEW."externalSourceReferenceNormalized"
        AND p."inputJson"->>'supplierCompanyId' = NEW."supplierCompanyId"::text
        AND (p."inputJson"->>'sourceIssuedAt') IS NOT DISTINCT FROM NEW."externalSourceIssuedAt"
        AND p."filesJson" = (SELECT jsonb_agg(f - 'storageIdentity') FROM jsonb_array_elements(NEW."externalSourceJson"->'files') f)
    ) THEN RAISE EXCEPTION 'External PO requires its live reviewed source lease' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."externalSourceHash" IS NOT NULL THEN
      RAISE EXCEPTION 'External PO source identity is permanent' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF ROW(NEW."externalSourceReference", NEW."externalSourceReferenceNormalized", NEW."externalSourceIssuedAt",
         NEW."externalSourceHash", NEW."externalSourceJson") IS DISTINCT FROM
     ROW(OLD."externalSourceReference", OLD."externalSourceReferenceNormalized", OLD."externalSourceIssuedAt",
         OLD."externalSourceHash", OLD."externalSourceJson")
     OR (OLD."externalSourceHash" IS NOT NULL AND
       ROW(NEW."supplierCompanyId", NEW."poNo") IS DISTINCT FROM ROW(OLD."supplierCompanyId", OLD."poNo")) THEN
    RAISE EXCEPTION 'External PO source snapshot cannot be claimed or rewritten' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER po_external_source_guard BEFORE INSERT OR UPDATE OR DELETE ON proc_purchase_orders
  FOR EACH ROW EXECUTE FUNCTION u5_po_source_guard();

-- Originals are protected at reservation, before the final intake receipt exists.
-- The immutable native snapshot, not a later preview, owns their metadata.
CREATE FUNCTION u5_po_original_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE candidate attachments%ROWTYPE; parent proc_purchase_orders%ROWTYPE; descriptor jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN candidate := OLD; ELSE candidate := NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD."entityType" = 'purchase_order' AND EXISTS (
    SELECT 1 FROM proc_purchase_orders p, jsonb_array_elements(p."externalSourceJson"->'files') f
    WHERE p.id::text = OLD."entityId" AND p."tenantId" = OLD."tenantId"
      AND f->>'storageIdentity' = OLD."sharedOperationKeyHash"
  ) AND ROW(NEW."entityId", NEW."entityType", NEW."tenantId", NEW."sharedOperationKeyHash") IS DISTINCT FROM
           ROW(OLD."entityId", OLD."entityType", OLD."tenantId", OLD."sharedOperationKeyHash") THEN
    RAISE EXCEPTION 'External PO original identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF candidate."entityType" <> 'purchase_order' THEN RETURN candidate; END IF;
  SELECT * INTO parent FROM proc_purchase_orders
    WHERE id::text = candidate."entityId" AND "tenantId" = candidate."tenantId" FOR SHARE;
  IF NOT FOUND OR parent."externalSourceHash" IS NULL THEN RETURN candidate; END IF;
  SELECT f INTO descriptor FROM jsonb_array_elements(parent."externalSourceJson"->'files') f
    WHERE f->>'storageIdentity' = candidate."sharedOperationKeyHash";
  IF descriptor IS NULL THEN
    IF parent.origin = 'external_history' THEN
      RAISE EXCEPTION 'Historical PO accepts only its reviewed originals' USING ERRCODE = '23514';
    END IF;
    RETURN candidate;
  END IF;
  IF TG_OP = 'DELETE' OR ROW(candidate."fileName", candidate."mimeType", candidate."fileSize"::text, candidate."contentHash")
     IS DISTINCT FROM ROW(descriptor->>'fileName', descriptor->>'mimeType', descriptor->>'fileSize', descriptor->>'contentHash') THEN
    RAISE EXCEPTION 'External PO original bytes and metadata are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN candidate;
END $$;
CREATE TRIGGER po_original_guard BEFORE INSERT OR UPDATE OR DELETE ON attachments
  FOR EACH ROW EXECUTE FUNCTION u5_po_original_guard();

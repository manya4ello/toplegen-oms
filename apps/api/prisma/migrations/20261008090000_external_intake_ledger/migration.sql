CREATE TABLE "external_intake_previews" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "actorUserId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'previewed',
  "inputJson" JSONB NOT NULL,
  "reconciliationJson" JSONB NOT NULL,
  "filesJson" JSONB NOT NULL,
  "previewHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "canonicalJson" JSONB NOT NULL DEFAULT '[]',
  "readyFilesJson" JSONB NOT NULL DEFAULT '[]',
  "receiptJson" JSONB,
  "leaseToken" UUID,
  "leaseUntil" TIMESTAMP(3),
  "leaseGeneration" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "appliedAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "external_intake_previews_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "external_intake_previews_kind_check" CHECK ("kind" IN ('customer_po', 'supplier_po', 'inbound_shipment')),
  CONSTRAINT "external_intake_previews_status_check" CHECK ("status" IN ('previewed', 'applying', 'applied')),
  CONSTRAINT "external_intake_previews_hash_check" CHECK ("previewHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "external_intake_previews_json_check" CHECK (
    jsonb_typeof("inputJson") = 'object' AND jsonb_typeof("reconciliationJson") = 'object'
    AND jsonb_typeof("filesJson") = 'array' AND jsonb_array_length("filesJson") BETWEEN 1 AND 10
    AND jsonb_typeof("canonicalJson") = 'array' AND jsonb_typeof("readyFilesJson") = 'array'
  ),
  CONSTRAINT "external_intake_previews_lease_check" CHECK (
    "leaseGeneration" >= 0 AND (("leaseToken" IS NULL) = ("leaseUntil" IS NULL))
    AND (("status" = 'applying') = ("leaseToken" IS NOT NULL))
    AND (("status" = 'applied') = ("receiptJson" IS NOT NULL))
    AND (("status" = 'applied') = ("appliedAt" IS NOT NULL))
  )
);
CREATE UNIQUE INDEX "external_intake_previews_tenant_id_key" ON "external_intake_previews" ("tenantId", "id");
CREATE INDEX "external_intake_previews_actor_kind_idx" ON "external_intake_previews" ("tenantId", "actorUserId", "kind", "createdAt");
CREATE INDEX "external_intake_previews_lease_idx" ON "external_intake_previews" ("tenantId", "status", "leaseUntil");

CREATE TABLE "external_intake_operations" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "actorUserId" UUID NOT NULL,
  "previewId" UUID NOT NULL,
  "operationKeyHash" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "external_intake_operations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "external_intake_operations_tenant_preview_fkey" FOREIGN KEY ("tenantId", "previewId") REFERENCES "external_intake_previews" ("tenantId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "external_intake_operations_hash_check" CHECK ("operationKeyHash" ~ '^[0-9a-f]{64}$' AND "requestHash" ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX "external_intake_operations_tenant_kind_key" ON "external_intake_operations" ("tenantId", "kind", "operationKeyHash");
CREATE INDEX "external_intake_operations_preview_idx" ON "external_intake_operations" ("tenantId", "previewId");

CREATE TABLE "external_intake_sources" (
  "id" UUID NOT NULL, "tenantId" TEXT NOT NULL, "previewId" UUID NOT NULL,
  "fileId" TEXT NOT NULL, "attachmentId" UUID NOT NULL, "contentHash" TEXT NOT NULL,
  "fileSize" INTEGER NOT NULL, "fileName" TEXT NOT NULL, "mimeType" TEXT NOT NULL,
  "provenanceHash" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "external_intake_sources_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "external_intake_sources_tenant_preview_fkey" FOREIGN KEY ("tenantId", "previewId") REFERENCES external_intake_previews ("tenantId", id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "external_intake_sources_tenant_attachment_fkey" FOREIGN KEY ("tenantId", "attachmentId") REFERENCES attachments ("tenantId", id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "external_intake_sources_hash_check" CHECK ("contentHash" ~ '^[0-9a-f]{64}$' AND "provenanceHash" ~ '^[0-9a-f]{64}$' AND "fileSize" BETWEEN 1 AND 26214400)
);
CREATE UNIQUE INDEX "external_intake_sources_original_key" ON external_intake_sources ("tenantId", "previewId", "fileId", "attachmentId");
CREATE INDEX "external_intake_sources_attachment_idx" ON external_intake_sources ("tenantId", "attachmentId");

CREATE FUNCTION external_intake_source_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p external_intake_previews%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'External intake original binding is immutable' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO p FROM external_intake_previews WHERE id = NEW."previewId" AND "tenantId" = NEW."tenantId";
  IF p.status IS DISTINCT FROM 'applying' OR p."leaseUntil" <= clock_timestamp()
    OR current_setting('toplegen.external_intake_lease_token', true) IS DISTINCT FROM p."leaseToken"::text
    OR current_setting('toplegen.external_intake_lease_generation', true) IS DISTINCT FROM p."leaseGeneration"::text
    OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p."filesJson") f
      WHERE f->>'fileId' = NEW."fileId" AND f->>'contentHash' = NEW."contentHash"
      AND (f->>'fileSize')::integer = NEW."fileSize" AND f->>'fileName' = NEW."fileName" AND f->>'mimeType' = NEW."mimeType")
    OR NOT EXISTS (SELECT 1 FROM attachments a WHERE a.id = NEW."attachmentId" AND a."tenantId" = NEW."tenantId"
      AND a."uploadState" = 'ready' AND a."contentHash" = NEW."contentHash" AND a."fileSize" = NEW."fileSize"
      AND a."fileName" = NEW."fileName" AND a."mimeType" = NEW."mimeType"
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(p."canonicalJson") c WHERE c->>'entityType' = a."entityType" AND c->>'entityId' = a."entityId")) THEN
    RAISE EXCEPTION 'External intake original binding requires a live fence and ready reviewed source' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER external_intake_source_guard BEFORE INSERT OR UPDATE OR DELETE ON external_intake_sources
  FOR EACH ROW EXECUTE FUNCTION external_intake_source_guard();

CREATE FUNCTION external_intake_attachment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW."tenantId", NEW."entityType", NEW."entityId", NEW."fileName", NEW."fileSize", NEW."mimeType", NEW."contentHash", NEW."storageKey", NEW."uploadState")
    IS DISTINCT FROM ROW(OLD."tenantId", OLD."entityType", OLD."entityId", OLD."fileName", OLD."fileSize", OLD."mimeType", OLD."contentHash", OLD."storageKey", OLD."uploadState")
    AND EXISTS (SELECT 1 FROM external_intake_sources s WHERE s."tenantId" = OLD."tenantId" AND s."attachmentId" = OLD.id) THEN
    RAISE EXCEPTION 'External intake original attachment metadata is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER external_intake_attachment_guard BEFORE UPDATE ON attachments
  FOR EACH ROW EXECUTE FUNCTION external_intake_attachment_guard();

CREATE FUNCTION external_intake_operation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'UPDATE' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'External intake operation binding is immutable' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM external_intake_previews p WHERE p.id = NEW."previewId"
    AND p."tenantId" = NEW."tenantId" AND p.kind = NEW.kind AND p."actorUserId" = NEW."actorUserId") THEN
    RAISE EXCEPTION 'External intake operation actor/kind does not match preview' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER external_intake_operation_guard BEFORE INSERT OR UPDATE OR DELETE ON external_intake_operations
  FOR EACH ROW EXECUTE FUNCTION external_intake_operation_guard();

CREATE FUNCTION external_intake_preview_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  source JSONB;
  ready JSONB;
  fenced BOOLEAN;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'previewed' OR NEW."canonicalJson" <> '[]'::jsonb OR NEW."readyFilesJson" <> '[]'::jsonb
      OR NEW."receiptJson" IS NOT NULL OR NEW."appliedAt" IS NOT NULL OR NEW."leaseToken" IS NOT NULL OR NEW."leaseGeneration" <> 0 THEN
      RAISE EXCEPTION 'External intake must start from an immutable preview' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.id, NEW."tenantId", NEW."actorUserId", NEW.kind, NEW."inputJson", NEW."reconciliationJson", NEW."filesJson", NEW."previewHash", NEW."expiresAt", NEW."createdAt")
    IS DISTINCT FROM ROW(OLD.id, OLD."tenantId", OLD."actorUserId", OLD.kind, OLD."inputJson", OLD."reconciliationJson", OLD."filesJson", OLD."previewHash", OLD."expiresAt", OLD."createdAt") THEN
    RAISE EXCEPTION 'External intake reviewed snapshot is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'applied' AND ROW(NEW.status, NEW."canonicalJson", NEW."readyFilesJson", NEW."receiptJson", NEW."appliedAt", NEW."leaseToken", NEW."leaseUntil", NEW."leaseGeneration")
    IS DISTINCT FROM ROW(OLD.status, OLD."canonicalJson", OLD."readyFilesJson", OLD."receiptJson", OLD."appliedAt", OLD."leaseToken", OLD."leaseUntil", OLD."leaseGeneration") THEN
    RAISE EXCEPTION 'External intake terminal receipt is immutable' USING ERRCODE = '23514';
  END IF;
  IF (OLD.status = 'applying' AND NEW.status = 'previewed') OR (OLD.status = 'previewed' AND NEW.status = 'applied') THEN
    RAISE EXCEPTION 'Invalid external intake state transition' USING ERRCODE = '23514';
  END IF;
  fenced := OLD.status = 'applying' AND OLD."leaseUntil" > clock_timestamp()
    AND current_setting('toplegen.external_intake_lease_token', true) = OLD."leaseToken"::text
    AND current_setting('toplegen.external_intake_lease_generation', true) = OLD."leaseGeneration"::text;
  IF NEW."canonicalJson" IS DISTINCT FROM OLD."canonicalJson" OR NEW."readyFilesJson" IS DISTINCT FROM OLD."readyFilesJson"
    OR NEW."receiptJson" IS DISTINCT FROM OLD."receiptJson" OR NEW.status = 'applied' AND OLD.status <> 'applied' THEN
    IF fenced IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'External intake checkpoint requires the current live lease' USING ERRCODE = '23514';
    END IF;
    IF NOT NEW."canonicalJson" @> OLD."canonicalJson" THEN
      RAISE EXCEPTION 'External intake canonical IDs cannot be discarded or replaced' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW."canonicalJson") c GROUP BY c->>'slot' HAVING count(*) > 1)
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW."canonicalJson") c GROUP BY c->>'entityType', c->>'entityId' HAVING count(*) > 1)
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW."canonicalJson") c WHERE c->>'entityType' IS DISTINCT FROM CASE NEW.kind WHEN 'customer_po' THEN 'sales_order' WHEN 'supplier_po' THEN 'purchase_order' ELSE 'shipment' END) THEN
      RAISE EXCEPTION 'External intake canonical slot/type identity is inconsistent' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."leaseToken" IS DISTINCT FROM OLD."leaseToken" AND NEW."leaseToken" IS NOT NULL THEN
    IF OLD.status = 'applied' OR OLD."leaseUntil" > clock_timestamp() OR NEW."leaseGeneration" <> OLD."leaseGeneration" + 1
      OR NEW."leaseUntil" <= clock_timestamp() OR OLD.status = 'previewed' AND OLD."expiresAt" <= clock_timestamp()
      OR NOT EXISTS (SELECT 1 FROM external_intake_operations o WHERE o."tenantId" = NEW."tenantId" AND o."previewId" = NEW.id) THEN
      RAISE EXCEPTION 'External intake lease cannot be claimed by this writer' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."leaseGeneration" <> OLD."leaseGeneration" THEN
    RAISE EXCEPTION 'External intake lease generation changed without a claim' USING ERRCODE = '23514';
  ELSIF NEW."leaseUntil" > OLD."leaseUntil" AND fenced IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'External intake renewal requires the current live lease' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'applied' AND OLD.status <> 'applied' THEN
    IF NEW."receiptJson"->>'previewId' IS DISTINCT FROM NEW.id::text
      OR NEW."receiptJson"->>'previewHash' IS DISTINCT FROM NEW."previewHash"
      OR NEW."receiptJson"->>'kind' IS DISTINCT FROM NEW.kind
      OR NEW."receiptJson"->'canonicalEntities' IS DISTINCT FROM NEW."canonicalJson"
      OR NEW."receiptJson"->'files' IS DISTINCT FROM NEW."readyFilesJson" THEN
      RAISE EXCEPTION 'External intake receipt does not match its reviewed checkpoint' USING ERRCODE = '23514';
    END IF;
    FOR source IN SELECT value FROM jsonb_array_elements(NEW."filesJson") LOOP
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(NEW."readyFilesJson") f WHERE f->>'fileId' = source->>'fileId') THEN
        RAISE EXCEPTION 'External intake original source is still pending' USING ERRCODE = '23514';
      END IF;
    END LOOP;
    FOR ready IN SELECT value FROM jsonb_array_elements(NEW."readyFilesJson") LOOP
      SELECT value INTO source FROM jsonb_array_elements(NEW."filesJson") f WHERE f->>'fileId' = ready->>'fileId';
      IF source IS NULL OR ready->>'contentHash' IS DISTINCT FROM source->>'contentHash'
        OR ready->>'fileSize' IS DISTINCT FROM source->>'fileSize'
        OR ready->>'fileName' IS DISTINCT FROM source->>'fileName'
        OR ready->>'mimeType' IS DISTINCT FROM source->>'mimeType'
        OR ready->'origin' IS DISTINCT FROM source->'origin'
        OR NOT EXISTS (SELECT 1 FROM external_intake_sources s WHERE s."tenantId" = NEW."tenantId" AND s."previewId" = NEW.id
          AND s."fileId" = ready->>'fileId' AND s."attachmentId"::text = ready->>'attachmentId'
          AND s."contentHash" = source->>'contentHash' AND s."provenanceHash" = ready->>'provenanceHash')
        OR NOT EXISTS (SELECT 1 FROM attachments a WHERE a.id::text = ready->>'attachmentId'
          AND a."tenantId" = NEW."tenantId" AND a."uploadState" = 'ready'
          AND a."contentHash" = source->>'contentHash' AND a."fileSize" = (source->>'fileSize')::integer
          AND a."fileName" = source->>'fileName' AND a."mimeType" = source->>'mimeType'
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(NEW."canonicalJson") c
            WHERE c->>'entityType' = a."entityType" AND c->>'entityId' = a."entityId")) THEN
        RAISE EXCEPTION 'External intake source file is not ready on its canonical entity' USING ERRCODE = '23514';
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER external_intake_preview_guard BEFORE INSERT OR UPDATE ON external_intake_previews
  FOR EACH ROW EXECUTE FUNCTION external_intake_preview_guard();

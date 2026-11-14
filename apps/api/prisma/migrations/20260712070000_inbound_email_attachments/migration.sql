BEGIN;

ALTER TABLE "sales_intake_messages"
ADD COLUMN "emailAttachmentDescriptorHash" TEXT,
ADD COLUMN "emailAttachmentDescriptorCount" INTEGER,
ADD COLUMN "emailAttachmentDeclaredTotalSize" BIGINT,
ADD COLUMN "emailAttachmentDescriptorSealedAt" TIMESTAMP(3),
ADD COLUMN "emailAttachmentDescriptorStatus" TEXT,
ADD COLUMN "emailAttachmentFailureCode" TEXT,
ADD COLUMN "emailAttachmentFailureDetail" TEXT,
ADD CONSTRAINT "sales_intake_messages_email_attachment_set_shape_check" CHECK (
  ("emailAttachmentDescriptorHash" IS NULL
    AND "emailAttachmentDescriptorCount" IS NULL
    AND "emailAttachmentDeclaredTotalSize" IS NULL
    AND "emailAttachmentDescriptorSealedAt" IS NULL
    AND "emailAttachmentDescriptorStatus" IS NULL
    AND "emailAttachmentFailureCode" IS NULL
    AND "emailAttachmentFailureDetail" IS NULL)
  OR
  (NULLIF(btrim("emailAttachmentDescriptorHash"), '') IS NOT NULL
    AND "emailAttachmentDescriptorCount" IS NOT NULL
    AND "emailAttachmentDescriptorCount" >= 0
    AND "emailAttachmentDeclaredTotalSize" IS NOT NULL
    AND "emailAttachmentDeclaredTotalSize" >= 0
    AND "emailAttachmentDescriptorSealedAt" IS NOT NULL
    AND "emailAttachmentDescriptorStatus" = 'accepted'
    AND "emailAttachmentFailureCode" IS NULL
    AND "emailAttachmentFailureDetail" IS NULL)
  OR
  (NULLIF(btrim("emailAttachmentDescriptorHash"), '') IS NOT NULL
    AND "emailAttachmentDescriptorCount" IS NOT NULL
    AND "emailAttachmentDescriptorCount" >= 0
    AND "emailAttachmentDeclaredTotalSize" IS NOT NULL
    AND "emailAttachmentDeclaredTotalSize" >= 0
    AND "emailAttachmentDescriptorSealedAt" IS NOT NULL
    AND "emailAttachmentDescriptorStatus" = 'rejected'
    AND NULLIF(btrim("emailAttachmentFailureCode"), '') IS NOT NULL)
);

ALTER TABLE "attachments"
ADD COLUMN "inboundEmailOperationKeyHash" TEXT;

CREATE TABLE "sales_intake_email_attachments" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "threadId" UUID NOT NULL,
  "messageId" UUID NOT NULL,
  "provider" TEXT NOT NULL,
  "connectorId" TEXT NOT NULL,
  "providerMessageId" TEXT NOT NULL,
  "rfcMessageId" TEXT,
  "providerAttachmentId" TEXT,
  "providerPartPath" TEXT NOT NULL,
  "ordinal" INTEGER NOT NULL,
  "fileName" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "contentId" TEXT,
  "disposition" TEXT,
  "declaredSize" INTEGER NOT NULL,
  "attachmentId" UUID,
  "actualSize" INTEGER,
  "contentHash" TEXT,
  "status" TEXT NOT NULL DEFAULT 'observed',
  "failureCode" TEXT,
  "failureDetail" TEXT,
  "processingLeaseToken" UUID,
  "processingLeaseUntil" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "sales_intake_email_attachments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "siea_status_check"
    CHECK ("status" IN ('observed', 'stored', 'failed', 'quarantined')),
  CONSTRAINT "siea_ordinal_check" CHECK ("ordinal" >= 0),
  CONSTRAINT "siea_declared_size_check" CHECK ("declaredSize" >= 0),
  CONSTRAINT "siea_actual_size_check"
    CHECK ("actualSize" IS NULL OR "actualSize" > 0),
  CONSTRAINT "siea_terminal_shape_check" CHECK (
    ("status" = 'observed'
      AND "attachmentId" IS NULL
      AND "failureCode" IS NULL
      AND (("processingLeaseToken" IS NULL AND "processingLeaseUntil" IS NULL)
        OR ("processingLeaseToken" IS NOT NULL AND "processingLeaseUntil" IS NOT NULL)))
    OR
    ("status" = 'stored'
      AND "attachmentId" IS NOT NULL
      AND "actualSize" IS NOT NULL
      AND NULLIF(btrim("contentHash"), '') IS NOT NULL
      AND "failureCode" IS NULL
      AND "failureDetail" IS NULL
      AND "processingLeaseToken" IS NULL
      AND "processingLeaseUntil" IS NULL)
    OR
    ("status" IN ('failed', 'quarantined')
      AND "attachmentId" IS NULL
      AND NULLIF(btrim("failureCode"), '') IS NOT NULL
      AND "processingLeaseToken" IS NULL
      AND "processingLeaseUntil" IS NULL)
  )
);

CREATE UNIQUE INDEX "siea_provider_part_key"
ON "sales_intake_email_attachments"(
  "tenantId", "connectorId", "providerMessageId", "providerPartPath"
);

CREATE UNIQUE INDEX "sales_intake_email_attachments_attachmentId_key"
ON "sales_intake_email_attachments"("attachmentId");

CREATE UNIQUE INDEX "siea_tenant_attachment_key"
ON "sales_intake_email_attachments"("tenantId", "attachmentId");

CREATE UNIQUE INDEX "siea_tenant_id_key"
ON "sales_intake_email_attachments"("tenantId", "id");

CREATE UNIQUE INDEX "siea_message_ordinal_key"
ON "sales_intake_email_attachments"("tenantId", "threadId", "messageId", "ordinal");

CREATE INDEX "siea_message_ordinal_idx"
ON "sales_intake_email_attachments"("tenantId", "threadId", "messageId", "ordinal");

CREATE INDEX "siea_status_updated_idx"
ON "sales_intake_email_attachments"("tenantId", "status", "updatedAt");

CREATE INDEX "siea_status_lease_idx"
ON "sales_intake_email_attachments"("tenantId", "status", "processingLeaseUntil");

CREATE UNIQUE INDEX "attachments_inbound_email_operation_key"
ON "attachments"("tenantId", "inboundEmailOperationKeyHash");

ALTER TABLE "sales_intake_email_attachments"
ADD CONSTRAINT "siea_tenant_thread_fkey"
FOREIGN KEY ("tenantId", "threadId")
REFERENCES "sales_intake_threads"("tenantId", "id")
ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "siea_thread_message_fkey"
FOREIGN KEY ("threadId", "messageId")
REFERENCES "sales_intake_messages"("threadId", "id")
ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "siea_tenant_attachment_fkey"
FOREIGN KEY ("tenantId", "attachmentId")
REFERENCES "attachments"("tenantId", "id")
ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION "sales_intake_email_attachment_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_direction TEXT;
  parent_source_type TEXT;
  parent_descriptor_hash TEXT;
  parent_descriptor_status TEXT;
  attachment_entity_type TEXT;
  attachment_entity_id TEXT;
  attachment_upload_state TEXT;
  attachment_file_size INTEGER;
  attachment_content_hash TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'inbound email attachment manifests are append-only'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'observed' THEN
      RAISE EXCEPTION 'inbound email attachment manifests must start observed'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW."id" IS DISTINCT FROM OLD."id"
      OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
      OR NEW."threadId" IS DISTINCT FROM OLD."threadId"
      OR NEW."messageId" IS DISTINCT FROM OLD."messageId"
      OR NEW."provider" IS DISTINCT FROM OLD."provider"
      OR NEW."connectorId" IS DISTINCT FROM OLD."connectorId"
      OR NEW."providerMessageId" IS DISTINCT FROM OLD."providerMessageId"
      OR NEW."rfcMessageId" IS DISTINCT FROM OLD."rfcMessageId"
      OR NEW."providerAttachmentId" IS DISTINCT FROM OLD."providerAttachmentId"
      OR NEW."providerPartPath" IS DISTINCT FROM OLD."providerPartPath"
      OR NEW."ordinal" IS DISTINCT FROM OLD."ordinal"
      OR NEW."fileName" IS DISTINCT FROM OLD."fileName"
      OR NEW."mimeType" IS DISTINCT FROM OLD."mimeType"
      OR NEW."contentId" IS DISTINCT FROM OLD."contentId"
      OR NEW."disposition" IS DISTINCT FROM OLD."disposition"
      OR NEW."declaredSize" IS DISTINCT FROM OLD."declaredSize"
      OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
      RAISE EXCEPTION 'inbound email attachment source identity is immutable'
        USING ERRCODE = '55000';
    END IF;

    IF OLD."status" IN ('stored', 'failed', 'quarantined') THEN
      RAISE EXCEPTION 'terminal inbound email attachment manifests are immutable'
        USING ERRCODE = '55000';
    END IF;

    IF OLD."status" = 'observed'
      AND NEW."status" NOT IN ('observed', 'stored', 'failed', 'quarantined') THEN
      RAISE EXCEPTION 'invalid inbound email attachment status transition'
        USING ERRCODE = '23514';
    END IF;

    IF OLD."status" = 'observed' AND NEW."status" = 'observed' THEN
      IF OLD."processingLeaseToken" IS NOT NULL
        AND OLD."processingLeaseUntil" > CURRENT_TIMESTAMP
        AND NEW."processingLeaseToken" IS DISTINCT FROM OLD."processingLeaseToken" THEN
        RAISE EXCEPTION 'active inbound email attachment lease cannot be stolen'
          USING ERRCODE = '55000';
      END IF;
    ELSIF OLD."status" = 'observed'
      AND NEW."status" IN ('stored', 'failed', 'quarantined') THEN
      IF OLD."processingLeaseToken" IS NULL
        OR OLD."processingLeaseUntil" IS NULL
        OR NEW."processingLeaseToken" IS NOT NULL
        OR NEW."processingLeaseUntil" IS NOT NULL THEN
        RAISE EXCEPTION 'terminal email attachment transition requires lease ownership and clears the lease'
          USING ERRCODE = '55000';
      END IF;
    END IF;
  END IF;

  -- Global lock order for email intake is thread -> message -> manifests ->
  -- Attachment. FOR UPDATE fences non-key sourceType/direction mutations too.
  SELECT thread."sourceType"
  INTO parent_source_type
  FROM "sales_intake_threads" thread
  WHERE thread."tenantId" = NEW."tenantId"
    AND thread."id" = NEW."threadId"
  FOR UPDATE;

  IF NOT FOUND OR parent_source_type <> 'email' THEN
    RAISE EXCEPTION 'email attachment manifest requires an email source thread'
      USING ERRCODE = '23514';
  END IF;

  SELECT message."direction", message."emailAttachmentDescriptorHash",
    message."emailAttachmentDescriptorStatus"
  INTO parent_direction, parent_descriptor_hash, parent_descriptor_status
  FROM "sales_intake_messages" message
  WHERE message."id" = NEW."messageId"
    AND message."threadId" = NEW."threadId"
  FOR UPDATE;

  IF NOT FOUND
    OR parent_direction <> 'incoming'
    OR NULLIF(btrim(parent_descriptor_hash), '') IS NULL
    OR parent_descriptor_status <> 'accepted' THEN
    RAISE EXCEPTION 'email attachment manifest requires the exact incoming email message'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."status" = 'stored' THEN
    SELECT
      attachment."entityType",
      attachment."entityId",
      attachment."uploadState",
      attachment."fileSize",
      attachment."contentHash"
    INTO
      attachment_entity_type,
      attachment_entity_id,
      attachment_upload_state,
      attachment_file_size,
      attachment_content_hash
    FROM "attachments" attachment
    WHERE attachment."tenantId" = NEW."tenantId"
      AND attachment."id" = NEW."attachmentId"
    FOR UPDATE;

    IF NOT FOUND
      OR attachment_entity_type <> 'sales_intake_message'
      OR attachment_entity_id <> NEW."messageId"::text
      OR attachment_upload_state <> 'ready'
      OR attachment_file_size IS DISTINCT FROM NEW."actualSize"
      OR NULLIF(btrim(attachment_content_hash), '') IS NULL
      OR attachment_content_hash IS DISTINCT FROM NEW."contentHash" THEN
      RAISE EXCEPTION 'stored email manifest requires exact ready message attachment bytes'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "sales_intake_email_attachment_guard"
BEFORE INSERT OR UPDATE OR DELETE
ON "sales_intake_email_attachments"
FOR EACH ROW
EXECUTE FUNCTION "sales_intake_email_attachment_guard"();

CREATE FUNCTION "sales_intake_email_descriptor_set_complete_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target_thread_id UUID;
  target_message_id UUID;
  expected_count INTEGER;
  actual_count INTEGER;
  minimum_ordinal INTEGER;
  maximum_ordinal INTEGER;
  descriptor_status TEXT;
BEGIN
  IF TG_TABLE_NAME = 'sales_intake_messages' THEN
    target_thread_id := NEW."threadId";
    target_message_id := NEW."id";
  ELSE
    target_thread_id := COALESCE(NEW."threadId", OLD."threadId");
    target_message_id := COALESCE(NEW."messageId", OLD."messageId");
  END IF;

  SELECT message."emailAttachmentDescriptorCount",
    message."emailAttachmentDescriptorStatus"
  INTO expected_count, descriptor_status
  FROM "sales_intake_messages" message
  WHERE message."threadId" = target_thread_id
    AND message."id" = target_message_id;

  IF expected_count IS NULL THEN RETURN NULL; END IF;

  SELECT COUNT(*)::integer, MIN(manifest."ordinal"), MAX(manifest."ordinal")
  INTO actual_count, minimum_ordinal, maximum_ordinal
  FROM "sales_intake_email_attachments" manifest
  WHERE manifest."threadId" = target_thread_id
    AND manifest."messageId" = target_message_id;

  IF descriptor_status = 'rejected' AND actual_count <> 0 THEN
    RAISE EXCEPTION 'rejected email attachment descriptor set must have zero part manifests'
      USING ERRCODE = '23514';
  ELSIF descriptor_status = 'accepted' AND (
    actual_count <> expected_count
    OR (expected_count > 0
      AND (minimum_ordinal <> 0 OR maximum_ordinal <> expected_count - 1))) THEN
    RAISE EXCEPTION 'sealed email attachment descriptor set must be complete and contiguous'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "sales_intake_email_descriptor_set_message_complete"
AFTER INSERT OR UPDATE
ON "sales_intake_messages"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "sales_intake_email_descriptor_set_complete_guard"();

CREATE CONSTRAINT TRIGGER "sales_intake_email_descriptor_set_manifest_complete"
AFTER INSERT OR UPDATE OR DELETE
ON "sales_intake_email_attachments"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "sales_intake_email_descriptor_set_complete_guard"();

CREATE OR REPLACE FUNCTION "proc_supplier_email_thread_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "proc_supplier_responses" response
    WHERE response."tenantId" = OLD."tenantId"
      AND response."sourceThreadId" = OLD."id"
      AND response."sourceKind" = 'email'
  ) OR EXISTS (
    SELECT 1 FROM "sales_intake_email_attachments" manifest
    WHERE manifest."tenantId" = OLD."tenantId"
      AND manifest."threadId" = OLD."id"
  ) OR EXISTS (
    SELECT 1 FROM "sales_intake_messages" message
    WHERE message."threadId" = OLD."id"
      AND message."emailAttachmentDescriptorHash" IS NOT NULL
  ) THEN
    IF TG_OP = 'DELETE'
      OR NEW."id" IS DISTINCT FROM OLD."id"
      OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
      OR NEW."sourceType" IS DISTINCT FROM OLD."sourceType" THEN
      RAISE EXCEPTION 'email source thread provenance is immutable while referenced'
        USING ERRCODE = '55000';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "proc_supplier_email_message_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
    AND OLD."emailAttachmentDescriptorHash" IS NOT NULL
    AND (
      NEW."emailAttachmentDescriptorHash" IS DISTINCT FROM OLD."emailAttachmentDescriptorHash"
      OR NEW."emailAttachmentDescriptorCount" IS DISTINCT FROM OLD."emailAttachmentDescriptorCount"
      OR NEW."emailAttachmentDeclaredTotalSize" IS DISTINCT FROM OLD."emailAttachmentDeclaredTotalSize"
      OR NEW."emailAttachmentDescriptorSealedAt" IS DISTINCT FROM OLD."emailAttachmentDescriptorSealedAt"
      OR NEW."emailAttachmentDescriptorStatus" IS DISTINCT FROM OLD."emailAttachmentDescriptorStatus"
      OR NEW."emailAttachmentFailureCode" IS DISTINCT FROM OLD."emailAttachmentFailureCode"
      OR NEW."emailAttachmentFailureDetail" IS DISTINCT FROM OLD."emailAttachmentFailureDetail"
    ) THEN
    RAISE EXCEPTION 'sealed email attachment descriptor set is immutable'
      USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "proc_supplier_responses" response
    WHERE response."sourceThreadId" = OLD."threadId"
      AND response."sourceMessageId" = OLD."id"
      AND response."sourceKind" = 'email'
  ) OR EXISTS (
    SELECT 1 FROM "sales_intake_email_attachments" manifest
    WHERE manifest."threadId" = OLD."threadId"
      AND manifest."messageId" = OLD."id"
  ) OR OLD."emailAttachmentDescriptorHash" IS NOT NULL THEN
    IF TG_OP = 'DELETE'
      OR NEW."id" IS DISTINCT FROM OLD."id"
      OR NEW."threadId" IS DISTINCT FROM OLD."threadId"
      OR NEW."direction" IS DISTINCT FROM OLD."direction" THEN
      RAISE EXCEPTION 'email source message provenance is immutable while referenced'
        USING ERRCODE = '55000';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "proc_supplier_evidence_attachment_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "proc_supplier_response_evidence_artifacts" artifact
    WHERE artifact."tenantId" = OLD."tenantId"
      AND artifact."attachmentId" = OLD."id"
      AND artifact."captureStatus" = 'ready'
  ) OR EXISTS (
    SELECT 1
    FROM "sales_intake_email_attachments" manifest
    WHERE manifest."tenantId" = OLD."tenantId"
      AND manifest."attachmentId" = OLD."id"
      AND manifest."status" = 'stored'
  ) THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'attachments linked to ready evidence are immutable'
        USING ERRCODE = '55000';
    END IF;

    IF NEW."id" IS DISTINCT FROM OLD."id"
      OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
      OR NEW."entityType" IS DISTINCT FROM OLD."entityType"
      OR NEW."entityId" IS DISTINCT FROM OLD."entityId"
      OR NEW."fileName" IS DISTINCT FROM OLD."fileName"
      OR NEW."fileSize" IS DISTINCT FROM OLD."fileSize"
      OR NEW."mimeType" IS DISTINCT FROM OLD."mimeType"
      OR NEW."uploadedBy" IS DISTINCT FROM OLD."uploadedBy"
      OR NEW."uploadedByUserId" IS DISTINCT FROM OLD."uploadedByUserId"
      OR NEW."storageKey" IS DISTINCT FROM OLD."storageKey"
      OR NEW."operationKeyHash" IS DISTINCT FROM OLD."operationKeyHash"
      OR NEW."inboundEmailOperationKeyHash" IS DISTINCT FROM OLD."inboundEmailOperationKeyHash"
      OR NEW."operationRequestHash" IS DISTINCT FROM OLD."operationRequestHash"
      OR NEW."contentHash" IS DISTINCT FROM OLD."contentHash"
      OR NEW."uploadState" IS DISTINCT FROM OLD."uploadState"
      OR NEW."uploadLeaseToken" IS DISTINCT FROM OLD."uploadLeaseToken"
      OR NEW."uploadLeaseUntil" IS DISTINCT FROM OLD."uploadLeaseUntil"
      OR NEW."uploadedAt" IS DISTINCT FROM OLD."uploadedAt" THEN
      RAISE EXCEPTION 'attachment provenance is immutable after ready evidence is linked'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

COMMIT;

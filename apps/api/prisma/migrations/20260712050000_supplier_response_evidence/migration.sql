BEGIN;

CREATE UNIQUE INDEX "proc_supplier_inquiries_tenant_id_key"
ON "proc_supplier_inquiries"("tenantId", "id");

CREATE UNIQUE INDEX "sales_intake_messages_thread_id_key"
ON "sales_intake_messages"("threadId", "id");

CREATE UNIQUE INDEX "sales_intake_threads_tenant_id_key"
ON "sales_intake_threads"("tenantId", "id");

CREATE UNIQUE INDEX "attachments_tenant_id_key"
ON "attachments"("tenantId", "id");

ALTER TABLE "proc_supplier_responses"
DROP CONSTRAINT "proc_supplier_responses_supplierInquiryId_fkey",
DROP CONSTRAINT "proc_supplier_responses_sourceThreadId_fkey",
DROP CONSTRAINT "proc_supplier_responses_sourceMessageId_fkey";

ALTER TABLE "proc_supplier_responses"
ALTER COLUMN "sourceThreadId" DROP NOT NULL,
ALTER COLUMN "sourceMessageId" DROP NOT NULL,
ADD COLUMN "sourceKind" TEXT NOT NULL DEFAULT 'email',
ADD COLUMN "sourceAuthenticity" TEXT NOT NULL DEFAULT 'provider_observed',
ADD COLUMN "sourceChannel" TEXT NOT NULL DEFAULT 'email',
ADD COLUMN "sourceExternalId" TEXT,
ADD COLUMN "sourceOccurredAt" TIMESTAMP(3) NOT NULL DEFAULT TIMESTAMP '1970-01-01 00:00:00',
ADD COLUMN "sourceFingerprint" TEXT NOT NULL DEFAULT '',
ADD COLUMN "evidenceManifestHash" TEXT NOT NULL DEFAULT '',
ADD COLUMN "attestedByUserId" UUID,
ADD COLUMN "attestedAt" TIMESTAMP(3),
ADD COLUMN "attestationNote" TEXT;

UPDATE "proc_supplier_responses"
SET
  "sourceExternalId" = COALESCE(
    NULLIF("providerMessageIdSnapshot", ''),
    "sourceMessageId"::text
  ),
  "sourceOccurredAt" = "receivedAtSnapshot",
  "sourceFingerprint" = concat(
    'email:',
    "sourceMessageId"::text,
    ':',
    COALESCE(NULLIF("providerMessageIdSnapshot", ''), 'no-provider-id'),
    ':',
    "contentHash"
  ),
  "evidenceManifestHash" = md5('');

CREATE TABLE "proc_supplier_response_evidence_artifacts" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "responseId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "attachmentId" UUID,
    "providerAttachmentId" TEXT,
    "providerPartPath" TEXT,
    "fileNameSnapshot" TEXT,
    "declaredMimeType" TEXT,
    "detectedMimeType" TEXT,
    "byteSize" INTEGER,
    "byteHash" TEXT,
    "contentIdSnapshot" TEXT,
    "dispositionSnapshot" TEXT,
    "provenanceJson" JSONB NOT NULL,
    "textSnapshot" TEXT,
    "captureStatus" TEXT NOT NULL DEFAULT 'ready',
    "securityStatus" TEXT NOT NULL DEFAULT 'not_scanned',
    "capturedByUserId" UUID,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proc_supplier_response_evidence_artifacts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "proc_supplier_response_evidence_artifacts_kind_check" CHECK (
      "kind" IN ('email_body', 'email_attachment', 'uploaded_file', 'manual_attestation')
    ),
    CONSTRAINT "proc_supplier_response_evidence_artifacts_capture_check" CHECK (
      "captureStatus" IN ('pending', 'ready', 'failed')
    ),
    CONSTRAINT "proc_supplier_response_evidence_artifacts_security_check" CHECK (
      "securityStatus" IN ('not_scanned', 'structurally_validated', 'quarantined', 'not_applicable')
    ),
    CONSTRAINT "proc_supplier_response_evidence_artifacts_shape_check" CHECK (
      (
        "kind" = 'email_body'
        AND "attachmentId" IS NULL
        AND "textSnapshot" IS NOT NULL
        AND "securityStatus" = 'not_applicable'
      )
      OR (
        "kind" = 'manual_attestation'
        AND "attachmentId" IS NULL
        AND "textSnapshot" IS NOT NULL
        AND "capturedByUserId" IS NOT NULL
        AND "securityStatus" = 'not_applicable'
      )
      OR (
        "kind" = 'email_attachment'
        AND "attachmentId" IS NOT NULL
        AND "byteSize" IS NOT NULL
        AND "byteSize" > 0
        AND NULLIF(btrim("byteHash"), '') IS NOT NULL
        AND (
          NULLIF(btrim("providerAttachmentId"), '') IS NOT NULL
          OR NULLIF(btrim("providerPartPath"), '') IS NOT NULL
        )
        AND "securityStatus" IN ('not_scanned', 'structurally_validated', 'quarantined')
      )
      OR (
        "kind" = 'uploaded_file'
        AND "attachmentId" IS NOT NULL
        AND "byteSize" IS NOT NULL
        AND "byteSize" > 0
        AND NULLIF(btrim("byteHash"), '') IS NOT NULL
        AND "capturedByUserId" IS NOT NULL
        AND "securityStatus" IN ('not_scanned', 'structurally_validated', 'quarantined')
      )
    )
);

CREATE TABLE "proc_supplier_evidence_extractions" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "artifactId" UUID NOT NULL,
    "attemptNo" INTEGER NOT NULL,
    "extractorKind" TEXT NOT NULL,
    "provider" TEXT,
    "model" TEXT,
    "extractorVersion" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "resultIdentity" TEXT,
    "resultHash" TEXT,
    "providerCompletedAt" TIMESTAMP(3),
    "extractedTextSnapshot" TEXT,
    "extractedTextHash" TEXT,
    "pageMetadataJson" JSONB,
    "segmentMetadataJson" JSONB,
    "rawOutputSanitized" TEXT,
    "failureCode" TEXT,
    "failureDetail" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proc_supplier_evidence_extractions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "proc_supplier_evidence_extractions_status_check" CHECK (
      "status" IN ('running', 'provider_succeeded', 'succeeded', 'failed', 'needs_manual')
    ),
    CONSTRAINT "proc_supplier_evidence_extractions_shape_check" CHECK (
      (
        "status" = 'running'
        AND NULLIF(btrim("leaseToken"), '') IS NOT NULL
        AND "leaseUntil" IS NOT NULL
        AND "resultIdentity" IS NULL
        AND "resultHash" IS NULL
        AND "providerCompletedAt" IS NULL
        AND "extractedTextSnapshot" IS NULL
        AND "extractedTextHash" IS NULL
        AND "completedAt" IS NULL
        AND "failureCode" IS NULL
        AND "failureDetail" IS NULL
      )
      OR (
        "status" = 'provider_succeeded'
        AND "leaseToken" IS NULL
        AND "leaseUntil" IS NULL
        AND NULLIF(btrim("resultIdentity"), '') IS NOT NULL
        AND NULLIF(btrim("resultHash"), '') IS NOT NULL
        AND "providerCompletedAt" IS NOT NULL
        AND "extractedTextSnapshot" IS NOT NULL
        AND NULLIF(btrim("extractedTextHash"), '') IS NOT NULL
        AND "completedAt" IS NULL
        AND "failureCode" IS NULL
        AND "failureDetail" IS NULL
      )
      OR (
        "status" = 'succeeded'
        AND "leaseToken" IS NULL
        AND "leaseUntil" IS NULL
        AND NULLIF(btrim("resultIdentity"), '') IS NOT NULL
        AND NULLIF(btrim("resultHash"), '') IS NOT NULL
        AND "providerCompletedAt" IS NOT NULL
        AND "extractedTextSnapshot" IS NOT NULL
        AND NULLIF(btrim("extractedTextHash"), '') IS NOT NULL
        AND "completedAt" IS NOT NULL
        AND "failureCode" IS NULL
        AND "failureDetail" IS NULL
      )
      OR (
        "status" = 'failed'
        AND "leaseToken" IS NULL
        AND "leaseUntil" IS NULL
        AND "completedAt" IS NOT NULL
        AND NULLIF(btrim("failureCode"), '') IS NOT NULL
      )
      OR (
        "status" = 'needs_manual'
        AND "leaseToken" IS NULL
        AND "leaseUntil" IS NULL
        AND "completedAt" IS NOT NULL
      )
    )
);

CREATE TABLE "proc_supplier_response_evidence_operations" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "supplierInquiryId" UUID NOT NULL,
    "responseId" UUID,
    "artifactId" UUID,
    "subjectType" TEXT NOT NULL,
    "subjectId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "actorUserId" UUID NOT NULL,
    "operationKeyHash" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "responseJson" JSONB,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "failureCode" TEXT,
    "failureDetail" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proc_supplier_response_evidence_operations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "proc_supplier_response_evidence_operations_subject_check" CHECK (
      "subjectType" IN ('inquiry', 'response', 'artifact')
    ),
    CONSTRAINT "proc_supplier_response_evidence_operations_kind_check" CHECK (
      "kind" IN ('capture', 'extract', 'parse', 'manual_create', 'manual_correct', 'review')
    ),
    CONSTRAINT "proc_supplier_response_evidence_operations_status_check" CHECK (
      "status" IN ('running', 'completed', 'failed')
    ),
    CONSTRAINT "proc_supplier_response_evidence_operations_shape_check" CHECK (
      (
        "subjectType" = 'inquiry'
        AND "subjectId" = "supplierInquiryId"
        AND "responseId" IS NULL
        AND "artifactId" IS NULL
      )
      OR (
        "subjectType" = 'response'
        AND "responseId" IS NOT NULL
        AND "subjectId" = "responseId"
        AND "artifactId" IS NULL
      )
      OR (
        "subjectType" = 'artifact'
        AND "responseId" IS NOT NULL
        AND "artifactId" IS NOT NULL
        AND "subjectId" = "artifactId"
      )
    ),
    CONSTRAINT "proc_supplier_response_evidence_operations_lifecycle_check" CHECK (
      "retryCount" >= 0
      AND (
        (
          "status" = 'running'
          AND NULLIF(btrim("leaseToken"), '') IS NOT NULL
          AND "leaseUntil" IS NOT NULL
          AND "responseJson" IS NULL
          AND "failureCode" IS NULL
          AND "failureDetail" IS NULL
          AND "completedAt" IS NULL
        )
        OR (
          "status" = 'completed'
          AND "leaseToken" IS NULL
          AND "leaseUntil" IS NULL
          AND "responseJson" IS NOT NULL
          AND "failureCode" IS NULL
          AND "failureDetail" IS NULL
          AND "completedAt" IS NOT NULL
        )
        OR (
          "status" = 'failed'
          AND "leaseToken" IS NULL
          AND "leaseUntil" IS NULL
          AND "responseJson" IS NULL
          AND NULLIF(btrim("failureCode"), '') IS NOT NULL
          AND "completedAt" IS NOT NULL
        )
      )
    )
);

CREATE UNIQUE INDEX "proc_supplier_responses_tenantId_sourceFingerprint_key"
ON "proc_supplier_responses"("tenantId", "sourceFingerprint");
CREATE UNIQUE INDEX "proc_supplier_responses_tenant_id_key"
ON "proc_supplier_responses"("tenantId", "id");
CREATE UNIQUE INDEX "proc_supplier_responses_tenant_inquiry_id_key"
ON "proc_supplier_responses"("tenantId", "supplierInquiryId", "id");

CREATE UNIQUE INDEX "proc_supplier_response_evidence_artifacts_responseId_ordina_key"
ON "proc_supplier_response_evidence_artifacts"("responseId", "ordinal");
CREATE UNIQUE INDEX "proc_supplier_evidence_artifact_response_provider_key"
ON "proc_supplier_response_evidence_artifacts"("responseId", "providerAttachmentId");
CREATE UNIQUE INDEX "proc_supplier_evidence_artifact_response_part_key"
ON "proc_supplier_response_evidence_artifacts"("responseId", "providerPartPath");
CREATE UNIQUE INDEX "proc_supplier_evidence_artifacts_tenant_id_key"
ON "proc_supplier_response_evidence_artifacts"("tenantId", "id");
CREATE UNIQUE INDEX "proc_supplier_evidence_artifacts_tenant_response_id_key"
ON "proc_supplier_response_evidence_artifacts"("tenantId", "responseId", "id");
CREATE INDEX "proc_supplier_response_evidence_artifacts_tenantId_response_idx"
ON "proc_supplier_response_evidence_artifacts"("tenantId", "responseId");
CREATE INDEX "proc_supplier_response_evidence_artifacts_tenantId_captureS_idx"
ON "proc_supplier_response_evidence_artifacts"("tenantId", "captureStatus", "securityStatus");
CREATE INDEX "proc_supplier_response_evidence_artifacts_attachmentId_idx"
ON "proc_supplier_response_evidence_artifacts"("attachmentId");
CREATE INDEX "proc_supplier_response_evidence_artifacts_byteHash_idx"
ON "proc_supplier_response_evidence_artifacts"("byteHash");

CREATE UNIQUE INDEX "proc_supplier_evidence_extractions_artifactId_attemptNo_key"
ON "proc_supplier_evidence_extractions"("artifactId", "attemptNo");
CREATE UNIQUE INDEX "proc_supplier_evidence_extractions_result_identity_key"
ON "proc_supplier_evidence_extractions"("tenantId", "extractorKind", "resultIdentity");
CREATE INDEX "proc_supplier_evidence_extractions_tenantId_status_leaseUnt_idx"
ON "proc_supplier_evidence_extractions"("tenantId", "status", "leaseUntil");
CREATE INDEX "proc_supplier_evidence_extractions_tenantId_artifactId_inpu_idx"
ON "proc_supplier_evidence_extractions"("tenantId", "artifactId", "inputHash");

CREATE UNIQUE INDEX "proc_supplier_response_evidence_operations_tenantId_subject_key"
ON "proc_supplier_response_evidence_operations"("tenantId", "subjectType", "subjectId", "kind", "operationKeyHash");
CREATE INDEX "proc_supplier_response_evidence_operations_tenantId_supplie_idx"
ON "proc_supplier_response_evidence_operations"("tenantId", "supplierInquiryId", "kind");
CREATE INDEX "proc_supplier_response_evidence_operations_tenantId_status__idx"
ON "proc_supplier_response_evidence_operations"("tenantId", "status", "leaseUntil");
CREATE INDEX "proc_supplier_response_evidence_operations_responseId_idx"
ON "proc_supplier_response_evidence_operations"("responseId");
CREATE INDEX "proc_supplier_response_evidence_operations_artifactId_idx"
ON "proc_supplier_response_evidence_operations"("artifactId");

ALTER TABLE "proc_supplier_responses"
ADD CONSTRAINT "proc_supplier_responses_source_kind_check" CHECK (
  "sourceKind" IN ('email', 'manual_upload', 'manual_entry')
),
ADD CONSTRAINT "proc_supplier_responses_authenticity_check" CHECK (
  "sourceAuthenticity" IN ('provider_observed', 'operator_uploaded', 'operator_attested')
),
ADD CONSTRAINT "proc_supplier_responses_source_shape_check" CHECK (
  (
    "sourceKind" = 'email'
    AND "sourceAuthenticity" = 'provider_observed'
    AND "sourceThreadId" IS NOT NULL
    AND "sourceMessageId" IS NOT NULL
    AND lower(btrim("sourceChannel")) = 'email'
    AND NULLIF(btrim("sourceExternalId"), '') IS NOT NULL
    AND "sourceOccurredAt" <> TIMESTAMP '1970-01-01 00:00:00'
    AND "attestedByUserId" IS NULL
    AND "attestedAt" IS NULL
    AND "attestationNote" IS NULL
  )
  OR (
    "sourceKind" = 'manual_upload'
    AND "sourceAuthenticity" = 'operator_uploaded'
    AND "sourceThreadId" IS NULL
    AND "sourceMessageId" IS NULL
    AND NULLIF(btrim("sourceChannel"), '') IS NOT NULL
    AND lower(btrim("sourceChannel")) <> 'email'
    AND NULLIF(btrim("sourceExternalId"), '') IS NOT NULL
    AND "sourceOccurredAt" <> TIMESTAMP '1970-01-01 00:00:00'
    AND "createdByUserId" IS NOT NULL
    AND "attestedByUserId" IS NOT NULL
    AND "attestedAt" IS NOT NULL
    AND NULLIF(btrim("attestationNote"), '') IS NOT NULL
  )
  OR (
    "sourceKind" = 'manual_entry'
    AND "sourceAuthenticity" = 'operator_attested'
    AND "sourceThreadId" IS NULL
    AND "sourceMessageId" IS NULL
    AND NULLIF(btrim("sourceChannel"), '') IS NOT NULL
    AND lower(btrim("sourceChannel")) <> 'email'
    AND "sourceOccurredAt" <> TIMESTAMP '1970-01-01 00:00:00'
    AND "createdByUserId" IS NOT NULL
    AND "attestedByUserId" IS NOT NULL
    AND "attestedAt" IS NOT NULL
    AND NULLIF(btrim("attestationNote"), '') IS NOT NULL
  )
),
ADD CONSTRAINT "proc_supplier_responses_evidence_identity_check" CHECK (
  NULLIF(btrim("sourceFingerprint"), '') IS NOT NULL
  AND NULLIF(btrim("evidenceManifestHash"), '') IS NOT NULL
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "proc_supplier_responses" response
    LEFT JOIN "sales_intake_threads" thread
      ON thread."tenantId" = response."tenantId"
      AND thread."id" = response."sourceThreadId"
    LEFT JOIN "sales_intake_messages" message
      ON message."threadId" = response."sourceThreadId"
      AND message."id" = response."sourceMessageId"
    WHERE response."sourceKind" = 'email'
      AND (
        thread."id" IS NULL
        OR lower(btrim(thread."sourceType")) <> 'email'
        OR message."id" IS NULL
        OR message."direction" <> 'incoming'
      )
  ) THEN
    RAISE EXCEPTION 'existing supplier response has invalid email source provenance'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

ALTER TABLE "proc_supplier_responses"
ADD CONSTRAINT "psr_tenant_inquiry_fkey"
FOREIGN KEY ("tenantId", "supplierInquiryId") REFERENCES "proc_supplier_inquiries"("tenantId", "id")
ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "psr_tenant_thread_fkey"
FOREIGN KEY ("tenantId", "sourceThreadId") REFERENCES "sales_intake_threads"("tenantId", "id")
ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "psr_thread_message_fkey"
FOREIGN KEY ("sourceThreadId", "sourceMessageId") REFERENCES "sales_intake_messages"("threadId", "id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_supplier_response_evidence_artifacts"
ADD CONSTRAINT "psrea_tenant_response_fkey"
FOREIGN KEY ("tenantId", "responseId") REFERENCES "proc_supplier_responses"("tenantId", "id")
ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "psrea_tenant_attachment_fkey"
FOREIGN KEY ("tenantId", "attachmentId") REFERENCES "attachments"("tenantId", "id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_supplier_evidence_extractions"
ADD CONSTRAINT "psee_tenant_artifact_fkey"
FOREIGN KEY ("tenantId", "artifactId") REFERENCES "proc_supplier_response_evidence_artifacts"("tenantId", "id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_supplier_response_evidence_operations"
ADD CONSTRAINT "psreo_tenant_inquiry_fkey"
FOREIGN KEY ("tenantId", "supplierInquiryId") REFERENCES "proc_supplier_inquiries"("tenantId", "id")
ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "psreo_tenant_response_fkey"
FOREIGN KEY ("tenantId", "supplierInquiryId", "responseId") REFERENCES "proc_supplier_responses"("tenantId", "supplierInquiryId", "id")
ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "psreo_tenant_artifact_fkey"
FOREIGN KEY ("tenantId", "responseId", "artifactId") REFERENCES "proc_supplier_response_evidence_artifacts"("tenantId", "responseId", "id")
ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION "proc_supplier_response_validate_email_source"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  thread_source_type TEXT;
  message_direction TEXT;
BEGIN
  IF NEW."sourceKind" = 'email' THEN
    SELECT thread."sourceType"
    INTO thread_source_type
    FROM "sales_intake_threads" thread
    WHERE thread."tenantId" = NEW."tenantId"
      AND thread."id" = NEW."sourceThreadId"
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'email source thread does not exist in tenant'
        USING ERRCODE = '23503';
    END IF;

    SELECT message."direction"
    INTO message_direction
    FROM "sales_intake_messages" message
    WHERE message."threadId" = NEW."sourceThreadId"
      AND message."id" = NEW."sourceMessageId"
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'email source message does not belong to source thread'
        USING ERRCODE = '23503';
    END IF;

    IF lower(btrim(thread_source_type)) <> 'email'
      OR message_direction <> 'incoming' THEN
      RAISE EXCEPTION 'supplier response email provenance requires an incoming email message'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_response_email_source_check"
BEFORE INSERT OR UPDATE OF "tenantId", "sourceKind", "sourceAuthenticity", "sourceChannel", "sourceThreadId", "sourceMessageId"
ON "proc_supplier_responses"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_response_validate_email_source"();

CREATE FUNCTION "proc_supplier_email_thread_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "proc_supplier_responses" response
    WHERE response."tenantId" = OLD."tenantId"
      AND response."sourceThreadId" = OLD."id"
      AND response."sourceKind" = 'email'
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

CREATE TRIGGER "proc_supplier_email_thread_guard"
BEFORE UPDATE OR DELETE
ON "sales_intake_threads"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_email_thread_guard"();

CREATE FUNCTION "proc_supplier_email_message_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "proc_supplier_responses" response
    WHERE response."sourceThreadId" = OLD."threadId"
      AND response."sourceMessageId" = OLD."id"
      AND response."sourceKind" = 'email'
  ) THEN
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

CREATE TRIGGER "proc_supplier_email_message_guard"
BEFORE UPDATE OR DELETE
ON "sales_intake_messages"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_email_message_guard"();

CREATE FUNCTION "proc_supplier_evidence_artifact_validate_source"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  response_source_kind TEXT;
  response_authenticity TEXT;
  attachment_entity_type TEXT;
  attachment_entity_id TEXT;
  attachment_upload_state TEXT;
  attachment_file_size INTEGER;
  attachment_content_hash TEXT;
  attachment_uploaded_by_user_id TEXT;
BEGIN
  SELECT response."sourceKind", response."sourceAuthenticity"
  INTO response_source_kind, response_authenticity
  FROM "proc_supplier_responses" response
  WHERE response."tenantId" = NEW."tenantId"
    AND response."id" = NEW."responseId"
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'evidence artifact response does not exist in tenant'
      USING ERRCODE = '23503';
  END IF;

  IF NOT (
    (NEW."kind" IN ('email_body', 'email_attachment')
      AND response_source_kind = 'email'
      AND response_authenticity = 'provider_observed')
    OR (NEW."kind" = 'uploaded_file'
      AND response_source_kind = 'manual_upload'
      AND response_authenticity = 'operator_uploaded')
    OR (NEW."kind" = 'manual_attestation'
      AND response_source_kind = 'manual_entry'
      AND response_authenticity = 'operator_attested')
  ) THEN
    RAISE EXCEPTION 'evidence artifact kind does not match response provenance'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."kind" IN ('email_attachment', 'uploaded_file') THEN
    SELECT
      attachment."entityType",
      attachment."entityId",
      attachment."uploadState",
      attachment."fileSize",
      attachment."contentHash",
      attachment."uploadedByUserId"
    INTO
      attachment_entity_type,
      attachment_entity_id,
      attachment_upload_state,
      attachment_file_size,
      attachment_content_hash,
      attachment_uploaded_by_user_id
    FROM "attachments" attachment
    WHERE attachment."tenantId" = NEW."tenantId"
      AND attachment."id" = NEW."attachmentId"
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'evidence artifact attachment does not exist in tenant'
        USING ERRCODE = '23503';
    END IF;

    IF attachment_entity_type <> 'proc_supplier_response'
      OR attachment_entity_id <> NEW."responseId"::text
      OR attachment_upload_state <> 'ready'
      OR attachment_file_size IS DISTINCT FROM NEW."byteSize"
      OR NULLIF(btrim(attachment_content_hash), '') IS NULL
      OR attachment_content_hash IS DISTINCT FROM NEW."byteHash" THEN
      RAISE EXCEPTION 'evidence artifact attachment metadata does not match response and byte snapshots'
        USING ERRCODE = '23514';
    END IF;

    IF NEW."kind" = 'uploaded_file'
      AND attachment_uploaded_by_user_id IS DISTINCT FROM NEW."capturedByUserId"::text THEN
      RAISE EXCEPTION 'operator upload actor does not match attachment uploader'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_evidence_artifact_source_check"
BEFORE INSERT OR UPDATE
ON "proc_supplier_response_evidence_artifacts"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_evidence_artifact_validate_source"();

CREATE FUNCTION "proc_supplier_evidence_artifact_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."captureStatus" = 'ready' THEN
      RAISE EXCEPTION 'ready evidence artifacts are append-only'
        USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."captureStatus" = 'ready'
    AND (
      NEW."id" IS DISTINCT FROM OLD."id"
      OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
      OR NEW."responseId" IS DISTINCT FROM OLD."responseId"
      OR NEW."ordinal" IS DISTINCT FROM OLD."ordinal"
      OR NEW."kind" IS DISTINCT FROM OLD."kind"
      OR NEW."attachmentId" IS DISTINCT FROM OLD."attachmentId"
      OR NEW."providerAttachmentId" IS DISTINCT FROM OLD."providerAttachmentId"
      OR NEW."providerPartPath" IS DISTINCT FROM OLD."providerPartPath"
      OR NEW."fileNameSnapshot" IS DISTINCT FROM OLD."fileNameSnapshot"
      OR NEW."declaredMimeType" IS DISTINCT FROM OLD."declaredMimeType"
      OR NEW."detectedMimeType" IS DISTINCT FROM OLD."detectedMimeType"
      OR NEW."byteSize" IS DISTINCT FROM OLD."byteSize"
      OR NEW."byteHash" IS DISTINCT FROM OLD."byteHash"
      OR NEW."contentIdSnapshot" IS DISTINCT FROM OLD."contentIdSnapshot"
      OR NEW."dispositionSnapshot" IS DISTINCT FROM OLD."dispositionSnapshot"
      OR NEW."provenanceJson" IS DISTINCT FROM OLD."provenanceJson"
      OR NEW."textSnapshot" IS DISTINCT FROM OLD."textSnapshot"
      OR NEW."capturedByUserId" IS DISTINCT FROM OLD."capturedByUserId"
      OR NEW."capturedAt" IS DISTINCT FROM OLD."capturedAt"
      OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
    ) THEN
    RAISE EXCEPTION 'ready evidence artifact provenance is immutable'
      USING ERRCODE = '55000';
  END IF;

  IF (OLD."captureStatus" = 'pending' AND NEW."captureStatus" NOT IN ('pending', 'ready', 'failed'))
    OR (OLD."captureStatus" = 'ready' AND NEW."captureStatus" <> 'ready')
    OR (OLD."captureStatus" = 'failed' AND NEW."captureStatus" <> 'failed') THEN
    RAISE EXCEPTION 'invalid evidence capture status transition'
      USING ERRCODE = '23514';
  END IF;

  IF (OLD."securityStatus" = 'not_scanned' AND NEW."securityStatus" NOT IN ('not_scanned', 'structurally_validated', 'quarantined'))
    OR (OLD."securityStatus" = 'structurally_validated' AND NEW."securityStatus" NOT IN ('structurally_validated', 'quarantined'))
    OR (OLD."securityStatus" = 'quarantined' AND NEW."securityStatus" <> 'quarantined')
    OR (OLD."securityStatus" = 'not_applicable' AND NEW."securityStatus" <> 'not_applicable') THEN
    RAISE EXCEPTION 'invalid evidence security status transition'
      USING ERRCODE = '23514';
  END IF;

  IF (NEW."captureStatus" <> 'ready' OR NEW."securityStatus" <> 'structurally_validated')
    AND EXISTS (
      SELECT 1
      FROM "proc_supplier_evidence_extractions" extraction
      WHERE extraction."tenantId" = OLD."tenantId"
        AND extraction."artifactId" = OLD."id"
        AND extraction."status" IN ('running', 'provider_succeeded')
    ) THEN
    RAISE EXCEPTION 'artifact cannot leave extraction-eligible state while an extraction is active'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_evidence_artifact_guard"
BEFORE UPDATE OR DELETE
ON "proc_supplier_response_evidence_artifacts"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_evidence_artifact_guard"();

CREATE FUNCTION "proc_supplier_evidence_attachment_guard"()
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
      OR NEW."contentHash" IS DISTINCT FROM OLD."contentHash"
      OR NEW."uploadState" IS DISTINCT FROM OLD."uploadState"
      OR NEW."uploadedAt" IS DISTINCT FROM OLD."uploadedAt" THEN
      RAISE EXCEPTION 'attachment provenance is immutable after ready evidence is linked'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_evidence_attachment_guard"
BEFORE UPDATE OR DELETE
ON "attachments"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_evidence_attachment_guard"();

CREATE FUNCTION "proc_supplier_response_validate_existing_evidence"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  has_evidence BOOLEAN;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM "proc_supplier_response_evidence_artifacts" artifact
    WHERE artifact."tenantId" = OLD."tenantId"
      AND artifact."responseId" = OLD."id"
      AND artifact."captureStatus" = 'ready'
  ) INTO has_evidence;

  IF NEW."evidenceManifestHash" IS DISTINCT FROM OLD."evidenceManifestHash"
    AND pg_trigger_depth() <= 1 THEN
    RAISE EXCEPTION 'evidence manifest is maintained by evidence artifact triggers'
      USING ERRCODE = '55000';
  END IF;

  IF has_evidence
    AND (
      NEW."id" IS DISTINCT FROM OLD."id"
      OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
      OR NEW."supplierInquiryId" IS DISTINCT FROM OLD."supplierInquiryId"
      OR NEW."sourceThreadId" IS DISTINCT FROM OLD."sourceThreadId"
      OR NEW."sourceMessageId" IS DISTINCT FROM OLD."sourceMessageId"
      OR NEW."sourceKind" IS DISTINCT FROM OLD."sourceKind"
      OR NEW."sourceAuthenticity" IS DISTINCT FROM OLD."sourceAuthenticity"
      OR NEW."sourceChannel" IS DISTINCT FROM OLD."sourceChannel"
      OR NEW."sourceExternalId" IS DISTINCT FROM OLD."sourceExternalId"
      OR NEW."sourceOccurredAt" IS DISTINCT FROM OLD."sourceOccurredAt"
      OR NEW."sourceFingerprint" IS DISTINCT FROM OLD."sourceFingerprint"
      OR NEW."attestedByUserId" IS DISTINCT FROM OLD."attestedByUserId"
      OR NEW."attestedAt" IS DISTINCT FROM OLD."attestedAt"
      OR NEW."attestationNote" IS DISTINCT FROM OLD."attestationNote"
      OR NEW."subjectSnapshot" IS DISTINCT FROM OLD."subjectSnapshot"
      OR NEW."senderSnapshot" IS DISTINCT FROM OLD."senderSnapshot"
      OR NEW."bodyTextSnapshot" IS DISTINCT FROM OLD."bodyTextSnapshot"
      OR NEW."receivedAtSnapshot" IS DISTINCT FROM OLD."receivedAtSnapshot"
      OR NEW."providerMessageIdSnapshot" IS DISTINCT FROM OLD."providerMessageIdSnapshot"
      OR NEW."contentHash" IS DISTINCT FROM OLD."contentHash"
      OR NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId"
      OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
    ) THEN
    RAISE EXCEPTION 'supplier response provenance is immutable after ready evidence exists'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_response_existing_evidence_check"
BEFORE UPDATE
ON "proc_supplier_responses"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_response_validate_existing_evidence"();

CREATE FUNCTION "proc_supplier_response_refresh_evidence_manifest"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW."captureStatus" = 'ready')
    OR (
      TG_OP = 'UPDATE'
      AND OLD."captureStatus" IS DISTINCT FROM 'ready'
      AND NEW."captureStatus" = 'ready'
    ) THEN
    PERFORM 1
    FROM "proc_supplier_responses" response
    WHERE response."tenantId" = NEW."tenantId"
      AND response."id" = NEW."responseId"
    FOR UPDATE;

    UPDATE "proc_supplier_responses" response
    SET "evidenceManifestHash" = (
      SELECT md5(COALESCE(string_agg(
        jsonb_build_object(
          'id', artifact."id",
          'ordinal', artifact."ordinal",
          'kind', artifact."kind",
          'attachmentId', artifact."attachmentId",
          'providerAttachmentId', artifact."providerAttachmentId",
          'providerPartPath', artifact."providerPartPath",
          'fileName', artifact."fileNameSnapshot",
          'declaredMimeType', artifact."declaredMimeType",
          'detectedMimeType', artifact."detectedMimeType",
          'byteSize', artifact."byteSize",
          'byteHash', artifact."byteHash",
          'contentId', artifact."contentIdSnapshot",
          'disposition', artifact."dispositionSnapshot",
          'provenance', artifact."provenanceJson",
          'text', artifact."textSnapshot",
          'capturedByUserId', artifact."capturedByUserId",
          'capturedAt', artifact."capturedAt"
        )::text,
        chr(30) ORDER BY artifact."ordinal", artifact."id"
      ), ''))
      FROM "proc_supplier_response_evidence_artifacts" artifact
      WHERE artifact."tenantId" = NEW."tenantId"
        AND artifact."responseId" = NEW."responseId"
        AND artifact."captureStatus" = 'ready'
    )
    WHERE response."tenantId" = NEW."tenantId"
      AND response."id" = NEW."responseId";
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_response_refresh_evidence_manifest"
AFTER INSERT OR UPDATE OF "captureStatus"
ON "proc_supplier_response_evidence_artifacts"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_response_refresh_evidence_manifest"();

CREATE FUNCTION "proc_supplier_evidence_extraction_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  artifact_kind TEXT;
  artifact_capture_status TEXT;
  artifact_security_status TEXT;
  artifact_byte_hash TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'evidence extraction attempts are append-only'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'running' THEN
      RAISE EXCEPTION 'evidence extraction attempts must start in running state'
        USING ERRCODE = '23514';
    END IF;

    SELECT
      artifact."kind",
      artifact."captureStatus",
      artifact."securityStatus",
      artifact."byteHash"
    INTO
      artifact_kind,
      artifact_capture_status,
      artifact_security_status,
      artifact_byte_hash
    FROM "proc_supplier_response_evidence_artifacts" artifact
    WHERE artifact."tenantId" = NEW."tenantId"
      AND artifact."id" = NEW."artifactId"
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'extraction artifact does not exist in tenant'
        USING ERRCODE = '23503';
    END IF;

    IF artifact_kind NOT IN ('email_attachment', 'uploaded_file')
      OR artifact_capture_status <> 'ready'
      OR artifact_security_status <> 'structurally_validated'
      OR NULLIF(btrim(artifact_byte_hash), '') IS NULL
      OR NEW."inputHash" IS DISTINCT FROM artifact_byte_hash THEN
      RAISE EXCEPTION 'extraction requires a ready structurally validated file and exact byte hash input'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
    OR NEW."artifactId" IS DISTINCT FROM OLD."artifactId"
    OR NEW."attemptNo" IS DISTINCT FROM OLD."attemptNo"
    OR NEW."extractorKind" IS DISTINCT FROM OLD."extractorKind"
    OR NEW."provider" IS DISTINCT FROM OLD."provider"
    OR NEW."model" IS DISTINCT FROM OLD."model"
    OR NEW."extractorVersion" IS DISTINCT FROM OLD."extractorVersion"
    OR NEW."inputHash" IS DISTINCT FROM OLD."inputHash"
    OR NEW."startedAt" IS DISTINCT FROM OLD."startedAt"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'evidence extraction attempt identity is immutable'
      USING ERRCODE = '55000';
  END IF;

  IF OLD."status" IN ('provider_succeeded', 'succeeded')
    AND (
      NEW."resultIdentity" IS DISTINCT FROM OLD."resultIdentity"
      OR NEW."resultHash" IS DISTINCT FROM OLD."resultHash"
      OR NEW."providerCompletedAt" IS DISTINCT FROM OLD."providerCompletedAt"
      OR NEW."extractedTextSnapshot" IS DISTINCT FROM OLD."extractedTextSnapshot"
      OR NEW."extractedTextHash" IS DISTINCT FROM OLD."extractedTextHash"
      OR NEW."pageMetadataJson" IS DISTINCT FROM OLD."pageMetadataJson"
      OR NEW."segmentMetadataJson" IS DISTINCT FROM OLD."segmentMetadataJson"
      OR NEW."rawOutputSanitized" IS DISTINCT FROM OLD."rawOutputSanitized"
    ) THEN
    RAISE EXCEPTION 'provider checkpoint evidence is immutable'
      USING ERRCODE = '55000';
  END IF;

  IF OLD."status" = 'running'
    AND NEW."status" NOT IN ('running', 'provider_succeeded', 'failed', 'needs_manual') THEN
    RAISE EXCEPTION 'succeeded finalization requires provider_succeeded checkpoint'
      USING ERRCODE = '23514';
  ELSIF OLD."status" = 'provider_succeeded'
    AND NEW."status" NOT IN ('provider_succeeded', 'succeeded', 'failed', 'needs_manual') THEN
    RAISE EXCEPTION 'invalid provider checkpoint transition'
      USING ERRCODE = '23514';
  ELSIF OLD."status" IN ('succeeded', 'failed', 'needs_manual') THEN
    RAISE EXCEPTION 'terminal evidence extraction attempts are immutable'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_evidence_extraction_guard"
BEFORE INSERT OR UPDATE OR DELETE
ON "proc_supplier_evidence_extractions"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_evidence_extraction_guard"();

CREATE FUNCTION "proc_supplier_response_evidence_operation_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'evidence operations are append-only'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'running' THEN
      RAISE EXCEPTION 'evidence operations must start in running state'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
    OR NEW."supplierInquiryId" IS DISTINCT FROM OLD."supplierInquiryId"
    OR NEW."responseId" IS DISTINCT FROM OLD."responseId"
    OR NEW."artifactId" IS DISTINCT FROM OLD."artifactId"
    OR NEW."subjectType" IS DISTINCT FROM OLD."subjectType"
    OR NEW."subjectId" IS DISTINCT FROM OLD."subjectId"
    OR NEW."kind" IS DISTINCT FROM OLD."kind"
    OR NEW."actorUserId" IS DISTINCT FROM OLD."actorUserId"
    OR NEW."operationKeyHash" IS DISTINCT FROM OLD."operationKeyHash"
    OR NEW."requestHash" IS DISTINCT FROM OLD."requestHash"
    OR NEW."startedAt" IS DISTINCT FROM OLD."startedAt"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'evidence operation identity is immutable'
      USING ERRCODE = '55000';
  END IF;

  IF OLD."status" IN ('completed', 'failed') THEN
    RAISE EXCEPTION 'terminal evidence operations are immutable'
      USING ERRCODE = '55000';
  END IF;

  IF OLD."status" = 'running' AND NEW."status" NOT IN ('running', 'completed', 'failed') THEN
    RAISE EXCEPTION 'invalid evidence operation transition'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."status" = 'running' THEN
    IF NEW."leaseToken" IS DISTINCT FROM OLD."leaseToken" THEN
      IF NEW."retryCount" <> OLD."retryCount" + 1 THEN
        RAISE EXCEPTION 'lease takeover must increment retry count exactly once'
          USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."retryCount" <> OLD."retryCount" THEN
      RAISE EXCEPTION 'lease renewal cannot change retry count'
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."retryCount" <> OLD."retryCount" THEN
    RAISE EXCEPTION 'terminal transition cannot change retry count'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_response_evidence_operation_guard"
BEFORE INSERT OR UPDATE OR DELETE
ON "proc_supplier_response_evidence_operations"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_response_evidence_operation_guard"();

INSERT INTO "proc_supplier_response_evidence_artifacts" (
  "id",
  "tenantId",
  "responseId",
  "ordinal",
  "kind",
  "declaredMimeType",
  "detectedMimeType",
  "byteSize",
  "byteHash",
  "provenanceJson",
  "textSnapshot",
  "captureStatus",
  "securityStatus",
  "capturedByUserId",
  "capturedAt",
  "createdAt"
)
SELECT
  gen_random_uuid(),
  response."tenantId",
  response."id",
  0,
  'email_body',
  'text/plain',
  'text/plain',
  octet_length(response."bodyTextSnapshot"),
  response."contentHash",
  jsonb_build_object(
    'sourceKind', 'email',
    'sourceThreadId', response."sourceThreadId",
    'sourceMessageId', response."sourceMessageId",
    'providerMessageId', response."providerMessageIdSnapshot",
    'subject', response."subjectSnapshot",
    'sender', response."senderSnapshot"
  ),
  response."bodyTextSnapshot",
  'ready',
  'not_applicable',
  response."createdByUserId",
  response."createdAt",
  response."createdAt"
FROM "proc_supplier_responses" response;

CREATE FUNCTION "proc_supplier_response_set_email_evidence_defaults"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW."evidenceManifestHash" := md5('');

  IF NEW."sourceKind" = 'email' THEN
    IF NEW."sourceExternalId" IS NULL OR btrim(NEW."sourceExternalId") = '' THEN
      NEW."sourceExternalId" := COALESCE(
        NULLIF(NEW."providerMessageIdSnapshot", ''),
        NEW."sourceMessageId"::text
      );
    END IF;
    IF NEW."sourceOccurredAt" = TIMESTAMP '1970-01-01 00:00:00' THEN
      NEW."sourceOccurredAt" := NEW."receivedAtSnapshot";
    END IF;
    IF NEW."sourceFingerprint" = '' THEN
      NEW."sourceFingerprint" := concat(
        'email:',
        NEW."sourceMessageId"::text,
        ':',
        COALESCE(NULLIF(NEW."providerMessageIdSnapshot", ''), 'no-provider-id'),
        ':',
        NEW."contentHash"
      );
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_response_email_evidence_defaults"
BEFORE INSERT ON "proc_supplier_responses"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_response_set_email_evidence_defaults"();

CREATE FUNCTION "proc_supplier_response_create_email_body_artifact"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."sourceKind" = 'email' THEN
    INSERT INTO "proc_supplier_response_evidence_artifacts" (
      "id",
      "tenantId",
      "responseId",
      "ordinal",
      "kind",
      "declaredMimeType",
      "detectedMimeType",
      "byteSize",
      "byteHash",
      "provenanceJson",
      "textSnapshot",
      "captureStatus",
      "securityStatus",
      "capturedByUserId",
      "capturedAt",
      "createdAt"
    ) VALUES (
      gen_random_uuid(),
      NEW."tenantId",
      NEW."id",
      0,
      'email_body',
      'text/plain',
      'text/plain',
      octet_length(NEW."bodyTextSnapshot"),
      NEW."contentHash",
      jsonb_build_object(
        'sourceKind', 'email',
        'sourceThreadId', NEW."sourceThreadId",
        'sourceMessageId', NEW."sourceMessageId",
        'providerMessageId', NEW."providerMessageIdSnapshot",
        'subject', NEW."subjectSnapshot",
        'sender', NEW."senderSnapshot"
      ),
      NEW."bodyTextSnapshot",
      'ready',
      'not_applicable',
      NEW."createdByUserId",
      NEW."createdAt",
      NEW."createdAt"
    );
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_response_email_body_artifact"
AFTER INSERT ON "proc_supplier_responses"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_response_create_email_body_artifact"();

COMMIT;

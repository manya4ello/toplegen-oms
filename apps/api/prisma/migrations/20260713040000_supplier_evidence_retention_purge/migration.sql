BEGIN;

ALTER TABLE "proc_supplier_response_evidence_artifacts"
  ADD COLUMN "rawBytesPurgedAt" TIMESTAMP(3),
  ADD COLUMN "rawBytesPurgeReason" TEXT,
  ADD CONSTRAINT "proc_supplier_evidence_retention_purge_check" CHECK (
    (
      "rawBytesPurgedAt" IS NULL
      AND "rawBytesPurgeReason" IS NULL
    )
    OR (
      "kind" IN ('email_attachment', 'uploaded_file')
      AND "rawBytesPurgedAt" IS NOT NULL
      AND "rawBytesPurgeReason" = 'retention_expired'
      AND "rawBytesPurgedAt" >= "retentionUntil"
    )
  );

CREATE INDEX "proc_supplier_evidence_retention_purge_idx"
  ON "proc_supplier_response_evidence_artifacts"(
    "tenantId", "retentionUntil", "rawBytesPurgedAt"
  );

CREATE INDEX "proc_supplier_evidence_retention_due_idx"
  ON "proc_supplier_response_evidence_artifacts"(
    "rawBytesPurgedAt", "retentionUntil", "attachmentId"
  );

CREATE FUNCTION "proc_supplier_evidence_retention_purge_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."rawBytesPurgedAt" IS DISTINCT FROM OLD."rawBytesPurgedAt"
    OR NEW."rawBytesPurgeReason" IS DISTINCT FROM OLD."rawBytesPurgeReason" THEN
    IF OLD."rawBytesPurgedAt" IS NOT NULL
      OR OLD."rawBytesPurgeReason" IS NOT NULL
      OR OLD."captureStatus" <> 'ready'
      OR NEW."rawBytesPurgedAt" IS NULL
      OR NEW."rawBytesPurgeReason" <> 'retention_expired'
      OR NEW."rawBytesPurgedAt" < OLD."retentionUntil"
      OR NOT EXISTS (
        SELECT 1
        FROM "attachments" attachment
        WHERE attachment."tenantId" = OLD."tenantId"
          AND attachment."id" = OLD."attachmentId"
          AND attachment."uploadState" = 'retention_purge_pending'
          AND NULLIF(btrim(attachment."uploadLeaseToken"), '') IS NOT NULL
      ) THEN
      RAISE EXCEPTION 'supplier evidence retention purge metadata is append-only'
        USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_evidence_retention_purge_guard"
BEFORE UPDATE
ON "proc_supplier_response_evidence_artifacts"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_evidence_retention_purge_guard"();

-- Purge metadata does not alter the immutable source descriptor. Limiting the
-- source trigger to its actual inputs lets a completed retention sweep preserve
-- provenance after the Attachment row has deliberately stopped being ready.
DROP TRIGGER "proc_supplier_evidence_artifact_source_check"
  ON "proc_supplier_response_evidence_artifacts";

CREATE TRIGGER "proc_supplier_evidence_artifact_source_check"
BEFORE INSERT OR UPDATE OF
  "tenantId",
  "responseId",
  "kind",
  "attachmentId",
  "providerAttachmentId",
  "providerPartPath",
  "fileNameSnapshot",
  "declaredMimeType",
  "byteSize",
  "byteHash",
  "contentIdSnapshot",
  "dispositionSnapshot",
  "capturedByUserId",
  "captureStatus",
  "securityStatus",
  "malwareScanStatus",
  "malwareScanner",
  "malwareScannerVersion",
  "malwareThreat",
  "malwareScannedAt",
  "retentionUntil"
ON "proc_supplier_response_evidence_artifacts"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_evidence_artifact_validate_source"();

-- Once a retention lease is claimed, no new extraction may start against the
-- bytes. Existing normalized extraction results remain immutable evidence.
CREATE OR REPLACE FUNCTION "proc_supplier_evidence_extraction_requires_malware_clean"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "proc_supplier_response_evidence_artifacts" artifact
    JOIN "attachments" attachment
      ON attachment."tenantId" = artifact."tenantId"
      AND attachment."id" = artifact."attachmentId"
    WHERE artifact."tenantId" = NEW."tenantId"
      AND artifact."id" = NEW."artifactId"
      AND artifact."captureStatus" = 'ready'
      AND artifact."kind" IN ('email_attachment', 'uploaded_file')
      AND artifact."securityStatus" = 'structurally_validated'
      AND artifact."malwareScanStatus" = 'clean'
      AND artifact."rawBytesPurgedAt" IS NULL
      AND attachment."uploadState" = 'ready'
  ) THEN
    RAISE EXCEPTION 'supplier evidence extraction requires malware-clean bytes'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

-- Extraction operations exist before native validation reads the binary. Lock
-- the Attachment row while an operation starts or takes over so the purge
-- claim and extraction reservation have a single database-serialized order.
CREATE FUNCTION "proc_supplier_evidence_operation_requires_retained_bytes"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."kind" <> 'extract' OR NEW."status" <> 'running' THEN
    RETURN NEW;
  END IF;

  PERFORM 1
  FROM "proc_supplier_response_evidence_artifacts" artifact
  JOIN "attachments" attachment
    ON attachment."tenantId" = artifact."tenantId"
    AND attachment."id" = artifact."attachmentId"
  WHERE artifact."tenantId" = NEW."tenantId"
    AND artifact."id" = NEW."artifactId"
    AND artifact."captureStatus" = 'ready'
    AND artifact."kind" IN ('email_attachment', 'uploaded_file')
    AND artifact."rawBytesPurgedAt" IS NULL
    AND attachment."uploadState" = 'ready'
  FOR UPDATE OF attachment;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'evidence extraction operation requires retained ready bytes'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_evidence_operation_requires_retained_bytes"
BEFORE INSERT OR UPDATE OF "status", "leaseToken", "leaseUntil"
ON "proc_supplier_response_evidence_operations"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_evidence_operation_requires_retained_bytes"();

CREATE OR REPLACE FUNCTION "proc_supplier_evidence_attachment_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  provenance_unchanged BOOLEAN := FALSE;
  retention_claim BOOLEAN := FALSE;
  retention_finalize BOOLEAN := FALSE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    provenance_unchanged :=
      NEW."id" IS NOT DISTINCT FROM OLD."id"
      AND NEW."tenantId" IS NOT DISTINCT FROM OLD."tenantId"
      AND NEW."entityType" IS NOT DISTINCT FROM OLD."entityType"
      AND NEW."entityId" IS NOT DISTINCT FROM OLD."entityId"
      AND NEW."entityLabel" IS NOT DISTINCT FROM OLD."entityLabel"
      AND NEW."fileName" IS NOT DISTINCT FROM OLD."fileName"
      AND NEW."fileSize" IS NOT DISTINCT FROM OLD."fileSize"
      AND NEW."mimeType" IS NOT DISTINCT FROM OLD."mimeType"
      AND NEW."category" IS NOT DISTINCT FROM OLD."category"
      AND NEW."notes" IS NOT DISTINCT FROM OLD."notes"
      AND NEW."uploadedBy" IS NOT DISTINCT FROM OLD."uploadedBy"
      AND NEW."uploadedByUserId" IS NOT DISTINCT FROM OLD."uploadedByUserId"
      AND NEW."operationKeyHash" IS NOT DISTINCT FROM OLD."operationKeyHash"
      AND NEW."inboundEmailOperationKeyHash" IS NOT DISTINCT FROM OLD."inboundEmailOperationKeyHash"
      AND NEW."operationRequestHash" IS NOT DISTINCT FROM OLD."operationRequestHash"
      AND NEW."contentHash" IS NOT DISTINCT FROM OLD."contentHash"
      AND NEW."uploadedAt" IS NOT DISTINCT FROM OLD."uploadedAt";

    retention_claim :=
      OLD."uploadState" IN ('ready', 'retention_purge_pending')
      AND NEW."uploadState" = 'retention_purge_pending'
      AND NULLIF(btrim(NEW."uploadLeaseToken"), '') IS NOT NULL
      AND NEW."uploadLeaseUntil" IS NOT NULL
      AND provenance_unchanged
      AND NEW."storageKey" IS NOT DISTINCT FROM OLD."storageKey";

    retention_finalize :=
      OLD."uploadState" = 'retention_purge_pending'
      AND NEW."uploadState" = 'retention_purged'
      AND NULLIF(btrim(OLD."uploadLeaseToken"), '') IS NOT NULL
      AND NEW."storageKey" IS NULL
      AND NEW."uploadLeaseToken" IS NULL
      AND NEW."uploadLeaseUntil" IS NULL
      AND provenance_unchanged;
  END IF;

  IF retention_claim THEN
    IF NOT EXISTS (
      SELECT 1
      FROM "proc_supplier_response_evidence_artifacts" artifact
      WHERE artifact."tenantId" = OLD."tenantId"
        AND artifact."attachmentId" = OLD."id"
        AND artifact."captureStatus" = 'ready'
        AND artifact."kind" IN ('email_attachment', 'uploaded_file')
        AND artifact."rawBytesPurgedAt" IS NULL
        AND artifact."retentionUntil" <= clock_timestamp()
    ) OR EXISTS (
      SELECT 1
      FROM "proc_supplier_response_evidence_artifacts" artifact
      WHERE artifact."tenantId" = OLD."tenantId"
        AND artifact."attachmentId" = OLD."id"
        AND artifact."captureStatus" = 'ready'
        AND artifact."kind" IN ('email_attachment', 'uploaded_file')
        AND artifact."rawBytesPurgedAt" IS NULL
        AND artifact."retentionUntil" > clock_timestamp()
    ) OR EXISTS (
      SELECT 1
      FROM "proc_supplier_response_evidence_artifacts" artifact
      JOIN "proc_supplier_evidence_extractions" extraction
        ON extraction."tenantId" = artifact."tenantId"
        AND extraction."artifactId" = artifact."id"
      WHERE artifact."tenantId" = OLD."tenantId"
        AND artifact."attachmentId" = OLD."id"
        AND artifact."captureStatus" = 'ready'
        AND artifact."kind" IN ('email_attachment', 'uploaded_file')
        AND artifact."rawBytesPurgedAt" IS NULL
        AND extraction."status" IN ('running', 'provider_succeeded')
    ) OR EXISTS (
      SELECT 1
      FROM "proc_supplier_response_evidence_artifacts" artifact
      JOIN "proc_supplier_response_evidence_operations" operation
        ON operation."tenantId" = artifact."tenantId"
        AND operation."artifactId" = artifact."id"
      WHERE artifact."tenantId" = OLD."tenantId"
        AND artifact."attachmentId" = OLD."id"
        AND artifact."captureStatus" = 'ready'
        AND artifact."kind" IN ('email_attachment', 'uploaded_file')
        AND artifact."rawBytesPurgedAt" IS NULL
        AND operation."kind" = 'extract'
        AND operation."status" = 'running'
        AND operation."leaseUntil" > clock_timestamp()
    ) THEN
      RAISE EXCEPTION 'attachment is not eligible for supplier evidence retention purge'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF retention_finalize THEN
    IF NOT EXISTS (
      SELECT 1
      FROM "proc_supplier_response_evidence_artifacts" artifact
      WHERE artifact."tenantId" = OLD."tenantId"
        AND artifact."attachmentId" = OLD."id"
        AND artifact."captureStatus" = 'ready'
        AND artifact."kind" IN ('email_attachment', 'uploaded_file')
    ) OR EXISTS (
      SELECT 1
      FROM "proc_supplier_response_evidence_artifacts" artifact
      WHERE artifact."tenantId" = OLD."tenantId"
        AND artifact."attachmentId" = OLD."id"
        AND artifact."captureStatus" = 'ready'
        AND artifact."kind" IN ('email_attachment', 'uploaded_file')
        AND artifact."rawBytesPurgedAt" IS NULL
    ) THEN
      RAISE EXCEPTION 'attachment retention purge cannot finalize before evidence redaction'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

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

ALTER TABLE "proc_supplier_response_evidence_artifacts"
  ADD COLUMN "malwareScanStatus" TEXT,
  ADD COLUMN "malwareScanner" TEXT,
  ADD COLUMN "malwareScannerVersion" TEXT,
  ADD COLUMN "malwareThreat" TEXT,
  ADD COLUMN "malwareScannedAt" TIMESTAMP(3),
  ADD COLUMN "retentionUntil" TIMESTAMP(3) NOT NULL DEFAULT (now() + interval '7 years');

UPDATE "proc_supplier_response_evidence_artifacts"
SET "malwareScanStatus" = 'not_applicable';

ALTER TABLE "proc_supplier_response_evidence_artifacts"
  ALTER COLUMN "malwareScanStatus" SET NOT NULL,
  ALTER COLUMN "malwareScanStatus" SET DEFAULT 'not_applicable';

ALTER TABLE "proc_supplier_response_evidence_artifacts"
  ADD CONSTRAINT "proc_supplier_evidence_malware_status_check" CHECK (
    (
      "kind" IN ('email_attachment', 'uploaded_file')
      AND "malwareScanStatus" IN ('not_applicable', 'clean', 'infected')
    )
    OR (
      "kind" NOT IN ('email_attachment', 'uploaded_file')
      AND "malwareScanStatus" = 'not_applicable'
    )
  ),
  ADD CONSTRAINT "proc_supplier_evidence_malware_metadata_check" CHECK (
    ("malwareScanStatus" = 'not_applicable'
      AND "malwareScanner" IS NULL
      AND "malwareScannerVersion" IS NULL
      AND "malwareThreat" IS NULL
      AND "malwareScannedAt" IS NULL)
    OR ("malwareScanStatus" = 'clean'
      AND "malwareScanner" IS NOT NULL
      AND "malwareScannerVersion" IS NOT NULL
      AND "malwareThreat" IS NULL
      AND "malwareScannedAt" IS NOT NULL)
    OR ("malwareScanStatus" = 'infected'
      AND "malwareScanner" IS NOT NULL
      AND "malwareScannerVersion" IS NOT NULL
      AND "malwareThreat" IS NOT NULL
      AND "malwareScannedAt" IS NOT NULL)
  ),
  ADD CONSTRAINT "proc_supplier_evidence_retention_check" CHECK (
    "retentionUntil" >= "capturedAt"
  );

CREATE INDEX "proc_supplier_evidence_malware_retention_idx"
  ON "proc_supplier_response_evidence_artifacts"(
    "tenantId", "malwareScanStatus", "retentionUntil"
  );

CREATE FUNCTION "proc_supplier_evidence_security_metadata_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD."captureStatus" = 'ready'
    AND (
      NEW."malwareScanStatus" IS DISTINCT FROM OLD."malwareScanStatus"
      OR NEW."malwareScanner" IS DISTINCT FROM OLD."malwareScanner"
      OR NEW."malwareScannerVersion" IS DISTINCT FROM OLD."malwareScannerVersion"
      OR NEW."malwareThreat" IS DISTINCT FROM OLD."malwareThreat"
      OR NEW."malwareScannedAt" IS DISTINCT FROM OLD."malwareScannedAt"
      OR NEW."retentionUntil" IS DISTINCT FROM OLD."retentionUntil"
    )
    AND NOT (
      OLD."kind" IN ('email_attachment', 'uploaded_file')
      AND OLD."malwareScanStatus" = 'not_applicable'
      AND OLD."malwareScanner" IS NULL
      AND OLD."malwareScannerVersion" IS NULL
      AND OLD."malwareThreat" IS NULL
      AND OLD."malwareScannedAt" IS NULL
      AND NEW."malwareScanStatus" IN ('clean', 'infected')
      AND NEW."malwareScanner" IS NOT NULL
      AND NEW."malwareScannerVersion" IS NOT NULL
      AND NEW."malwareScannedAt" IS NOT NULL
      AND NEW."retentionUntil" IS NOT DISTINCT FROM OLD."retentionUntil"
    ) THEN
    RAISE EXCEPTION 'ready evidence security and retention metadata is immutable'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_evidence_security_metadata_guard"
BEFORE UPDATE
ON "proc_supplier_response_evidence_artifacts"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_evidence_security_metadata_guard"();

CREATE FUNCTION "proc_supplier_evidence_extraction_requires_malware_clean"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "proc_supplier_response_evidence_artifacts" artifact
    WHERE artifact."tenantId" = NEW."tenantId"
      AND artifact."id" = NEW."artifactId"
      AND artifact."captureStatus" = 'ready'
      AND artifact."kind" IN ('email_attachment', 'uploaded_file')
      AND artifact."securityStatus" = 'structurally_validated'
      AND artifact."malwareScanStatus" = 'clean'
  ) THEN
    RAISE EXCEPTION 'supplier evidence extraction requires malware-clean bytes'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_evidence_extraction_requires_malware_clean"
BEFORE INSERT OR UPDATE
ON "proc_supplier_evidence_extractions"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_evidence_extraction_requires_malware_clean"();

CREATE FUNCTION "proc_supplier_parse_binding_requires_malware_clean"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "proc_supplier_response_evidence_artifacts" artifact
    WHERE artifact."tenantId" = NEW."tenantId"
      AND artifact."id" = NEW."artifactId"
      AND artifact."captureStatus" = 'ready'
      AND (
        artifact."kind" NOT IN ('email_attachment', 'uploaded_file')
        OR (
          artifact."securityStatus" = 'structurally_validated'
          AND artifact."malwareScanStatus" = 'clean'
        )
      )
  ) THEN
    RAISE EXCEPTION 'supplier parse binding requires malware-clean evidence'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_parse_binding_requires_malware_clean"
BEFORE INSERT OR UPDATE
ON "proc_supplier_parse_evidence_bindings"
FOR EACH ROW
EXECUTE FUNCTION "proc_supplier_parse_binding_requires_malware_clean"();

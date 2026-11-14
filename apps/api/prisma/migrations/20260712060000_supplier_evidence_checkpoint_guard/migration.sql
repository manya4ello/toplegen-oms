BEGIN;

CREATE OR REPLACE FUNCTION "proc_supplier_evidence_extraction_guard"()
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
    AND NEW."status" NOT IN ('provider_succeeded', 'succeeded') THEN
    RAISE EXCEPTION 'invalid provider checkpoint transition'
      USING ERRCODE = '23514';
  ELSIF OLD."status" IN ('succeeded', 'failed', 'needs_manual') THEN
    RAISE EXCEPTION 'terminal evidence extraction attempts are immutable'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;

COMMIT;

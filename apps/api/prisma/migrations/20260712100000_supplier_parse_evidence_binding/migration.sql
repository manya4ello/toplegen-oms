BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "proc_supplier_response_operations"
    WHERE "kind" = 'parse' AND "status" = 'running'
  ) THEN
    RAISE EXCEPTION
      'supplier parse evidence migration blocked: existing running parse operations require explicit reconciliation'
      USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "proc_supplier_responses" WHERE "parseStatus" = 'parsed'
  ) THEN
    RAISE EXCEPTION
      'supplier parse evidence migration blocked: existing parsed responses require explicit reconciliation'
      USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "proc_supplier_responses"
    WHERE "parseStatus" = 'failed'
      AND NULLIF(btrim("parseFailure"), '') IS NULL
  ) THEN
    RAISE EXCEPTION
      'supplier parse evidence migration blocked: failed responses require a non-empty failure reason'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

-- The previous workflow stored an inquiry-only parser payload while a response
-- was still pending (and retained it on failure). It is not a sealed evidence
-- input and must not survive into the new parsed-only provenance columns.
UPDATE "proc_supplier_responses"
SET "parseInputJson" = NULL,
    "parseModel" = NULL,
    "parsePromptVersion" = NULL,
    "parseRawOutput" = NULL,
    "parseResultJson" = NULL,
    "parseFailure" = CASE WHEN "parseStatus" = 'pending' THEN NULL ELSE "parseFailure" END
WHERE "parseStatus" IN ('pending', 'failed');

CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE "proc_supplier_response_operations"
  ADD COLUMN "responseId" UUID,
  ADD COLUMN "leaseToken" UUID,
  ADD COLUMN "providerResultJson" JSONB,
  ADD COLUMN "providerResultCanonicalText" TEXT,
  ADD COLUMN "providerResultHash" TEXT,
  ADD COLUMN "providerCompletedAt" TIMESTAMP(3),
  ADD COLUMN "providerResponseId" TEXT;

ALTER TABLE "proc_supplier_responses"
  ADD COLUMN "parsedOperationId" UUID,
  ADD COLUMN "parseEvidenceManifestHash" TEXT,
  ADD COLUMN "parseEvidenceBundleHash" TEXT,
  ADD COLUMN "parseInputHash" TEXT,
  ADD COLUMN "parseProvider" TEXT,
  ADD COLUMN "parseProviderResponseId" TEXT;

CREATE UNIQUE INDEX "proc_supplier_response_operations_tenant_id_response_key"
  ON "proc_supplier_response_operations"("tenantId", "id", "responseId");
CREATE INDEX "proc_supplier_response_operations_tenantId_responseId_idx"
  ON "proc_supplier_response_operations"("tenantId", "responseId");
CREATE UNIQUE INDEX "proc_supplier_responses_parsed_operation_id_key"
  ON "proc_supplier_responses"("tenantId", "parsedOperationId", "id");
CREATE UNIQUE INDEX "proc_supplier_evidence_extractions_tenant_artifact_id_key"
  ON "proc_supplier_evidence_extractions"("tenantId", "artifactId", "id");

ALTER TABLE "proc_supplier_response_operations"
  ADD CONSTRAINT "psro_tenant_response_fkey"
  FOREIGN KEY ("tenantId", "responseId")
  REFERENCES "proc_supplier_responses"("tenantId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_supplier_responses"
  ADD CONSTRAINT "psr_parsed_operation_fkey"
  FOREIGN KEY ("tenantId", "parsedOperationId", "id")
  REFERENCES "proc_supplier_response_operations"("tenantId", "id", "responseId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "proc_supplier_parse_evidence_bindings" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "operationId" UUID NOT NULL,
  "responseId" UUID NOT NULL,
  "ordinal" INTEGER NOT NULL,
  "artifactId" UUID NOT NULL,
  "extractionId" UUID,
  "artifactKind" TEXT NOT NULL,
  "byteHash" TEXT NOT NULL,
  "extractionInputHash" TEXT,
  "extractionResultHash" TEXT,
  "textHash" TEXT NOT NULL,
  "extractorKind" TEXT,
  "extractorVersion" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "proc_supplier_parse_evidence_bindings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "proc_supplier_parse_evidence_bindings_operationId_ordinal_key"
  ON "proc_supplier_parse_evidence_bindings"("operationId", "ordinal");
CREATE UNIQUE INDEX "pspeb_operation_artifact_key"
  ON "proc_supplier_parse_evidence_bindings"("operationId", "artifactId");
CREATE INDEX "pspeb_tenant_response_ordinal_idx"
  ON "proc_supplier_parse_evidence_bindings"("tenantId", "responseId", "ordinal");
CREATE INDEX "proc_supplier_parse_evidence_bindings_tenantId_artifactId_idx"
  ON "proc_supplier_parse_evidence_bindings"("tenantId", "artifactId");

ALTER TABLE "proc_supplier_parse_evidence_bindings"
  ADD CONSTRAINT "pspeb_tenant_operation_response_fkey"
  FOREIGN KEY ("tenantId", "operationId", "responseId")
  REFERENCES "proc_supplier_response_operations"("tenantId", "id", "responseId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "proc_supplier_parse_evidence_bindings"
  ADD CONSTRAINT "pspeb_tenant_response_fkey"
  FOREIGN KEY ("tenantId", "responseId")
  REFERENCES "proc_supplier_responses"("tenantId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "proc_supplier_parse_evidence_bindings"
  ADD CONSTRAINT "pspeb_tenant_response_artifact_fkey"
  FOREIGN KEY ("tenantId", "responseId", "artifactId")
  REFERENCES "proc_supplier_response_evidence_artifacts"("tenantId", "responseId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "proc_supplier_parse_evidence_bindings"
  ADD CONSTRAINT "pspeb_tenant_artifact_extraction_fkey"
  FOREIGN KEY ("tenantId", "artifactId", "extractionId")
  REFERENCES "proc_supplier_evidence_extractions"("tenantId", "artifactId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION "proc_supplier_parse_operation_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  checkpoint_present BOOLEAN;
  replay_response "proc_supplier_responses"%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'supplier response operations are append-only' USING ERRCODE = '23514';
  END IF;
  checkpoint_present := NEW."providerResultJson" IS NOT NULL
    OR NEW."providerResultCanonicalText" IS NOT NULL
    OR NEW."providerResultHash" IS NOT NULL
    OR NEW."providerCompletedAt" IS NOT NULL
    OR NEW."providerResponseId" IS NOT NULL;

  IF NEW."retryCount" < 0 THEN
    RAISE EXCEPTION 'supplier response operation retry count cannot be negative'
      USING ERRCODE = '23514';
  END IF;

  IF NEW."kind" = 'parse' THEN
    IF NEW."responseId" IS NULL THEN
      RAISE EXCEPTION 'parse operation requires responseId' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" NOT IN ('running', 'completed', 'stale') THEN
      RAISE EXCEPTION 'invalid parse operation status' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" = 'running' THEN
      IF NEW."leaseToken" IS NULL OR NEW."leaseUntil" IS NULL
        OR (TG_OP = 'INSERT' AND NEW."leaseUntil" <= statement_timestamp()) THEN
        RAISE EXCEPTION 'running parse operation requires lease ownership' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW."leaseToken" IS NOT NULL OR NEW."leaseUntil" IS NOT NULL THEN
      RAISE EXCEPTION 'terminal parse operation must clear lease ownership' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" = 'running' AND (
      jsonb_typeof(NEW."responseJson") IS DISTINCT FROM 'object'
      OR NEW."responseJson"->>'responseId' IS DISTINCT FROM NEW."responseId"::TEXT
    ) THEN
      RAISE EXCEPTION 'running parse operation responseJson must identify its response'
        USING ERRCODE = '23514';
    END IF;
    IF NEW."status" IN ('completed', 'stale') THEN
      SELECT * INTO replay_response
      FROM "proc_supplier_responses"
      WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."responseId";
      IF NOT FOUND
        OR NEW."responseJson"->>'id' IS DISTINCT FROM replay_response."id"::TEXT
        OR NEW."responseJson"->>'inquiryId' IS DISTINCT FROM replay_response."supplierInquiryId"::TEXT
        OR NEW."responseJson"->>'parseStatus' IS DISTINCT FROM replay_response."parseStatus" THEN
        RAISE EXCEPTION 'completed parse operation requires an exact response result'
          USING ERRCODE = '23514';
      END IF;
      IF TG_OP = 'INSERT' AND replay_response."parseStatus" NOT IN ('parsed', 'failed') THEN
        RAISE EXCEPTION 'direct completed parse insert requires a terminal response replay'
          USING ERRCODE = '23514';
      END IF;
      IF TG_OP = 'INSERT' AND NEW."status" = 'stale' THEN
        RAISE EXCEPTION 'stale parse operation can only be reached from an owned running attempt'
          USING ERRCODE = '23514';
      END IF;
      IF NEW."status" = 'stale' AND (
        NOT checkpoint_present OR replay_response."parseStatus" <> 'failed'
      ) THEN
        RAISE EXCEPTION 'stale parse operation requires a preserved checkpoint and failed response'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  IF checkpoint_present AND (
    jsonb_typeof(NEW."providerResultJson") IS DISTINCT FROM 'object'
    OR NEW."providerResultJson" IS NULL
    OR NEW."providerResultCanonicalText" IS NULL
    OR NEW."providerResultHash" IS NULL
    OR NEW."providerCompletedAt" IS NULL
    OR NULLIF(btrim(NEW."providerResponseId"), '') IS NULL
  ) THEN
    RAISE EXCEPTION 'provider checkpoint fields must be complete' USING ERRCODE = '23514';
  END IF;

  IF checkpoint_present AND (
    jsonb_typeof(NEW."providerResultJson"->'parserInput') IS DISTINCT FROM 'object'
    OR jsonb_typeof(NEW."providerResultJson"->'parsed') IS DISTINCT FROM 'object'
    OR jsonb_typeof(NEW."providerResultJson"->'evidenceBinding') IS DISTINCT FROM 'array'
    OR jsonb_typeof(NEW."providerResultJson"->'provider') IS DISTINCT FROM 'string'
    OR NULLIF(btrim(NEW."providerResultJson"->>'provider'), '') IS NULL
    OR jsonb_typeof(NEW."providerResultJson"->'providerResponseId') IS DISTINCT FROM 'string'
    OR NEW."providerResultJson"->>'providerResponseId' IS DISTINCT FROM NEW."providerResponseId"
    OR jsonb_typeof(NEW."providerResultJson"->'model') IS DISTINCT FROM 'string'
    OR NULLIF(btrim(NEW."providerResultJson"->>'model'), '') IS NULL
    OR jsonb_typeof(NEW."providerResultJson"->'promptVersion') IS DISTINCT FROM 'string'
    OR NULLIF(btrim(NEW."providerResultJson"->>'promptVersion'), '') IS NULL
    OR jsonb_typeof(NEW."providerResultJson"->'rawOutput') IS DISTINCT FROM 'string'
    OR jsonb_typeof(NEW."providerResultJson"->'parserInputCanonical') IS DISTINCT FROM 'string'
    OR jsonb_typeof(NEW."providerResultJson"->'parserInputHash') IS DISTINCT FROM 'string'
  ) THEN
    RAISE EXCEPTION 'provider checkpoint JSON shape is incomplete or inconsistent'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' AND checkpoint_present AND (
    NEW."kind" <> 'parse'
    OR NEW."status" <> 'running'
    OR NEW."leaseToken" IS NULL
    OR NEW."leaseUntil" IS NULL
  ) THEN
    RAISE EXCEPTION 'provider checkpoint insert requires running parse ownership'
      USING ERRCODE = '23514';
  END IF;

  IF checkpoint_present AND (
    NEW."providerResultCanonicalText"::jsonb IS DISTINCT FROM NEW."providerResultJson"
    OR NEW."providerResultHash" !~ '^[0-9a-f]{64}$'
    OR encode(digest(NEW."providerResultCanonicalText", 'sha256'), 'hex')
      IS DISTINCT FROM NEW."providerResultHash"
  ) THEN
    RAISE EXCEPTION 'provider checkpoint hash does not match canonical JSON'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."id" IS DISTINCT FROM OLD."id"
      OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
      OR NEW."actorUserId" IS DISTINCT FROM OLD."actorUserId"
      OR NEW."kind" IS DISTINCT FROM OLD."kind"
      OR NEW."subjectId" IS DISTINCT FROM OLD."subjectId"
      OR NEW."responseId" IS DISTINCT FROM OLD."responseId"
      OR NEW."operationKeyHash" IS DISTINCT FROM OLD."operationKeyHash"
      OR NEW."requestHash" IS DISTINCT FROM OLD."requestHash"
      OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
      RAISE EXCEPTION 'supplier response operation identity is immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD."status" <> 'running' AND NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'terminal supplier response operation is immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD."status" = 'running' AND NEW."status" = 'running'
      AND NEW."responseJson" IS DISTINCT FROM OLD."responseJson"
      AND NOT (
        OLD."kind" = 'parse'
        AND OLD."leaseUntil" IS NOT NULL
        AND OLD."leaseUntil" <= statement_timestamp()
        AND NEW."leaseToken" IS DISTINCT FROM OLD."leaseToken"
        AND NEW."retryCount" = OLD."retryCount" + 1
        AND jsonb_typeof(OLD."responseJson") = 'object'
        AND NULLIF(OLD."responseJson"->>'leaderOperationId', '') IS NOT NULL
        AND NEW."responseJson" = jsonb_build_object(
          'responseId', OLD."responseId"::TEXT
        )
      ) THEN
      RAISE EXCEPTION 'running operation renewal cannot mutate responseJson'
        USING ERRCODE = '23514';
    END IF;
    IF OLD."kind" = 'parse' AND OLD."status" = 'running' THEN
      IF NEW."status" NOT IN ('running', 'completed', 'stale') THEN
        RAISE EXCEPTION 'invalid parse operation status transition' USING ERRCODE = '23514';
      END IF;
      IF NEW."status" = 'running' THEN
        IF NEW."leaseToken" IS DISTINCT FROM OLD."leaseToken" THEN
          IF OLD."leaseUntil" IS NULL OR OLD."leaseUntil" > statement_timestamp()
            OR NEW."leaseUntil" IS NULL OR NEW."leaseUntil" <= statement_timestamp()
            OR NEW."retryCount" <> OLD."retryCount" + 1 THEN
            RAISE EXCEPTION 'parse lease takeover requires expiry and retry increment'
              USING ERRCODE = '23514';
          END IF;
        ELSE
          IF OLD."leaseUntil" IS NULL OR OLD."leaseUntil" <= statement_timestamp() THEN
            RAISE EXCEPTION 'expired parse lease cannot be renewed by the same token'
              USING ERRCODE = '23514';
          END IF;
          IF NEW."retryCount" IS DISTINCT FROM OLD."retryCount" THEN
            RAISE EXCEPTION 'same-token parse lease renewal cannot change retry count'
              USING ERRCODE = '23514';
          END IF;
        END IF;
      ELSE
        IF (OLD."leaseUntil" IS NULL OR OLD."leaseUntil" <= statement_timestamp())
          AND NOT (
            NEW."status" = 'completed'
            AND OLD."providerResultJson" IS NULL
            AND jsonb_typeof(OLD."responseJson") = 'object'
            AND OLD."responseJson"->>'responseId' = OLD."responseId"::TEXT
            AND NULLIF(OLD."responseJson"->>'leaderOperationId', '') IS NOT NULL
            AND replay_response."parseStatus" IN ('pending', 'failed', 'parsed')
            AND NOT EXISTS (
              SELECT 1 FROM "proc_supplier_parse_evidence_bindings" binding
              WHERE binding."operationId" = OLD."id"
            )
            AND EXISTS (
              SELECT 1
              FROM "proc_supplier_response_operations" leader
              WHERE leader."id"::TEXT = OLD."responseJson"->>'leaderOperationId'
                AND leader."tenantId" = OLD."tenantId"
                AND leader."kind" = 'parse'
                AND leader."responseId" = OLD."responseId"
                AND leader."status" = 'completed'
                AND leader."responseJson" = NEW."responseJson"
            )
          ) THEN
          RAISE EXCEPTION 'expired parse lease cannot finalize'
            USING ERRCODE = '23514';
        END IF;
        IF NEW."retryCount" IS DISTINCT FROM OLD."retryCount" THEN
          RAISE EXCEPTION 'terminal parse transition cannot change retry count'
            USING ERRCODE = '23514';
        END IF;
      END IF;
    END IF;
    IF OLD."providerResultJson" IS NOT NULL AND (
      NEW."providerResultJson" IS DISTINCT FROM OLD."providerResultJson"
      OR NEW."providerResultCanonicalText" IS DISTINCT FROM OLD."providerResultCanonicalText"
      OR NEW."providerResultHash" IS DISTINCT FROM OLD."providerResultHash"
      OR NEW."providerCompletedAt" IS DISTINCT FROM OLD."providerCompletedAt"
      OR NEW."providerResponseId" IS DISTINCT FROM OLD."providerResponseId"
    ) THEN
      RAISE EXCEPTION 'provider checkpoint is immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD."providerResultJson" IS NULL AND NEW."providerResultJson" IS NOT NULL AND (
      OLD."kind" <> 'parse'
      OR OLD."status" <> 'running'
      OR OLD."leaseToken" IS NULL
      OR OLD."leaseUntil" IS NULL
      OR OLD."leaseUntil" <= statement_timestamp()
      OR NEW."leaseToken" IS DISTINCT FROM OLD."leaseToken"
      OR NEW."responseId" IS DISTINCT FROM OLD."responseId"
      OR NEW."status" <> 'running'
    ) THEN
      RAISE EXCEPTION 'provider checkpoint requires the current parse lease' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_parse_operation_guard_trigger"
BEFORE INSERT OR UPDATE OR DELETE ON "proc_supplier_response_operations"
FOR EACH ROW EXECUTE FUNCTION "proc_supplier_parse_operation_guard"();

CREATE FUNCTION "proc_supplier_parse_binding_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  operation_row "proc_supplier_response_operations"%ROWTYPE;
  artifact_row "proc_supplier_response_evidence_artifacts"%ROWTYPE;
  extraction_row "proc_supplier_evidence_extractions"%ROWTYPE;
  response_status TEXT;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'parse evidence bindings are append-only' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO operation_row
  FROM "proc_supplier_response_operations"
  WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."operationId"
  FOR UPDATE;
  IF NOT FOUND OR operation_row."kind" <> 'parse'
    OR operation_row."responseId" IS DISTINCT FROM NEW."responseId"
    OR operation_row."status" <> 'running'
    OR operation_row."leaseToken" IS NULL
    OR operation_row."leaseUntil" IS NULL
    OR operation_row."leaseUntil" <= statement_timestamp()
    OR operation_row."providerResultJson" IS NOT NULL THEN
    RAISE EXCEPTION 'parse evidence binding requires the current running parse operation'
      USING ERRCODE = '23514';
  END IF;
  SELECT "parseStatus" INTO response_status
  FROM "proc_supplier_responses"
  WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."responseId"
  FOR UPDATE;
  IF response_status = 'parsed' THEN
    RAISE EXCEPTION 'cannot add parse evidence after parsed finalization' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO artifact_row
  FROM "proc_supplier_response_evidence_artifacts"
  WHERE "tenantId" = NEW."tenantId"
    AND "responseId" = NEW."responseId"
    AND "id" = NEW."artifactId";
  IF NOT FOUND
    OR artifact_row."ordinal" <> NEW."ordinal"
    OR artifact_row."kind" IS DISTINCT FROM NEW."artifactKind"
    OR artifact_row."captureStatus" <> 'ready'
    OR artifact_row."byteHash" IS DISTINCT FROM NEW."byteHash" THEN
    RAISE EXCEPTION 'parse evidence binding does not match ready artifact'
      USING ERRCODE = '23514';
  END IF;
  IF NEW."artifactKind" = 'email_body' THEN
    IF NEW."extractionId" IS NOT NULL
      OR NEW."extractionInputHash" IS NOT NULL
      OR NEW."extractionResultHash" IS NOT NULL
      OR NEW."extractorKind" IS NOT NULL
      OR NEW."extractorVersion" IS NOT NULL
      OR artifact_row."textSnapshot" IS NULL
      OR NEW."textHash" IS DISTINCT FROM artifact_row."byteHash" THEN
      RAISE EXCEPTION 'email body parse binding is invalid' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF artifact_row."securityStatus" <> 'structurally_validated' THEN
      RAISE EXCEPTION 'file parse binding requires structurally validated evidence'
        USING ERRCODE = '23514';
    END IF;
    SELECT * INTO extraction_row
    FROM "proc_supplier_evidence_extractions"
    WHERE "tenantId" = NEW."tenantId"
      AND "artifactId" = NEW."artifactId"
      AND "id" = NEW."extractionId";
    IF NOT FOUND
      OR extraction_row."status" <> 'succeeded'
      OR extraction_row."inputHash" IS DISTINCT FROM artifact_row."byteHash"
      OR extraction_row."inputHash" IS DISTINCT FROM NEW."extractionInputHash"
      OR extraction_row."resultHash" IS DISTINCT FROM NEW."extractionResultHash"
      OR extraction_row."extractedTextHash" IS DISTINCT FROM NEW."textHash"
      OR extraction_row."extractorKind" IS DISTINCT FROM NEW."extractorKind"
      OR extraction_row."extractorVersion" IS DISTINCT FROM NEW."extractorVersion" THEN
      RAISE EXCEPTION 'file parse binding does not match succeeded extraction'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_parse_binding_guard_trigger"
BEFORE INSERT OR UPDATE OR DELETE ON "proc_supplier_parse_evidence_bindings"
FOR EACH ROW EXECUTE FUNCTION "proc_supplier_parse_binding_guard"();

CREATE FUNCTION "proc_supplier_parsed_evidence_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  response_status TEXT;
BEGIN
  SELECT "parseStatus" INTO response_status
  FROM "proc_supplier_responses"
  WHERE "tenantId" = COALESCE(NEW."tenantId", OLD."tenantId")
    AND "id" = COALESCE(NEW."responseId", OLD."responseId");
  IF response_status = 'parsed' THEN
    RAISE EXCEPTION 'parsed supplier evidence is immutable' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_parsed_artifact_immutable_trigger"
BEFORE INSERT OR UPDATE OR DELETE ON "proc_supplier_response_evidence_artifacts"
FOR EACH ROW EXECUTE FUNCTION "proc_supplier_parsed_evidence_immutable"();

CREATE FUNCTION "proc_supplier_parsed_extraction_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "proc_supplier_parse_evidence_bindings" binding
    JOIN "proc_supplier_responses" response
      ON response."tenantId" = binding."tenantId"
      AND response."id" = binding."responseId"
    WHERE binding."tenantId" = COALESCE(NEW."tenantId", OLD."tenantId")
      AND binding."extractionId" = COALESCE(NEW."id", OLD."id")
      AND response."parseStatus" = 'parsed'
  ) THEN
    RAISE EXCEPTION 'parsed supplier extraction is immutable' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_parsed_extraction_immutable_trigger"
BEFORE UPDATE OR DELETE ON "proc_supplier_evidence_extractions"
FOR EACH ROW EXECUTE FUNCTION "proc_supplier_parsed_extraction_immutable"();

CREATE FUNCTION "proc_supplier_parse_validate_exact_set"(
  check_tenant TEXT,
  check_response UUID,
  check_operation UUID DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  response_row "proc_supplier_responses"%ROWTYPE;
  operation_row "proc_supplier_response_operations"%ROWTYPE;
  expected_binding JSONB;
  expected_parser_attachments JSONB;
  expected_parser_body JSONB;
  expected_inquiry_no TEXT;
  expected_inquiry_lines JSONB;
  canonical_operation BOOLEAN;
BEGIN
  SELECT * INTO response_row
  FROM "proc_supplier_responses"
  WHERE "tenantId" = check_tenant AND "id" = check_response;
  IF NOT FOUND THEN RETURN; END IF;

  IF response_row."parseStatus" = 'parsed' AND response_row."parsedOperationId" IS NULL THEN
    RAISE EXCEPTION 'parsed supplier response requires parsed operation'
      USING ERRCODE = '23514';
  END IF;

  IF check_operation IS NOT NULL THEN
    SELECT * INTO operation_row
    FROM "proc_supplier_response_operations"
    WHERE "tenantId" = check_tenant
      AND "id" = check_operation
      AND "responseId" = check_response;
  ELSIF response_row."parseStatus" = 'parsed' THEN
    SELECT * INTO operation_row
    FROM "proc_supplier_response_operations"
    WHERE "tenantId" = check_tenant
      AND "id" = response_row."parsedOperationId"
      AND "responseId" = check_response;
  ELSE
    RETURN;
  END IF;
  IF NOT FOUND THEN
    IF response_row."parseStatus" = 'parsed' THEN
      RAISE EXCEPTION 'parsed supplier response operation does not exist'
        USING ERRCODE = '23514';
    END IF;
    RETURN;
  END IF;
  canonical_operation := response_row."parseStatus" = 'parsed'
    AND response_row."parsedOperationId" = operation_row."id";
  IF operation_row."providerResultJson" IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM "proc_supplier_parse_evidence_bindings"
      WHERE "operationId" = operation_row."id"
    ) THEN
      RAISE EXCEPTION 'parse evidence bindings require a complete provider checkpoint'
        USING ERRCODE = '23514';
    END IF;
    IF canonical_operation THEN
      RAISE EXCEPTION 'parsed supplier response operation has no checkpoint'
        USING ERRCODE = '23514';
    END IF;
    RETURN;
  END IF;

  IF operation_row."kind" <> 'parse'
    OR operation_row."providerResultJson" IS NULL
    OR operation_row."providerResultCanonicalText" IS NULL
    OR operation_row."providerResultHash" IS NULL
    OR operation_row."providerCompletedAt" IS NULL
    OR operation_row."providerResultJson"->>'responseId' IS DISTINCT FROM check_response::TEXT
    OR operation_row."providerResultJson"->>'evidenceManifestHash' IS DISTINCT FROM response_row."evidenceManifestHash"
    OR operation_row."providerResultJson"->>'parserInputCanonical' IS NULL
    OR (operation_row."providerResultJson"->>'parserInputCanonical')::jsonb
      IS DISTINCT FROM operation_row."providerResultJson"->'parserInput'
    OR encode(digest(operation_row."providerResultJson"->>'parserInputCanonical', 'sha256'), 'hex')
      IS DISTINCT FROM operation_row."providerResultJson"->>'parserInputHash'
    OR operation_row."providerResultJson"->'parserInput'->'untrustedEvidence'->>'responseId'
      IS DISTINCT FROM check_response::TEXT
    OR operation_row."providerResultJson"->'parserInput'->'untrustedEvidence'->>'evidenceManifestHash'
      IS DISTINCT FROM response_row."evidenceManifestHash"
    OR operation_row."providerResultJson"->'parserInput'->'untrustedEvidence'->>'bundleHash'
      IS DISTINCT FROM operation_row."providerResultJson"->>'bundleHash'
    OR operation_row."providerResultJson"->'parserInput'->'untrustedEvidence'->>'subject'
      IS DISTINCT FROM COALESCE(response_row."subjectSnapshot", '')
    OR operation_row."providerResultJson"->'parserInput'->'untrustedEvidence'->>'senderText'
      IS DISTINCT FROM response_row."senderSnapshot"
    OR operation_row."providerResultJson"->'parserInput'->'inquiry'->>'id'
      IS DISTINCT FROM response_row."supplierInquiryId"::TEXT THEN
    RAISE EXCEPTION 'supplier parser checkpoint is not bound to canonical current input'
      USING ERRCODE = '23514';
  END IF;

  SELECT inquiry."inquiryNo" INTO expected_inquiry_no
  FROM "proc_supplier_inquiries" inquiry
  WHERE inquiry."tenantId" = check_tenant
    AND inquiry."id" = response_row."supplierInquiryId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'supplier parser checkpoint inquiry does not exist'
      USING ERRCODE = '23514';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'lineNo', line."lineNo",
    'requestedText', line."requestedText",
    'quantity', trim_scale(line."quantity")::TEXT,
    'uom', line."uom",
    'supplierProductCode', line."supplierProductCode"
  ) ORDER BY line."lineNo"), '[]'::jsonb)
  INTO expected_inquiry_lines
  FROM "proc_supplier_inquiry_lines" line
  WHERE line."tenantId" = check_tenant
    AND line."inquiryId" = response_row."supplierInquiryId";
  IF operation_row."providerResultJson"->'parserInput'->'inquiry'->>'inquiryNo'
      IS DISTINCT FROM expected_inquiry_no
    OR jsonb_typeof(operation_row."providerResultJson"->'parserInput'->'inquiry'->'lines')
      IS DISTINCT FROM 'array'
    OR operation_row."providerResultJson"->'parserInput'->'inquiry'->'lines'
      IS DISTINCT FROM expected_inquiry_lines THEN
    RAISE EXCEPTION 'canonical parser input does not match the inquiry snapshot'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "proc_supplier_parse_evidence_bindings" binding
    JOIN "proc_supplier_response_evidence_artifacts" artifact
      ON artifact."tenantId" = binding."tenantId"
      AND artifact."responseId" = binding."responseId"
      AND artifact."id" = binding."artifactId"
    LEFT JOIN "proc_supplier_evidence_extractions" extraction
      ON extraction."tenantId" = binding."tenantId"
      AND extraction."artifactId" = binding."artifactId"
      AND extraction."id" = binding."extractionId"
    WHERE binding."operationId" = operation_row."id"
      AND (
        artifact."ordinal" <> binding."ordinal"
        OR artifact."kind" IS DISTINCT FROM binding."artifactKind"
        OR artifact."captureStatus" <> 'ready'
        OR artifact."byteHash" IS DISTINCT FROM binding."byteHash"
        OR (binding."artifactKind" = 'email_attachment' AND (
          artifact."securityStatus" <> 'structurally_validated'
          OR extraction."id" IS NULL
          OR extraction."status" <> 'succeeded'
          OR extraction."inputHash" IS DISTINCT FROM artifact."byteHash"
          OR extraction."inputHash" IS DISTINCT FROM binding."extractionInputHash"
          OR extraction."resultHash" IS DISTINCT FROM binding."extractionResultHash"
          OR extraction."extractedTextHash" IS DISTINCT FROM binding."textHash"
          OR encode(digest(extraction."extractedTextSnapshot", 'sha256'), 'hex')
            IS DISTINCT FROM binding."textHash"
          OR extraction."extractorKind" IS DISTINCT FROM binding."extractorKind"
          OR extraction."extractorVersion" IS DISTINCT FROM binding."extractorVersion"
        ))
        OR (binding."artifactKind" = 'email_body' AND (
          binding."extractionId" IS NOT NULL
          OR artifact."textSnapshot" IS NULL
          OR artifact."byteHash" IS DISTINCT FROM binding."textHash"
          OR encode(digest(artifact."textSnapshot", 'sha256'), 'hex')
            IS DISTINCT FROM binding."textHash"
        ))
      )
  ) THEN
    RAISE EXCEPTION 'parsed supplier evidence binding drifted before finalization'
      USING ERRCODE = '23514';
  END IF;

  IF (SELECT COUNT(*) FROM "proc_supplier_parse_evidence_bindings" WHERE "operationId" = operation_row."id")
    <> (SELECT COUNT(*) FROM "proc_supplier_response_evidence_artifacts"
        WHERE "tenantId" = check_tenant AND "responseId" = check_response
          AND "kind" IN ('email_body', 'email_attachment'))
    OR EXISTS (
      SELECT 1 FROM "proc_supplier_response_evidence_artifacts" artifact
      WHERE artifact."tenantId" = check_tenant AND artifact."responseId" = check_response
        AND artifact."kind" IN ('email_body', 'email_attachment')
        AND NOT EXISTS (
          SELECT 1 FROM "proc_supplier_parse_evidence_bindings" binding
          WHERE binding."operationId" = operation_row."id"
            AND binding."artifactId" = artifact."id"
            AND binding."ordinal" = artifact."ordinal"
        )
    ) THEN
    RAISE EXCEPTION 'parsed supplier response evidence set is not an exact artifact bijection'
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'ordinal', binding."ordinal",
    'artifactId', binding."artifactId"::TEXT,
    'artifactKind', binding."artifactKind",
    'byteHash', binding."byteHash",
    'extractionId', CASE WHEN binding."extractionId" IS NULL THEN NULL ELSE binding."extractionId"::TEXT END,
    'extractionInputHash', binding."extractionInputHash",
    'extractionResultHash', binding."extractionResultHash",
    'textHash', binding."textHash",
    'extractorKind', binding."extractorKind",
    'extractorVersion', binding."extractorVersion"
  ) ORDER BY binding."ordinal"), '[]'::jsonb)
  INTO expected_binding
  FROM "proc_supplier_parse_evidence_bindings" binding
  WHERE binding."operationId" = operation_row."id";
  IF operation_row."providerResultJson"->'evidenceBinding' IS DISTINCT FROM expected_binding THEN
    RAISE EXCEPTION 'provider checkpoint evidence JSON does not match normalized binding rows'
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'artifactId', binding."artifactId"::TEXT,
    'extractionId', binding."extractionId"::TEXT,
    'ordinal', binding."ordinal",
    'fileName', artifact."fileNameSnapshot",
    'detectedMimeType', artifact."detectedMimeType",
    'byteHash', binding."byteHash",
    'text', extraction."extractedTextSnapshot",
    'textHash', binding."textHash",
    'extractionResultHash', binding."extractionResultHash",
    'extractorKind', binding."extractorKind",
    'extractorVersion', binding."extractorVersion"
  )
  || CASE WHEN extraction."provider" IS NULL THEN '{}'::jsonb
       ELSE jsonb_build_object('provider', extraction."provider") END
  || CASE WHEN extraction."model" IS NULL THEN '{}'::jsonb
       ELSE jsonb_build_object('model', extraction."model") END
  || CASE WHEN extraction."segmentMetadataJson"->>'providerResponseId' IS NULL THEN '{}'::jsonb
       ELSE jsonb_build_object('providerResponseId', extraction."segmentMetadataJson"->>'providerResponseId') END
  ORDER BY binding."ordinal"), '[]'::jsonb)
  INTO expected_parser_attachments
  FROM "proc_supplier_parse_evidence_bindings" binding
  JOIN "proc_supplier_response_evidence_artifacts" artifact
    ON artifact."tenantId" = binding."tenantId"
    AND artifact."responseId" = binding."responseId"
    AND artifact."id" = binding."artifactId"
  JOIN "proc_supplier_evidence_extractions" extraction
    ON extraction."tenantId" = binding."tenantId"
    AND extraction."artifactId" = binding."artifactId"
    AND extraction."id" = binding."extractionId"
  WHERE binding."operationId" = operation_row."id"
    AND binding."artifactKind" = 'email_attachment';
  SELECT jsonb_build_object(
    'artifactId', body."artifactId"::TEXT,
    'text', artifact."textSnapshot",
    'byteHash', body."byteHash",
    'textHash', body."textHash"
  )
  INTO expected_parser_body
  FROM "proc_supplier_parse_evidence_bindings" body
  JOIN "proc_supplier_response_evidence_artifacts" artifact
    ON artifact."tenantId" = body."tenantId"
    AND artifact."responseId" = body."responseId"
    AND artifact."id" = body."artifactId"
  WHERE body."operationId" = operation_row."id"
    AND body."artifactKind" = 'email_body';
  IF jsonb_typeof(
      operation_row."providerResultJson"->'parserInput'->'untrustedEvidence'->'attachments'
    ) IS DISTINCT FROM 'array'
    OR operation_row."providerResultJson"->'parserInput'->'untrustedEvidence'->'attachments'
      IS DISTINCT FROM expected_parser_attachments
    OR operation_row."providerResultJson"->'parserInput'->'untrustedEvidence'->'body'
      IS DISTINCT FROM expected_parser_body THEN
    RAISE EXCEPTION 'canonical parser input does not match normalized evidence binding'
      USING ERRCODE = '23514';
  END IF;

  IF response_row."parseStatus" = 'parsed' AND (
    response_row."parsedOperationId" IS NULL
    OR response_row."parseEvidenceManifestHash" IS DISTINCT FROM response_row."evidenceManifestHash"
    OR response_row."parseEvidenceManifestHash" IS DISTINCT FROM operation_row."providerResultJson"->>'evidenceManifestHash'
    OR response_row."parseEvidenceBundleHash" IS DISTINCT FROM operation_row."providerResultJson"->>'bundleHash'
    OR response_row."parseInputHash" IS DISTINCT FROM operation_row."providerResultJson"->>'parserInputHash'
    OR response_row."parseProvider" IS DISTINCT FROM operation_row."providerResultJson"->>'provider'
    OR response_row."parseProviderResponseId" IS DISTINCT FROM operation_row."providerResponseId"
    OR response_row."parseProviderResponseId" IS DISTINCT FROM operation_row."providerResultJson"->>'providerResponseId'
    OR response_row."parseModel" IS DISTINCT FROM operation_row."providerResultJson"->>'model'
    OR response_row."parsePromptVersion" IS DISTINCT FROM operation_row."providerResultJson"->>'promptVersion'
    OR response_row."parseRawOutput" IS DISTINCT FROM operation_row."providerResultJson"->>'rawOutput'
    OR response_row."parseResultJson" IS DISTINCT FROM operation_row."providerResultJson"->'parsed'
    OR response_row."parseInputJson" IS DISTINCT FROM operation_row."providerResultJson"->'parserInput'
    OR operation_row."status" <> 'completed'
    OR operation_row."leaseToken" IS NOT NULL
    OR operation_row."leaseUntil" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'parsed supplier response does not match sealed provider checkpoint'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE FUNCTION "proc_supplier_parse_response_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."parseStatus" NOT IN ('pending', 'failed', 'parsed') THEN
    RAISE EXCEPTION 'invalid supplier response parse status' USING ERRCODE = '23514';
  END IF;
  IF NEW."parseStatus" = 'pending' AND NEW."parseFailure" IS NOT NULL THEN
    RAISE EXCEPTION 'pending supplier response cannot have parse failure' USING ERRCODE = '23514';
  END IF;
  IF NEW."parseStatus" = 'failed' AND NULLIF(btrim(NEW."parseFailure"), '') IS NULL THEN
    RAISE EXCEPTION 'failed supplier response requires parse failure' USING ERRCODE = '23514';
  END IF;
  IF NEW."parseStatus" = 'parsed' AND NEW."parseFailure" IS NOT NULL THEN
    RAISE EXCEPTION 'parsed supplier response cannot have parse failure' USING ERRCODE = '23514';
  END IF;
  IF NEW."parseStatus" = 'parsed' AND (
    NEW."parsedOperationId" IS NULL
    OR NEW."parseEvidenceManifestHash" IS NULL
    OR NEW."parseEvidenceBundleHash" IS NULL
    OR NEW."parseInputHash" IS NULL
    OR NEW."parseProvider" IS NULL
    OR NEW."parseProviderResponseId" IS NULL
    OR NEW."parseModel" IS NULL
    OR NEW."parsePromptVersion" IS NULL
    OR NEW."parseInputJson" IS NULL
    OR NEW."parseRawOutput" IS NULL
    OR NEW."parseResultJson" IS NULL
  ) THEN
    RAISE EXCEPTION 'parsed supplier response metadata is incomplete'
      USING ERRCODE = '23514';
  END IF;
  IF NEW."parseStatus" IN ('pending', 'failed') AND (
    NEW."parsedOperationId" IS NOT NULL
    OR NEW."parseEvidenceManifestHash" IS NOT NULL
    OR NEW."parseEvidenceBundleHash" IS NOT NULL
    OR NEW."parseInputHash" IS NOT NULL
    OR NEW."parseProvider" IS NOT NULL
    OR NEW."parseProviderResponseId" IS NOT NULL
    OR NEW."parseInputJson" IS NOT NULL
    OR NEW."parseModel" IS NOT NULL
    OR NEW."parsePromptVersion" IS NOT NULL
    OR NEW."parseRawOutput" IS NOT NULL
    OR NEW."parseResultJson" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'non-parsed supplier response must clear parser binding metadata'
      USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."parseStatus" = 'parsed' AND (
    NEW."parseStatus" IS DISTINCT FROM OLD."parseStatus"
    OR NEW."parsedOperationId" IS DISTINCT FROM OLD."parsedOperationId"
    OR NEW."parseEvidenceManifestHash" IS DISTINCT FROM OLD."parseEvidenceManifestHash"
    OR NEW."parseEvidenceBundleHash" IS DISTINCT FROM OLD."parseEvidenceBundleHash"
    OR NEW."parseInputHash" IS DISTINCT FROM OLD."parseInputHash"
    OR NEW."parseProvider" IS DISTINCT FROM OLD."parseProvider"
    OR NEW."parseProviderResponseId" IS DISTINCT FROM OLD."parseProviderResponseId"
    OR NEW."parseModel" IS DISTINCT FROM OLD."parseModel"
    OR NEW."parsePromptVersion" IS DISTINCT FROM OLD."parsePromptVersion"
    OR NEW."parseRawOutput" IS DISTINCT FROM OLD."parseRawOutput"
    OR NEW."parseResultJson" IS DISTINCT FROM OLD."parseResultJson"
    OR NEW."parseInputJson" IS DISTINCT FROM OLD."parseInputJson"
    OR NEW."parseFailure" IS DISTINCT FROM OLD."parseFailure"
  ) THEN
    RAISE EXCEPTION 'parsed supplier response result is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "proc_supplier_parse_response_guard_trigger"
BEFORE INSERT OR UPDATE ON "proc_supplier_responses"
FOR EACH ROW EXECUTE FUNCTION "proc_supplier_parse_response_guard"();

CREATE FUNCTION "proc_supplier_parse_response_validate_trigger"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM "proc_supplier_parse_validate_exact_set"(NEW."tenantId", NEW."id", NULL);
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "proc_supplier_parse_response_validate_deferred"
AFTER INSERT OR UPDATE ON "proc_supplier_responses"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "proc_supplier_parse_response_validate_trigger"();

CREATE FUNCTION "proc_supplier_parse_binding_validate_trigger"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM "proc_supplier_parse_validate_exact_set"(NEW."tenantId", NEW."responseId", NEW."operationId");
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "proc_supplier_parse_binding_validate_deferred"
AFTER INSERT ON "proc_supplier_parse_evidence_bindings"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "proc_supplier_parse_binding_validate_trigger"();

CREATE FUNCTION "proc_supplier_parse_operation_validate_trigger"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."responseId" IS NOT NULL AND NEW."providerResultJson" IS NOT NULL THEN
    IF TG_OP = 'INSERT' THEN
      PERFORM "proc_supplier_parse_validate_exact_set"(NEW."tenantId", NEW."responseId", NEW."id");
    ELSIF OLD."providerResultJson" IS NULL THEN
      PERFORM "proc_supplier_parse_validate_exact_set"(NEW."tenantId", NEW."responseId", NEW."id");
    END IF;
    IF NEW."status" = 'completed' AND NOT EXISTS (
      SELECT 1 FROM "proc_supplier_responses" response
      WHERE response."tenantId" = NEW."tenantId"
        AND response."id" = NEW."responseId"
        AND response."parseStatus" = 'parsed'
        AND response."parsedOperationId" = NEW."id"
    ) THEN
      RAISE EXCEPTION 'completed checkpointed parse operation must be the parsed response operation'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "proc_supplier_parse_operation_validate_deferred"
AFTER INSERT OR UPDATE ON "proc_supplier_response_operations"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "proc_supplier_parse_operation_validate_trigger"();

COMMIT;

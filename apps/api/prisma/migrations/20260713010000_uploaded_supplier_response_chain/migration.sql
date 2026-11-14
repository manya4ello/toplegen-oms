BEGIN;

-- Operator-uploaded responses carry a text attestation at ordinal 0 plus the
-- exact uploaded file set. The attestation is immutable provenance, not a
-- substitute for the files that are parsed.
CREATE OR REPLACE FUNCTION "proc_supplier_evidence_artifact_validate_source"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  response_source_kind TEXT;
  response_authenticity TEXT;
  response_source_thread_id UUID;
  response_source_message_id UUID;
  attachment_entity_type TEXT;
  attachment_entity_id TEXT;
  attachment_upload_state TEXT;
  attachment_file_size INTEGER;
  attachment_content_hash TEXT;
  attachment_uploaded_by_user_id TEXT;
BEGIN
  SELECT
    response."sourceKind",
    response."sourceAuthenticity",
    response."sourceThreadId",
    response."sourceMessageId"
  INTO
    response_source_kind,
    response_authenticity,
    response_source_thread_id,
    response_source_message_id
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
      AND (
        (response_source_kind = 'manual_entry'
          AND response_authenticity = 'operator_attested')
        OR (response_source_kind = 'manual_upload'
          AND response_authenticity = 'operator_uploaded')
      ))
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

    IF attachment_upload_state <> 'ready'
      OR attachment_file_size IS DISTINCT FROM NEW."byteSize"
      OR NULLIF(btrim(attachment_content_hash), '') IS NULL
      OR attachment_content_hash IS DISTINCT FROM NEW."byteHash" THEN
      RAISE EXCEPTION 'evidence artifact attachment byte snapshots do not match'
        USING ERRCODE = '23514';
    END IF;

    IF NEW."kind" = 'uploaded_file' THEN
      IF attachment_entity_type <> 'proc_supplier_response'
        OR attachment_entity_id <> NEW."responseId"::text THEN
        RAISE EXCEPTION 'uploaded evidence attachment does not belong to response'
          USING ERRCODE = '23514';
      END IF;

      IF attachment_uploaded_by_user_id IS DISTINCT FROM NEW."capturedByUserId"::text THEN
        RAISE EXCEPTION 'operator upload actor does not match attachment uploader'
          USING ERRCODE = '23514';
      END IF;
    ELSE
      IF response_source_thread_id IS NULL
        OR response_source_message_id IS NULL
        OR attachment_entity_type <> 'sales_intake_message'
        OR attachment_entity_id <> response_source_message_id::text THEN
        RAISE EXCEPTION 'email evidence attachment does not belong to response source message'
          USING ERRCODE = '23514';
      END IF;

      IF NOT EXISTS (
        SELECT 1
        FROM "sales_intake_email_attachments" manifest
        WHERE manifest."tenantId" = NEW."tenantId"
          AND manifest."threadId" = response_source_thread_id
          AND manifest."messageId" = response_source_message_id
          AND manifest."attachmentId" = NEW."attachmentId"
          AND manifest."status" = 'stored'
          AND manifest."actualSize" IS NOT DISTINCT FROM NEW."byteSize"
          AND manifest."contentHash" IS NOT DISTINCT FROM NEW."byteHash"
          AND manifest."providerAttachmentId" IS NOT DISTINCT FROM NEW."providerAttachmentId"
          AND manifest."providerPartPath" IS NOT DISTINCT FROM NEW."providerPartPath"
          AND manifest."fileName" IS NOT DISTINCT FROM NEW."fileNameSnapshot"
          AND manifest."mimeType" IS NOT DISTINCT FROM NEW."declaredMimeType"
          AND manifest."contentId" IS NOT DISTINCT FROM NEW."contentIdSnapshot"
          AND manifest."disposition" IS NOT DISTINCT FROM NEW."dispositionSnapshot"
      ) THEN
        RAISE EXCEPTION 'email evidence artifact does not match stored inbound manifest'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- The append-only binding guard treats both email_body and
-- manual_attestation as text evidence. Every other accepted kind is a file
-- and therefore requires a succeeded, byte-bound extraction.
CREATE OR REPLACE FUNCTION "proc_supplier_parse_binding_guard"()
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
  IF NEW."artifactKind" IN ('email_body', 'manual_attestation') THEN
    IF NEW."extractionId" IS NOT NULL
      OR NEW."extractionInputHash" IS NOT NULL
      OR NEW."extractionResultHash" IS NOT NULL
      OR NEW."extractorKind" IS NOT NULL
      OR NEW."extractorVersion" IS NOT NULL
      OR artifact_row."textSnapshot" IS NULL
      OR NEW."textHash" IS DISTINCT FROM artifact_row."byteHash" THEN
      RAISE EXCEPTION 'text evidence parse binding is invalid' USING ERRCODE = '23514';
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

-- Preserve the already-proven email validator verbatim, derive an uploaded
-- variant by replacing only the two provenance kind literals, then dispatch
-- by the immutable response source kind.
ALTER FUNCTION "proc_supplier_parse_validate_exact_set"(TEXT, UUID, UUID)
  RENAME TO "proc_supplier_parse_validate_email_exact_set";

DO $migration$
DECLARE
  definition TEXT;
  uploaded_definition TEXT;
BEGIN
  SELECT pg_get_functiondef(
    'proc_supplier_parse_validate_email_exact_set(text,uuid,uuid)'::regprocedure
  ) INTO definition;
  uploaded_definition := replace(
    definition,
    'proc_supplier_parse_validate_email_exact_set',
    'proc_supplier_parse_validate_uploaded_exact_set'
  );
  uploaded_definition := replace(
    uploaded_definition,
    '''email_attachment''',
    '''uploaded_file'''
  );
  uploaded_definition := replace(
    uploaded_definition,
    '''email_body''',
    '''manual_attestation'''
  );
  -- Keep the attestation in the exact binding set, but expose an empty body to
  -- the commercial parser. Only extracted uploaded-file text may supply offer
  -- terms for a manual_upload response.
  uploaded_definition := replace(
    uploaded_definition,
    $attestation_body$'text', artifact."textSnapshot"$attestation_body$,
    $attestation_body$'text', ''$attestation_body$
  );
  IF uploaded_definition = definition
    OR position('''email_attachment''' in uploaded_definition) > 0
    OR position('''email_body''' in uploaded_definition) > 0
    OR position(
      $attestation_body$'text', artifact."textSnapshot"$attestation_body$
      in uploaded_definition
    ) > 0 THEN
    RAISE EXCEPTION 'failed to derive uploaded supplier parse exact-set validator'
      USING ERRCODE = '23514';
  END IF;
  EXECUTE uploaded_definition;
END;
$migration$;

CREATE FUNCTION "proc_supplier_parse_validate_exact_set"(
  check_tenant TEXT,
  check_response UUID,
  check_operation UUID DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  source_kind TEXT;
BEGIN
  SELECT "sourceKind" INTO source_kind
  FROM "proc_supplier_responses"
  WHERE "tenantId" = check_tenant AND "id" = check_response;
  IF NOT FOUND THEN RETURN; END IF;

  IF source_kind = 'manual_upload' THEN
    PERFORM "proc_supplier_parse_validate_uploaded_exact_set"(
      check_tenant,
      check_response,
      check_operation
    );
  ELSE
    PERFORM "proc_supplier_parse_validate_email_exact_set"(
      check_tenant,
      check_response,
      check_operation
    );
  END IF;
END;
$$;

COMMIT;

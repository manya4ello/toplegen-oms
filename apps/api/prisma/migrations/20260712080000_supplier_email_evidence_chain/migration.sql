DO $$
DECLARE
  unsupported_email_artifact_count BIGINT;
BEGIN
  SELECT COUNT(*)
  INTO unsupported_email_artifact_count
  FROM "proc_supplier_response_evidence_artifacts" artifact
  WHERE artifact."kind" = 'email_attachment'
    AND NOT EXISTS (
      SELECT 1
      FROM "proc_supplier_responses" response
      JOIN "attachments" attachment
        ON attachment."tenantId" = artifact."tenantId"
        AND attachment."id" = artifact."attachmentId"
      JOIN "sales_intake_email_attachments" manifest
        ON manifest."tenantId" = artifact."tenantId"
        AND manifest."threadId" = response."sourceThreadId"
        AND manifest."messageId" = response."sourceMessageId"
        AND manifest."attachmentId" = artifact."attachmentId"
        AND manifest."status" = 'stored'
        AND manifest."actualSize" IS NOT DISTINCT FROM artifact."byteSize"
        AND manifest."contentHash" IS NOT DISTINCT FROM artifact."byteHash"
        AND manifest."providerAttachmentId" IS NOT DISTINCT FROM artifact."providerAttachmentId"
        AND manifest."providerPartPath" IS NOT DISTINCT FROM artifact."providerPartPath"
        AND manifest."fileName" IS NOT DISTINCT FROM artifact."fileNameSnapshot"
        AND manifest."mimeType" IS NOT DISTINCT FROM artifact."declaredMimeType"
        AND manifest."contentId" IS NOT DISTINCT FROM artifact."contentIdSnapshot"
        AND manifest."disposition" IS NOT DISTINCT FROM artifact."dispositionSnapshot"
      WHERE response."tenantId" = artifact."tenantId"
        AND response."id" = artifact."responseId"
        AND response."sourceKind" = 'email'
        AND response."sourceAuthenticity" = 'provider_observed'
        AND response."sourceThreadId" IS NOT NULL
        AND response."sourceMessageId" IS NOT NULL
        AND attachment."entityType" = 'sales_intake_message'
        AND attachment."entityId" = response."sourceMessageId"::text
        AND attachment."uploadState" = 'ready'
        AND attachment."fileSize" IS NOT DISTINCT FROM artifact."byteSize"
        AND NULLIF(btrim(attachment."contentHash"), '') IS NOT NULL
        AND attachment."contentHash" IS NOT DISTINCT FROM artifact."byteHash"
    );

  IF unsupported_email_artifact_count > 0 THEN
    RAISE EXCEPTION
      'supplier email evidence chain migration blocked: % existing email attachment artifact(s) are not backed by the exact stored source-message manifest',
      unsupported_email_artifact_count
      USING ERRCODE = '23514';
  END IF;
END;
$$;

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

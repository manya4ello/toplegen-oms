CREATE OR REPLACE FUNCTION pii_activity_file_row_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE oldrow jsonb; newrow jsonb; parent UUID; oldop text; newop text; storage text;
BEGIN
  IF TG_OP<>'INSERT' THEN oldrow=to_jsonb(OLD); END IF;
  IF TG_OP<>'DELETE' THEN newrow=to_jsonb(NEW); END IF;
  oldop=oldrow->>'piiErasureOperationId'; newop=newrow->>'piiErasureOperationId';
  IF (oldop IS NOT NULL AND oldop IS DISTINCT FROM current_setting('toplegen.pii_file_operation', true))
    OR (newop IS NOT NULL AND newop IS DISTINCT FROM current_setting('toplegen.pii_file_operation', true)) THEN
    RAISE EXCEPTION 'File has pending personal-data erasure' USING ERRCODE='55000';
  END IF;
  FOR parent IN SELECT DISTINCT value::uuid FROM (VALUES
    (CASE WHEN TG_TABLE_NAME='crm_activity_attachments' THEN oldrow->>'activityId' WHEN oldrow->>'entityType'='activity' THEN oldrow->>'entityId' END),
    (CASE WHEN TG_TABLE_NAME='crm_activity_attachments' THEN newrow->>'activityId' WHEN newrow->>'entityType'='activity' THEN newrow->>'entityId' END)
  ) AS parents(value) WHERE value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' ORDER BY value::uuid LOOP
    PERFORM id FROM crm_activities WHERE id=parent FOR UPDATE;
    PERFORM pii_assert_activity_files_idle(parent);
  END LOOP;
  -- Pending intent guards above stay file/parent-local. Storage writers only
  -- serialize during an active transaction, never for the lifetime of an intent.
  IF (TG_OP <> 'UPDATE' OR COALESCE(oldrow->>'storageKey',oldrow->>'storagePath')
      IS DISTINCT FROM COALESCE(newrow->>'storageKey',newrow->>'storagePath'))
    AND (COALESCE(oldrow->>'storageKey',oldrow->>'storagePath') IS NOT NULL
      OR COALESCE(newrow->>'storageKey',newrow->>'storagePath') IS NOT NULL) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0));
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

-- Wiki storageKey is metadata; only storagePath points to local bytes.
CREATE FUNCTION pii_wiki_storage_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW."storagePath" IS NOT NULL)
    OR (TG_OP = 'DELETE' AND OLD."storagePath" IS NOT NULL)
    OR (TG_OP = 'UPDATE' AND NEW."storagePath" IS DISTINCT FROM OLD."storagePath") THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0));
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pii_wiki_storage_identity BEFORE INSERT OR UPDATE OR DELETE ON wiki_documents
FOR EACH ROW EXECUTE FUNCTION pii_wiki_storage_guard();

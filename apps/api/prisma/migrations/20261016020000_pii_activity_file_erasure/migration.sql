ALTER TABLE attachments ADD COLUMN "piiErasureOperationId" UUID;
ALTER TABLE crm_activity_attachments ADD COLUMN "piiErasureOperationId" UUID;

-- Activity lifecycle and both local file stores share a parent-first fence.
CREATE FUNCTION pii_assert_activity_files_idle(parent UUID) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM attachments WHERE "entityType"='activity' AND "entityId"=parent::text AND "piiErasureOperationId" IS NOT NULL
      AND "piiErasureOperationId"::text IS DISTINCT FROM current_setting('toplegen.pii_file_operation', true))
    OR EXISTS(SELECT 1 FROM crm_activity_attachments WHERE "activityId"=parent AND "piiErasureOperationId" IS NOT NULL
      AND "piiErasureOperationId"::text IS DISTINCT FROM current_setting('toplegen.pii_file_operation', true)) THEN
    RAISE EXCEPTION 'Activity has pending personal-file erasure' USING ERRCODE='55000';
  END IF;
END $$;
CREATE FUNCTION pii_activity_file_parent_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pii_assert_activity_files_idle(OLD.id);
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pii_activity_file_parent BEFORE UPDATE OR DELETE ON crm_activities FOR EACH ROW EXECUTE FUNCTION pii_activity_file_parent_guard();

CREATE FUNCTION pii_activity_file_row_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  FOR storage IN SELECT DISTINCT value FROM (VALUES (COALESCE(oldrow->>'storageKey',oldrow->>'storagePath')), (COALESCE(newrow->>'storageKey',newrow->>'storagePath'))) AS paths(value) WHERE value IS NOT NULL ORDER BY value LOOP
    -- One short storage-identity fence also covers aliases with a different
    -- spelling. Ambiguous new paths fail closed while an intent is pending.
    PERFORM pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0));
    IF EXISTS(SELECT 1 FROM attachments WHERE "piiErasureOperationId" IS NOT NULL AND "piiErasureOperationId"::text IS DISTINCT FROM current_setting('toplegen.pii_file_operation', true)
        AND ("storageKey"=storage OR storage NOT LIKE '/%' OR storage ~ '(^|/)[.][.]?(/|$)' OR storage LIKE '%//%' OR position(chr(92) in storage)>0))
      OR EXISTS(SELECT 1 FROM crm_activity_attachments WHERE "piiErasureOperationId" IS NOT NULL AND "piiErasureOperationId"::text IS DISTINCT FROM current_setting('toplegen.pii_file_operation', true)
        AND ("storagePath"=storage OR storage NOT LIKE '/%' OR storage ~ '(^|/)[.][.]?(/|$)' OR storage LIKE '%//%' OR position(chr(92) in storage)>0)) THEN
      RAISE EXCEPTION 'Storage has pending personal-file erasure' USING ERRCODE='55000';
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pii_activity_attachment_row BEFORE INSERT OR UPDATE OR DELETE ON attachments FOR EACH ROW EXECUTE FUNCTION pii_activity_file_row_guard();
CREATE TRIGGER pii_crm_activity_attachment_row BEFORE INSERT OR UPDATE OR DELETE ON crm_activity_attachments FOR EACH ROW EXECUTE FUNCTION pii_activity_file_row_guard();

CREATE FUNCTION pii_attachment_reference_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pending UUID;
BEGIN
  IF NEW."attachmentId" IS NOT NULL THEN
    SELECT "piiErasureOperationId" INTO pending FROM attachments WHERE id=NEW."attachmentId" FOR UPDATE;
    IF pending IS NOT NULL THEN RAISE EXCEPTION 'File has pending personal-data erasure' USING ERRCODE='55000'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pii_file_reference BEFORE INSERT OR UPDATE OF "attachmentId" ON proc_supplier_response_evidence_artifacts FOR EACH ROW EXECUTE FUNCTION pii_attachment_reference_guard();
CREATE TRIGGER pii_file_reference BEFORE INSERT OR UPDATE OF "attachmentId" ON sales_intake_email_attachments FOR EACH ROW EXECUTE FUNCTION pii_attachment_reference_guard();
CREATE TRIGGER pii_file_reference BEFORE INSERT OR UPDATE OF "attachmentId" ON proc_purchase_order_receipt_imports FOR EACH ROW EXECUTE FUNCTION pii_attachment_reference_guard();
CREATE TRIGGER pii_file_reference BEFORE INSERT OR UPDATE OF "attachmentId" ON external_intake_sources FOR EACH ROW EXECUTE FUNCTION pii_attachment_reference_guard();

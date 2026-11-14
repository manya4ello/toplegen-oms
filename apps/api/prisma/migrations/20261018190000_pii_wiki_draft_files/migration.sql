ALTER TABLE wiki_documents ADD COLUMN "piiErasureOperationId" UUID;

CREATE OR REPLACE FUNCTION pii_wiki_storage_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE oldop text; newop text;
BEGIN
  IF TG_OP <> 'INSERT' THEN oldop = OLD."piiErasureOperationId"::text; END IF;
  IF TG_OP <> 'DELETE' THEN newop = NEW."piiErasureOperationId"::text; END IF;
  IF (oldop IS NOT NULL AND oldop IS DISTINCT FROM current_setting('toplegen.pii_file_operation', true))
    OR (newop IS NOT NULL AND newop IS DISTINCT FROM current_setting('toplegen.pii_file_operation', true)) THEN
    RAISE EXCEPTION 'Document has pending personal-file erasure' USING ERRCODE='55000';
  END IF;
  IF (TG_OP = 'INSERT' AND NEW."storagePath" IS NOT NULL)
    OR (TG_OP = 'DELETE' AND OLD."storagePath" IS NOT NULL)
    OR (TG_OP = 'UPDATE' AND NEW."storagePath" IS DISTINCT FROM OLD."storagePath") THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0));
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

-- Parent-local intent guard; unrelated files and parents remain writable.
CREATE FUNCTION pii_assert_draft_files_idle(kind text, parent text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM attachments WHERE "entityType"=kind AND "entityId"=parent
    AND "piiErasureOperationId" IS NOT NULL
    AND "piiErasureOperationId"::text IS DISTINCT FROM current_setting('toplegen.pii_file_operation', true)) THEN
    RAISE EXCEPTION 'Parent has pending personal-file erasure' USING ERRCODE='55000';
  END IF;
END $$;
CREATE FUNCTION pii_draft_file_parent_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE message record;
BEGIN
  IF TG_TABLE_NAME='sales_intake_threads' THEN
    FOR message IN SELECT id FROM sales_intake_messages WHERE "threadId"=OLD.id ORDER BY id FOR UPDATE LOOP
      PERFORM pii_assert_draft_files_idle('sales_intake_message', message.id::text);
    END LOOP;
  ELSE
    PERFORM pii_assert_draft_files_idle(TG_ARGV[0], OLD.id::text);
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pii_draft_files BEFORE UPDATE OR DELETE ON sales_rfqs FOR EACH ROW EXECUTE FUNCTION pii_draft_file_parent_guard('rfq');
CREATE TRIGGER pii_draft_files BEFORE UPDATE OR DELETE ON sales_quotations FOR EACH ROW EXECUTE FUNCTION pii_draft_file_parent_guard('quotation');
CREATE TRIGGER pii_draft_files BEFORE UPDATE OR DELETE ON sales_intake_messages FOR EACH ROW EXECUTE FUNCTION pii_draft_file_parent_guard('sales_intake_message');
CREATE TRIGGER pii_draft_files BEFORE UPDATE OR DELETE ON sales_intake_threads FOR EACH ROW EXECUTE FUNCTION pii_draft_file_parent_guard('sales_intake_message');

CREATE FUNCTION pii_draft_attachment_parent_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE oldrow jsonb; newrow jsonb; parent record;
BEGIN
  IF TG_OP<>'INSERT' THEN oldrow=to_jsonb(OLD); END IF;
  IF TG_OP<>'DELETE' THEN newrow=to_jsonb(NEW); END IF;
  FOR parent IN SELECT DISTINCT kind, id FROM (VALUES
    (oldrow->>'entityType', oldrow->>'entityId'), (newrow->>'entityType', newrow->>'entityId')) AS parents(kind,id)
    WHERE kind IN ('rfq','quotation','sales_intake_message') AND id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    ORDER BY kind,id LOOP
    IF parent.kind='rfq' THEN PERFORM id FROM sales_rfqs WHERE id=parent.id::uuid FOR UPDATE;
    ELSIF parent.kind='quotation' THEN PERFORM id FROM sales_quotations WHERE id=parent.id::uuid FOR UPDATE;
    ELSE
      PERFORM t.id FROM sales_intake_threads t JOIN sales_intake_messages m ON m."threadId"=t.id WHERE m.id=parent.id::uuid FOR UPDATE OF t;
      PERFORM id FROM sales_intake_messages WHERE id=parent.id::uuid FOR UPDATE;
    END IF;
    PERFORM pii_assert_draft_files_idle(parent.kind,parent.id);
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pii_aa_draft_attachment_parent BEFORE INSERT OR UPDATE OR DELETE ON attachments FOR EACH ROW EXECUTE FUNCTION pii_draft_attachment_parent_guard();

-- Evidence registration takes the parent fence even when it does not update the parent.
CREATE FUNCTION pii_draft_file_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE kind text; parent text;
BEGIN
  IF TG_ARGV[0]='entity' THEN kind=to_jsonb(NEW)->>'entityType'; parent=to_jsonb(NEW)->>'entityId';
  ELSE kind=TG_ARGV[0]; parent=to_jsonb(NEW)->>TG_ARGV[1]; END IF;
  IF parent IS NULL OR parent !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN NEW; END IF;
  IF kind='rfq' THEN PERFORM id FROM sales_rfqs WHERE id=parent::uuid FOR UPDATE;
  ELSIF kind='quotation' THEN PERFORM id FROM sales_quotations WHERE id=parent::uuid FOR UPDATE;
  ELSIF kind='sales_intake_message' THEN
    PERFORM t.id FROM sales_intake_threads t JOIN sales_intake_messages m ON m."threadId"=t.id WHERE m.id=parent::uuid FOR UPDATE OF t;
    PERFORM id FROM sales_intake_messages WHERE id=parent::uuid FOR UPDATE;
  ELSE RETURN NEW; END IF;
  PERFORM pii_assert_draft_files_idle(kind,parent);
  RETURN NEW;
END $$;
CREATE TRIGGER pii_draft_file_evidence BEFORE INSERT OR UPDATE ON doc_generated_documents FOR EACH ROW EXECUTE FUNCTION pii_draft_file_evidence_guard('entity');
CREATE TRIGGER pii_draft_file_evidence BEFORE INSERT OR UPDATE ON doc_linked_documents FOR EACH ROW EXECUTE FUNCTION pii_draft_file_evidence_guard('entity');
CREATE TRIGGER pii_draft_file_evidence BEFORE INSERT OR UPDATE ON sales_quotation_deliveries FOR EACH ROW EXECUTE FUNCTION pii_draft_file_evidence_guard('quotation','quotationId');
CREATE TRIGGER pii_draft_file_evidence BEFORE INSERT OR UPDATE ON sales_quotations FOR EACH ROW EXECUTE FUNCTION pii_draft_file_evidence_guard('rfq','linkedRfqId');
CREATE TRIGGER pii_draft_file_evidence BEFORE INSERT OR UPDATE ON communication_message_links FOR EACH ROW EXECUTE FUNCTION pii_draft_file_evidence_guard('sales_intake_message','messageId');
CREATE TRIGGER pii_draft_file_evidence BEFORE INSERT OR UPDATE ON communication_delivery_attempts FOR EACH ROW EXECUTE FUNCTION pii_draft_file_evidence_guard('sales_intake_message','messageId');
CREATE TRIGGER pii_draft_file_evidence BEFORE INSERT OR UPDATE ON proc_sourcing_operations FOR EACH ROW EXECUTE FUNCTION pii_draft_file_evidence_guard('rfq','rfqId');
CREATE TRIGGER pii_draft_file_evidence BEFORE INSERT OR UPDATE ON proc_supplier_inquiries FOR EACH ROW EXECUTE FUNCTION pii_draft_file_evidence_guard('rfq','sourceRfqId');
CREATE TRIGGER pii_draft_file_evidence BEFORE INSERT OR UPDATE ON proc_demand_groups FOR EACH ROW EXECUTE FUNCTION pii_draft_file_evidence_guard('rfq','sourceRfqId');

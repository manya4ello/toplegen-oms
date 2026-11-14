ALTER TABLE pii_residual_operations ADD COLUMN "completedAt" TIMESTAMP(3), ADD COLUMN "payloadClearedAt" TIMESTAMP(3), ADD COLUMN "replayJournalDigest" TEXT, ADD COLUMN "replayJournalAckAt" TIMESTAMP(3);
-- Do not invent terminal dates for historical receipts.
CREATE FUNCTION stamp_pii_residual_completion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.state = 'completed_with_exceptions' AND OLD.state IS DISTINCT FROM NEW.state THEN
   NEW."completedAt" = CURRENT_TIMESTAMP;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER pii_residual_completion BEFORE UPDATE ON pii_residual_operations
FOR EACH ROW EXECUTE FUNCTION stamp_pii_residual_completion();

ALTER TABLE email_extraction_jobs ADD COLUMN "terminalAt" TIMESTAMP(3), ADD COLUMN "payloadClearedAt" TIMESTAMP(3);
CREATE FUNCTION stamp_extraction_terminal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status IN ('completed','failed') AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
   NEW."terminalAt" = CURRENT_TIMESTAMP;
 ELSIF NEW.status = 'processing' THEN
   NEW."terminalAt" = NULL;
   NEW."payloadClearedAt" = NULL;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER extraction_terminal BEFORE INSERT OR UPDATE ON email_extraction_jobs
FOR EACH ROW EXECUTE FUNCTION stamp_extraction_terminal();

ALTER TABLE auth_login_attempts ADD COLUMN "retentionTenantId" TEXT,
  ADD COLUMN "retentionAttribution" TEXT;
CREATE INDEX "auth_login_attempts_retentionTenantId_attemptedAt_idx" ON auth_login_attempts("retentionTenantId", "attemptedAt");
ALTER TABLE auth_login_attempts ADD CONSTRAINT retention_login_attribution CHECK (
  ("retentionTenantId" IS NULL AND "retentionAttribution" IS NULL) OR
  ("retentionTenantId" IS NOT NULL AND "retentionAttribution" IN ('resolved_user','single_company_installation')));
ALTER TABLE attachments ADD COLUMN "retentionLastActivityAt" TIMESTAMP(3), ADD COLUMN "retentionDeletionDigest" TEXT;
-- Unknown old activity remains unknown. Every new native mutation records activity;
-- retention intent alone does not extend its own deadline.
CREATE FUNCTION attachment_retention_activity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN NEW."retentionLastActivityAt" := clock_timestamp();
  ELSIF OLD."retentionDeletionDigest" IS NOT NULL THEN
    RAISE EXCEPTION 'Attachment retention deletion pending';
  ELSIF NEW."retentionDeletionDigest" IS NULL THEN NEW."retentionLastActivityAt" := clock_timestamp();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER attachment_retention_activity BEFORE INSERT OR UPDATE ON attachments
FOR EACH ROW EXECUTE FUNCTION attachment_retention_activity();

-- U23: non-secret metadata for the protected SMTP/IMAP connector.
-- Password material belongs only in purpose-bound email_connector_credentials
-- envelopes. The legacy smtp_imap_connections table remains unchanged until
-- the forward-only U25 disable/scrub cutover.

CREATE TYPE "EmailSmtpSecurityMode" AS ENUM (
  'IMPLICIT_TLS',
  'STARTTLS_REQUIRED'
);

-- The provider discriminator participates in the profile foreign key so a
-- profile cannot be attached to a Google or Microsoft connector.
CREATE UNIQUE INDEX "email_connectors_tenant_id_provider_key"
  ON "email_connectors"("tenantId", "id", "provider");

CREATE TABLE "email_smtp_imap_profiles" (
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "connectorId" UUID NOT NULL,
  "provider" "EmailConnectorProvider" NOT NULL DEFAULT 'SMTP_IMAP',
  "smtpHost" TEXT NOT NULL,
  "smtpPort" INTEGER NOT NULL DEFAULT 587,
  "smtpSecurityMode" "EmailSmtpSecurityMode" NOT NULL DEFAULT 'STARTTLS_REQUIRED',
  "smtpUser" TEXT NOT NULL,
  "imapHost" TEXT NOT NULL,
  "imapPort" INTEGER NOT NULL DEFAULT 993,
  "imapSecurityMode" "EmailSmtpSecurityMode" NOT NULL DEFAULT 'IMPLICIT_TLS',
  "imapUser" TEXT NOT NULL,
  "fromName" TEXT NOT NULL DEFAULT '',
  "fromEmail" TEXT NOT NULL,
  "lastVerifiedAt" TIMESTAMP(3),
  "lastReadOkAt" TIMESTAMP(3),
  "lastReadErrorAt" TIMESTAMP(3),
  "lastReadErrorCode" TEXT,
  "consecutiveReadErrors" INTEGER NOT NULL DEFAULT 0,
  "readPollPaused" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "email_smtp_imap_profiles_pkey"
    PRIMARY KEY ("tenantId", "connectorId"),
  CONSTRAINT "email_smtp_imap_profiles_provider_check"
    CHECK ("provider" = 'SMTP_IMAP'),
  CONSTRAINT "email_smtp_imap_profiles_smtp_host_check"
    CHECK (
      char_length(btrim("smtpHost")) BETWEEN 1 AND 253
      AND "smtpHost" !~ '[[:cntrl:][:space:]]'
    ),
  CONSTRAINT "email_smtp_imap_profiles_imap_host_check"
    CHECK (
      char_length(btrim("imapHost")) BETWEEN 1 AND 253
      AND "imapHost" !~ '[[:cntrl:][:space:]]'
    ),
  CONSTRAINT "email_smtp_imap_profiles_smtp_port_check"
    CHECK ("smtpPort" BETWEEN 1 AND 65535),
  CONSTRAINT "email_smtp_imap_profiles_imap_port_check"
    CHECK ("imapPort" BETWEEN 1 AND 65535),
  CONSTRAINT "email_smtp_imap_profiles_smtp_user_check"
    CHECK (
      char_length(btrim("smtpUser")) BETWEEN 1 AND 512
      AND "smtpUser" !~ '[[:cntrl:]]'
    ),
  CONSTRAINT "email_smtp_imap_profiles_imap_user_check"
    CHECK (
      char_length(btrim("imapUser")) BETWEEN 1 AND 512
      AND "imapUser" !~ '[[:cntrl:]]'
    ),
  CONSTRAINT "email_smtp_imap_profiles_from_name_check"
    CHECK (
      char_length("fromName") <= 512
      AND "fromName" !~ '[[:cntrl:]]'
    ),
  CONSTRAINT "email_smtp_imap_profiles_from_email_check"
    CHECK (
      char_length(btrim("fromEmail")) BETWEEN 3 AND 512
      AND "fromEmail" !~ '[[:cntrl:][:space:]]'
    ),
  CONSTRAINT "email_smtp_imap_profiles_imap_tls_check"
    CHECK ("imapSecurityMode" = 'IMPLICIT_TLS'),
  CONSTRAINT "email_smtp_imap_profiles_error_counter_check"
    CHECK ("consecutiveReadErrors" BETWEEN 0 AND 1000000),
  CONSTRAINT "email_smtp_imap_profiles_pause_check"
    CHECK (NOT "readPollPaused" OR "consecutiveReadErrors" > 0),
  CONSTRAINT "email_smtp_imap_profiles_error_code_check"
    CHECK (
      "lastReadErrorCode" IS NULL
      OR (
        char_length(btrim("lastReadErrorCode")) BETWEEN 1 AND 128
        AND "lastReadErrorCode" !~ '[[:cntrl:][:space:]]'
      )
    )
);

CREATE UNIQUE INDEX "email_smtp_imap_profiles_tenant_connector_provider_key"
  ON "email_smtp_imap_profiles"("tenantId", "connectorId", "provider");

CREATE INDEX "email_smtp_imap_profiles_health_idx"
  ON "email_smtp_imap_profiles"("tenantId", "readPollPaused", "lastReadErrorAt");

ALTER TABLE "email_smtp_imap_profiles"
  ADD CONSTRAINT "email_smtp_imap_profiles_connector_fkey"
  FOREIGN KEY ("tenantId", "connectorId", "provider")
  REFERENCES "email_connectors"("tenantId", "id", "provider")
  ON DELETE RESTRICT
  ON UPDATE RESTRICT;

-- Disconnect changes connector lifecycle and erases/retire credentials; it must
-- not hard-delete the non-secret server identity and health history.
CREATE FUNCTION prevent_email_smtp_imap_profile_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'SMTP/IMAP connector profiles preserve connection history';
END;
$$;

CREATE TRIGGER "email_smtp_imap_profiles_preserve_history"
BEFORE DELETE ON "email_smtp_imap_profiles"
FOR EACH ROW EXECUTE FUNCTION prevent_email_smtp_imap_profile_delete();

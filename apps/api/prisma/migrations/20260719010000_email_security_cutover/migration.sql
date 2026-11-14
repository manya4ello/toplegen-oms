-- U25: forward-only legacy mail cutover and installation restore-generation fence.
-- This migration stages non-secret connector metadata and immutable aliases
-- before permanently disabling every legacy credential reader/writer row.
BEGIN;

CREATE TABLE "email_security_state" (
  "tenantId" UUID NOT NULL,
  "restoreGeneration" BIGINT NOT NULL DEFAULT 1,
  "forwardOnlyBoundary" TEXT NOT NULL DEFAULT 'EMAIL_SECURITY_V1',
  "legacyCutoverCompletedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "email_security_state_pkey" PRIMARY KEY ("tenantId"),
  CONSTRAINT "email_security_state_generation_check" CHECK ("restoreGeneration" >= 1),
  CONSTRAINT "email_security_state_boundary_check" CHECK ("forwardOnlyBoundary" = 'EMAIL_SECURITY_V1')
);

-- Align the U23 table's database-managed default with Prisma @updatedAt.
ALTER TABLE "email_smtp_imap_profiles" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- Bounded provider revocation work is connector-scoped and generation-fenced.
-- The only secret it may use remains an AEAD-bound revocation escrow row in
-- email_connector_credentials and expires independently of retry metadata.
ALTER TABLE "email_connectors"
  ADD COLUMN "revocationAttemptCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "revocationNextAttemptAt" TIMESTAMP(3),
  ADD COLUMN "revocationExpiresAt" TIMESTAMP(3),
  ADD COLUMN "revocationFailureCode" TEXT;
CREATE INDEX "email_connectors_revocation_due_idx"
  ON "email_connectors"("lifecycle", "revocationNextAttemptAt");

-- Reconcile PostgreSQL-truncated U24 identifiers with Prisma's deterministic
-- names so clean installs and upgrades have one exact schema contract.
ALTER TABLE "log_shipment_notification_deliveries"
  RENAME CONSTRAINT "log_shipment_notification_deliveries_shipment_fkey"
  TO "log_shipment_notification_deliveries_shipmentId_fkey";
ALTER INDEX "log_shipment_notification_deliveries_tenantId_shipmentId_state_"
  RENAME TO "log_shipment_notification_deliveries_tenantId_shipmentId_st_idx";
ALTER INDEX "log_shipment_notification_deliveries_tenantId_shipmentId_channe"
  RENAME TO "log_shipment_notification_deliveries_tenantId_shipmentId_ch_idx";

-- A legacy row without a valid same-tenant owner or mailbox address cannot be
-- cut over without guessing. Abort before changing any row.
DO $email_cutover$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "email_connections" legacy
    LEFT JOIN "auth_users" owner
      ON owner."tenantId" = legacy."tenantId"
     AND owner."id"::text = legacy."userId"
    WHERE owner."id" IS NULL
       OR btrim(legacy."accountEmail") !~* '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$'
  ) OR EXISTS (
    SELECT 1
    FROM "smtp_imap_connections" legacy
    LEFT JOIN "auth_users" owner
      ON owner."tenantId" = legacy."tenantId"
     AND owner."id"::text = legacy."userId"
    WHERE owner."id" IS NULL
       OR btrim(legacy."fromEmail") !~* '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$'
  ) THEN
    RAISE EXCEPTION 'LEGACY_ALIAS_CUTOVER_BLOCKED: owner or mailbox identity is invalid';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "email_connections" legacy
    JOIN "email_connector_aliases" alias
      ON alias."tenantId" = legacy."tenantId"
     AND alias."aliasValue" = 'gmail:' || legacy."id"::text
    JOIN "email_connectors" connector
      ON connector."tenantId" = alias."tenantId"
     AND connector."id" = alias."connectorId"
    WHERE alias."kind" <> 'LEGACY_GMAIL_ID'
       OR connector."provider" <> 'GOOGLE'
  ) OR EXISTS (
    SELECT 1
    FROM "smtp_imap_connections" legacy
    LEFT JOIN "email_connector_aliases" smtp_alias
      ON smtp_alias."tenantId" = legacy."tenantId"
     AND smtp_alias."aliasValue" = 'smtp:' || legacy."id"
    LEFT JOIN "email_connector_aliases" user_alias
      ON user_alias."tenantId" = legacy."tenantId"
     AND user_alias."aliasValue" = 'smtp-imap:' || legacy."userId"
    LEFT JOIN "email_connectors" connector
      ON connector."tenantId" = COALESCE(smtp_alias."tenantId", user_alias."tenantId")
     AND connector."id" = COALESCE(smtp_alias."connectorId", user_alias."connectorId")
    WHERE (smtp_alias."id" IS NOT NULL AND smtp_alias."kind" <> 'LEGACY_SMTP_USER')
       OR (user_alias."id" IS NOT NULL AND user_alias."kind" <> 'LEGACY_SMTP_IMAP_USER')
       OR (smtp_alias."id" IS NOT NULL AND user_alias."id" IS NOT NULL
           AND smtp_alias."connectorId" <> user_alias."connectorId")
       OR (connector."id" IS NOT NULL AND connector."provider" <> 'SMTP_IMAP')
  ) THEN
    RAISE EXCEPTION 'LEGACY_ALIAS_CUTOVER_BLOCKED: immutable alias collision';
  END IF;
END
$email_cutover$;

-- Stage Gmail connector metadata only when no immutable legacy alias exists.
INSERT INTO "email_connectors" (
  "id", "tenantId", "provider", "providerTenantId", "providerSubject",
  "providerMailboxId", "canonicalEmail", "ownership", "personalOwnerUserId",
  "authorizedByUserId", "authorizedByLogin", "lifecycle", "readHealth",
  "sendHealth", "readHealthCode", "sendHealthCode", "restoreGeneration",
  "createdAt", "updatedAt"
)
SELECT
  gen_random_uuid(), legacy."tenantId", 'GOOGLE', 'legacy', '',
  'legacy:gmail:' || legacy."id"::text, lower(btrim(legacy."accountEmail")),
  'PERSONAL', owner."id", owner."id", owner."login", 'REAUTH_REQUIRED',
  'BLOCKED', 'BLOCKED', 'LEGACY_REAUTH_REQUIRED', 'LEGACY_REAUTH_REQUIRED', 1,
  CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "email_connections" legacy
JOIN "auth_users" owner
  ON owner."tenantId" = legacy."tenantId" AND owner."id"::text = legacy."userId"
WHERE NOT EXISTS (
  SELECT 1 FROM "email_connector_aliases" alias
  WHERE alias."tenantId" = legacy."tenantId"
    AND alias."aliasValue" = 'gmail:' || legacy."id"::text
)
ON CONFLICT ("tenantId", "provider", "providerTenantId", "providerMailboxId") DO NOTHING;

INSERT INTO "email_connector_aliases" (
  "id", "tenantId", "connectorId", "kind", "aliasValue", "createdAt"
)
SELECT
  gen_random_uuid(), legacy."tenantId", connector."id", 'LEGACY_GMAIL_ID',
  'gmail:' || legacy."id"::text, CURRENT_TIMESTAMP
FROM "email_connections" legacy
JOIN "email_connectors" connector
  ON connector."tenantId" = legacy."tenantId"
 AND connector."provider" = 'GOOGLE'
 AND connector."providerTenantId" = 'legacy'
 AND connector."providerMailboxId" = 'legacy:gmail:' || legacy."id"::text
WHERE NOT EXISTS (
  SELECT 1 FROM "email_connector_aliases" alias
  WHERE alias."tenantId" = legacy."tenantId"
    AND alias."aliasValue" = 'gmail:' || legacy."id"::text
);

-- Stage SMTP/IMAP metadata and both historical identity forms.
INSERT INTO "email_connectors" (
  "id", "tenantId", "provider", "providerTenantId", "providerSubject",
  "providerMailboxId", "canonicalEmail", "ownership", "personalOwnerUserId",
  "authorizedByUserId", "authorizedByLogin", "lifecycle", "readHealth",
  "sendHealth", "readHealthCode", "sendHealthCode", "restoreGeneration",
  "createdAt", "updatedAt"
)
SELECT
  gen_random_uuid(), legacy."tenantId", 'SMTP_IMAP', 'legacy', '',
  'legacy:smtp_imap:' || legacy."id", lower(btrim(legacy."fromEmail")),
  'PERSONAL', owner."id", owner."id", owner."login", 'REAUTH_REQUIRED',
  'BLOCKED', 'BLOCKED', 'LEGACY_REAUTH_REQUIRED', 'LEGACY_REAUTH_REQUIRED', 1,
  CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "smtp_imap_connections" legacy
JOIN "auth_users" owner
  ON owner."tenantId" = legacy."tenantId" AND owner."id"::text = legacy."userId"
WHERE NOT EXISTS (
  SELECT 1 FROM "email_connector_aliases" alias
  WHERE alias."tenantId" = legacy."tenantId"
    AND alias."aliasValue" IN (
      'smtp:' || legacy."id",
      'smtp-imap:' || legacy."userId"
    )
)
ON CONFLICT ("tenantId", "provider", "providerTenantId", "providerMailboxId") DO NOTHING;

INSERT INTO "email_connector_aliases" (
  "id", "tenantId", "connectorId", "kind", "aliasValue", "createdAt"
)
SELECT gen_random_uuid(), legacy."tenantId", connector."id", alias_item."kind"::"EmailConnectorAliasKind", alias_item."value", CURRENT_TIMESTAMP
FROM "smtp_imap_connections" legacy
JOIN "email_connectors" connector
  ON connector."tenantId" = legacy."tenantId"
 AND connector."provider" = 'SMTP_IMAP'
 AND connector."providerTenantId" = 'legacy'
 AND connector."providerMailboxId" = 'legacy:smtp_imap:' || legacy."id"
CROSS JOIN LATERAL (
  VALUES
    ('LEGACY_SMTP_USER', 'smtp:' || legacy."id"),
    ('LEGACY_SMTP_IMAP_USER', 'smtp-imap:' || legacy."userId")
) AS alias_item("kind", "value")
WHERE NOT EXISTS (
  SELECT 1 FROM "email_connector_aliases" alias
  WHERE alias."tenantId" = legacy."tenantId"
    AND alias."aliasValue" = alias_item."value"
);

INSERT INTO "email_smtp_imap_profiles" (
  "tenantId", "connectorId", "provider", "smtpHost", "smtpPort",
  "smtpSecurityMode", "smtpUser", "imapHost", "imapPort", "imapSecurityMode",
  "imapUser", "fromName", "fromEmail", "lastReadOkAt", "lastReadErrorAt",
  "lastReadErrorCode", "consecutiveReadErrors", "readPollPaused", "createdAt", "updatedAt"
)
SELECT
  legacy."tenantId", alias."connectorId", 'SMTP_IMAP', legacy."smtpHost",
  legacy."smtpPort",
  CASE WHEN legacy."smtpPort" = 465 THEN 'IMPLICIT_TLS'::"EmailSmtpSecurityMode"
       ELSE 'STARTTLS_REQUIRED'::"EmailSmtpSecurityMode" END,
  legacy."smtpUser", legacy."imapHost", legacy."imapPort", 'IMPLICIT_TLS',
  legacy."imapUser", legacy."fromName", lower(btrim(legacy."fromEmail")),
  legacy."lastImapOkAt", legacy."lastImapErrorAt", legacy."lastImapError",
  legacy."consecutiveImapErrors", true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "smtp_imap_connections" legacy
JOIN "email_connector_aliases" alias
  ON alias."tenantId" = legacy."tenantId"
 AND alias."aliasValue" = 'smtp:' || legacy."id"
JOIN "email_connectors" connector
  ON connector."tenantId" = alias."tenantId"
 AND connector."id" = alias."connectorId"
 AND connector."provider" = 'SMTP_IMAP'
ON CONFLICT ("tenantId", "connectorId") DO NOTHING;

-- Verify complete bijective coverage before crossing the irreversible boundary.
DO $email_verify$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "email_connections" legacy
    LEFT JOIN "email_connector_aliases" alias
      ON alias."tenantId" = legacy."tenantId"
     AND alias."aliasValue" = 'gmail:' || legacy."id"::text
     AND alias."kind" = 'LEGACY_GMAIL_ID'
    WHERE alias."id" IS NULL
  ) OR EXISTS (
    SELECT 1 FROM "smtp_imap_connections" legacy
    LEFT JOIN "email_connector_aliases" smtp_alias
      ON smtp_alias."tenantId" = legacy."tenantId"
     AND smtp_alias."aliasValue" = 'smtp:' || legacy."id"
     AND smtp_alias."kind" = 'LEGACY_SMTP_USER'
    LEFT JOIN "email_connector_aliases" user_alias
      ON user_alias."tenantId" = legacy."tenantId"
     AND user_alias."aliasValue" = 'smtp-imap:' || legacy."userId"
     AND user_alias."kind" = 'LEGACY_SMTP_IMAP_USER'
    WHERE smtp_alias."id" IS NULL OR user_alias."id" IS NULL
       OR smtp_alias."connectorId" <> user_alias."connectorId"
  ) THEN
    RAISE EXCEPTION 'LEGACY_ALIAS_CUTOVER_BLOCKED: alias coverage is incomplete';
  END IF;
END
$email_verify$;

UPDATE "email_connectors" connector
SET "lifecycle" = 'REAUTH_REQUIRED',
    "readHealth" = 'BLOCKED',
    "sendHealth" = 'BLOCKED',
    "readHealthCode" = 'LEGACY_REAUTH_REQUIRED',
    "sendHealthCode" = 'LEGACY_REAUTH_REQUIRED',
    "lifecycleGeneration" = connector."lifecycleGeneration" + 1,
    "restoreGeneration" = 1,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE EXISTS (
  SELECT 1 FROM "email_connector_aliases" alias
  WHERE alias."tenantId" = connector."tenantId"
    AND alias."connectorId" = connector."id"
    AND alias."kind" IN ('LEGACY_GMAIL_ID', 'LEGACY_SMTP_USER', 'LEGACY_SMTP_IMAP_USER')
);

ALTER TABLE "email_connections" ALTER COLUMN "refreshToken" DROP NOT NULL;
ALTER TABLE "smtp_imap_connections" ALTER COLUMN "smtpPass" DROP NOT NULL;
ALTER TABLE "smtp_imap_connections" ALTER COLUMN "imapPass" DROP NOT NULL;

UPDATE "email_connections"
SET "isActive" = false,
    "accessToken" = NULL,
    "refreshToken" = NULL,
    "tokenExpiresAt" = NULL,
    "webhookHistoryId" = NULL,
    "updatedAt" = CURRENT_TIMESTAMP;

UPDATE "smtp_imap_connections"
SET "isActive" = false,
    "smtpPass" = NULL,
    "imapPass" = NULL,
    "imapPollPaused" = true,
    "updatedAt" = CURRENT_TIMESTAMP;

UPDATE "email_oauth_authorizations"
SET "status" = 'FAILED',
    "failureCode" = 'INSTALLATION_SECURITY_CUTOVER',
    "pkceEnvelope" = NULL,
    "pkceKeyId" = NULL,
    "leaseToken" = NULL,
    "leaseExpiresAt" = NULL,
    "completedAt" = COALESCE("completedAt", CURRENT_TIMESTAMP),
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "status" IN ('PENDING', 'EXCHANGING');

INSERT INTO "email_security_state" (
  "tenantId", "restoreGeneration", "forwardOnlyBoundary",
  "legacyCutoverCompletedAt", "createdAt", "updatedAt"
)
SELECT "id", 1, 'EMAIL_SECURITY_V1', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "tenants"
ON CONFLICT ("tenantId") DO NOTHING;

CREATE FUNCTION initialize_email_security_state_for_tenant()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO "email_security_state" (
    "tenantId", "restoreGeneration", "forwardOnlyBoundary",
    "legacyCutoverCompletedAt", "createdAt", "updatedAt"
  ) VALUES (
    NEW."id", 1, 'EMAIL_SECURITY_V1', CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
  ) ON CONFLICT ("tenantId") DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "tenants_initialize_email_security_state"
AFTER INSERT ON "tenants"
FOR EACH ROW EXECUTE FUNCTION initialize_email_security_state_for_tenant();

UPDATE "email_connectors" SET "restoreGeneration" = 1;
ALTER TABLE "email_connectors" ALTER COLUMN "restoreGeneration" SET DEFAULT 1;
UPDATE "email_sync_checkpoints"
SET "restoreGeneration" = 1,
    "cursor" = NULL,
    "leaseOwner" = NULL,
    "leaseToken" = NULL,
    "leaseExpiresAt" = NULL,
    "leaseEpoch" = "leaseEpoch" + 1;

-- A first connection has no target connector generations, but from U25 onward
-- it is still bound to the installation restore generation. Preserve the
-- zero connector/lifecycle fence without incorrectly requiring restore zero.
ALTER TABLE "email_oauth_authorizations"
  DROP CONSTRAINT "email_oauth_authorizations_target_check";
ALTER TABLE "email_oauth_authorizations"
  ADD CONSTRAINT "email_oauth_authorizations_target_check" CHECK (
    "targetConnectorId" IS NOT NULL
    OR (
      "targetCredentialGeneration" = 0
      AND "targetLifecycleGeneration" = 0
    )
  );

CREATE FUNCTION prevent_legacy_email_credentials()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'email_connections' THEN
    IF NEW."accessToken" IS NOT NULL OR NEW."refreshToken" IS NOT NULL OR NEW."isActive" THEN
      RAISE EXCEPTION 'legacy email credential writes are disabled';
    END IF;
  ELSIF TG_TABLE_NAME = 'smtp_imap_connections' THEN
    IF NEW."smtpPass" IS NOT NULL OR NEW."imapPass" IS NOT NULL OR NEW."isActive" THEN
      RAISE EXCEPTION 'legacy email credential writes are disabled';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "email_connections_credentials_disabled"
BEFORE INSERT OR UPDATE ON "email_connections"
FOR EACH ROW EXECUTE FUNCTION prevent_legacy_email_credentials();

CREATE TRIGGER "smtp_imap_connections_credentials_disabled"
BEFORE INSERT OR UPDATE ON "smtp_imap_connections"
FOR EACH ROW EXECUTE FUNCTION prevent_legacy_email_credentials();

COMMIT;

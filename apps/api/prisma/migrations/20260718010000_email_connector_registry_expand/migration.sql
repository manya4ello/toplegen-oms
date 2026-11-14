-- U19 expand phase: provider-neutral mailbox identity, grants, encrypted
-- credential custody, immutable legacy aliases, and fenced sync checkpoints.
-- Legacy Gmail and SMTP/IMAP tables intentionally remain readable until U25.
BEGIN;

CREATE TYPE "EmailConnectorProvider" AS ENUM ('GOOGLE', 'MICROSOFT', 'SMTP_IMAP');
CREATE TYPE "EmailConnectorOwnership" AS ENUM ('ORGANIZATION', 'PERSONAL');
CREATE TYPE "EmailConnectorLifecycle" AS ENUM (
  'STAGED',
  'REAUTH_REQUIRED',
  'ACTIVE',
  'DEGRADED',
  'LOCALLY_DISABLED',
  'REVOCATION_PENDING',
  'MANUAL_ACTION_REQUIRED',
  'DISCONNECTED'
);
CREATE TYPE "EmailConnectorHealth" AS ENUM ('UNKNOWN', 'HEALTHY', 'DEGRADED', 'BLOCKED');
CREATE TYPE "EmailConnectorAliasKind" AS ENUM (
  'LEGACY_GMAIL_ID',
  'LEGACY_SMTP_USER',
  'LEGACY_SMTP_IMAP_USER'
);

CREATE UNIQUE INDEX "auth_users_tenant_id_key"
  ON "auth_users"("tenantId", "id");
CREATE UNIQUE INDEX "auth_roles_tenant_code_key"
  ON "auth_roles"("tenantId", "code");

CREATE TABLE "email_connectors" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "provider" "EmailConnectorProvider" NOT NULL,
  "providerTenantId" TEXT NOT NULL DEFAULT '',
  "providerMailboxId" TEXT NOT NULL,
  "canonicalEmail" TEXT NOT NULL,
  "verifiedAliases" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "ownership" "EmailConnectorOwnership" NOT NULL,
  "personalOwnerUserId" UUID,
  "authorizedByUserId" UUID,
  "authorizedByLogin" TEXT,
  "lifecycle" "EmailConnectorLifecycle" NOT NULL DEFAULT 'STAGED',
  "readHealth" "EmailConnectorHealth" NOT NULL DEFAULT 'UNKNOWN',
  "sendHealth" "EmailConnectorHealth" NOT NULL DEFAULT 'UNKNOWN',
  "readHealthCode" TEXT,
  "sendHealthCode" TEXT,
  "credentialGeneration" INTEGER NOT NULL DEFAULT 0,
  "lifecycleGeneration" INTEGER NOT NULL DEFAULT 0,
  "restoreGeneration" BIGINT NOT NULL DEFAULT 0,
  "disconnectedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "email_connectors_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "email_connectors_owner_check" CHECK (
    ("ownership" = 'PERSONAL' AND "personalOwnerUserId" IS NOT NULL)
    OR ("ownership" = 'ORGANIZATION' AND "personalOwnerUserId" IS NULL)
  ),
  CONSTRAINT "email_connectors_generation_check" CHECK (
    "credentialGeneration" >= 0
    AND "lifecycleGeneration" >= 0
    AND "restoreGeneration" >= 0
  )
);

CREATE TABLE "email_connector_aliases" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "connectorId" UUID NOT NULL,
  "kind" "EmailConnectorAliasKind" NOT NULL,
  "aliasValue" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "email_connector_aliases_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "email_connector_aliases_value_check" CHECK (length(btrim("aliasValue")) > 0)
);

CREATE TABLE "email_connector_grants" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "connectorId" UUID NOT NULL,
  "userId" UUID,
  "roleCode" TEXT,
  "canRead" BOOLEAN NOT NULL DEFAULT false,
  "canSend" BOOLEAN NOT NULL DEFAULT false,
  "canManage" BOOLEAN NOT NULL DEFAULT false,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "version" INTEGER NOT NULL DEFAULT 1,
  "grantedByUserId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "email_connector_grants_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "email_connector_grants_subject_check" CHECK (num_nonnulls("userId", "roleCode") = 1),
  CONSTRAINT "email_connector_grants_capability_check" CHECK (
    NOT "isActive" OR "canRead" OR "canSend" OR "canManage"
  ),
  CONSTRAINT "email_connector_grants_version_check" CHECK ("version" >= 1)
);

CREATE TABLE "email_connector_credentials" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "connectorId" UUID NOT NULL,
  "credentialType" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "envelope" TEXT NOT NULL,
  "envelopeVersion" INTEGER NOT NULL DEFAULT 1,
  "keyId" TEXT NOT NULL,
  "generation" INTEGER NOT NULL DEFAULT 1,
  "expiresAt" TIMESTAMP(3),
  "retiredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "email_connector_credentials_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "email_connector_credentials_metadata_check" CHECK (
    "envelopeVersion" >= 1
    AND "generation" >= 1
    AND length(btrim("credentialType")) > 0
    AND length(btrim("purpose")) > 0
    AND length(btrim("keyId")) > 0
  )
);

CREATE TABLE "email_sync_checkpoints" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "connectorId" UUID NOT NULL,
  "folderKey" TEXT NOT NULL,
  "cursor" TEXT,
  "credentialGeneration" INTEGER NOT NULL DEFAULT 0,
  "connectorGeneration" INTEGER NOT NULL DEFAULT 0,
  "restoreGeneration" BIGINT NOT NULL DEFAULT 0,
  "checkpointVersion" BIGINT NOT NULL DEFAULT 0,
  "leaseOwner" TEXT,
  "leaseToken" UUID,
  "leaseEpoch" BIGINT NOT NULL DEFAULT 0,
  "leaseExpiresAt" TIMESTAMP(3),
  "lastCapturedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "email_sync_checkpoints_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "email_sync_checkpoints_lease_check" CHECK (
    num_nonnulls("leaseOwner", "leaseToken", "leaseExpiresAt") IN (0, 3)
  ),
  CONSTRAINT "email_sync_checkpoints_generation_check" CHECK (
    "credentialGeneration" >= 0
    AND "connectorGeneration" >= 0
    AND "restoreGeneration" >= 0
    AND "checkpointVersion" >= 0
    AND "leaseEpoch" >= 0
  ),
  CONSTRAINT "email_sync_checkpoints_folder_check" CHECK (length(btrim("folderKey")) > 0)
);

CREATE UNIQUE INDEX "email_connectors_tenant_id_key"
  ON "email_connectors"("tenantId", "id");
CREATE UNIQUE INDEX "email_connectors_native_identity_key"
  ON "email_connectors"("tenantId", "provider", "providerTenantId", "providerMailboxId");
CREATE INDEX "email_connectors_tenant_ownership_lifecycle_idx"
  ON "email_connectors"("tenantId", "ownership", "lifecycle");
CREATE INDEX "email_connectors_tenant_email_idx"
  ON "email_connectors"("tenantId", "canonicalEmail");
CREATE INDEX "email_connectors_tenant_owner_idx"
  ON "email_connectors"("tenantId", "personalOwnerUserId");

CREATE UNIQUE INDEX "email_connector_aliases_tenant_alias_key"
  ON "email_connector_aliases"("tenantId", "aliasValue");
CREATE INDEX "email_connector_aliases_tenant_connector_idx"
  ON "email_connector_aliases"("tenantId", "connectorId");

CREATE UNIQUE INDEX "email_connector_grants_tenant_user_key"
  ON "email_connector_grants"("tenantId", "connectorId", "userId");
CREATE UNIQUE INDEX "email_connector_grants_tenant_role_key"
  ON "email_connector_grants"("tenantId", "connectorId", "roleCode");
CREATE INDEX "email_connector_grants_tenant_user_active_idx"
  ON "email_connector_grants"("tenantId", "userId", "isActive");
CREATE INDEX "email_connector_grants_tenant_role_active_idx"
  ON "email_connector_grants"("tenantId", "roleCode", "isActive");

CREATE UNIQUE INDEX "email_connector_credentials_tenant_purpose_key"
  ON "email_connector_credentials"("tenantId", "connectorId", "credentialType", "purpose");
CREATE INDEX "email_connector_credentials_tenant_key_idx"
  ON "email_connector_credentials"("tenantId", "keyId");

CREATE UNIQUE INDEX "email_sync_checkpoints_tenant_folder_key"
  ON "email_sync_checkpoints"("tenantId", "connectorId", "folderKey");
CREATE INDEX "email_sync_checkpoints_tenant_lease_idx"
  ON "email_sync_checkpoints"("tenantId", "leaseExpiresAt");

ALTER TABLE "email_connectors"
  ADD CONSTRAINT "email_connectors_personal_owner_fkey"
  FOREIGN KEY ("tenantId", "personalOwnerUserId")
  REFERENCES "auth_users"("tenantId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "email_connector_aliases"
  ADD CONSTRAINT "email_connector_aliases_connector_fkey"
  FOREIGN KEY ("tenantId", "connectorId")
  REFERENCES "email_connectors"("tenantId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "email_connector_grants"
  ADD CONSTRAINT "email_connector_grants_connector_fkey"
  FOREIGN KEY ("tenantId", "connectorId")
  REFERENCES "email_connectors"("tenantId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "email_connector_grants_user_fkey"
  FOREIGN KEY ("tenantId", "userId")
  REFERENCES "auth_users"("tenantId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "email_connector_grants_role_fkey"
  FOREIGN KEY ("tenantId", "roleCode")
  REFERENCES "auth_roles"("tenantId", "code")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "email_connector_credentials"
  ADD CONSTRAINT "email_connector_credentials_connector_fkey"
  FOREIGN KEY ("tenantId", "connectorId")
  REFERENCES "email_connectors"("tenantId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "email_sync_checkpoints"
  ADD CONSTRAINT "email_sync_checkpoints_connector_fkey"
  FOREIGN KEY ("tenantId", "connectorId")
  REFERENCES "email_connectors"("tenantId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION prevent_email_connector_alias_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'email connector aliases are immutable';
END;
$$;

CREATE TRIGGER "email_connector_aliases_immutable"
BEFORE UPDATE OR DELETE ON "email_connector_aliases"
FOR EACH ROW EXECUTE FUNCTION prevent_email_connector_alias_mutation();

COMMIT;

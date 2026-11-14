-- U20: durable, provider-neutral OAuth authorization transactions and
-- per-user authorization epochs for security revocation.
BEGIN;

ALTER TABLE "auth_users"
  ADD COLUMN "authorizationEpoch" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "auth_users"
  ADD CONSTRAINT "auth_users_authorization_epoch_check"
  CHECK ("authorizationEpoch" >= 0);

ALTER TABLE "email_connectors"
  ADD COLUMN "providerSubject" TEXT NOT NULL DEFAULT '';

CREATE TYPE "EmailOAuthAuthorizationStatus" AS ENUM (
  'PENDING',
  'EXCHANGING',
  'COMPLETED',
  'DENIED',
  'FAILED',
  'EXPIRED'
);

CREATE TYPE "EmailOAuthReturnContext" AS ENUM (
  'PERSONAL_SETTINGS',
  'ORGANIZATION_SETUP',
  'ORGANIZATION_SETTINGS'
);

CREATE TABLE "email_oauth_authorizations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "actorUserId" UUID NOT NULL,
  "sessionIdHash" TEXT NOT NULL,
  "authorizationEpoch" INTEGER NOT NULL,
  "provider" "EmailConnectorProvider" NOT NULL,
  "ownership" "EmailConnectorOwnership" NOT NULL,
  "targetConnectorId" UUID,
  "targetCredentialGeneration" INTEGER NOT NULL DEFAULT 0,
  "targetLifecycleGeneration" INTEGER NOT NULL DEFAULT 0,
  "targetRestoreGeneration" BIGINT NOT NULL DEFAULT 0,
  "stateHash" TEXT NOT NULL,
  "correlationHash" TEXT,
  "callbackUrl" TEXT NOT NULL,
  "returnContext" "EmailOAuthReturnContext" NOT NULL,
  "issuer" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "authorizationEndpoint" TEXT NOT NULL,
  "tokenEndpoint" TEXT NOT NULL,
  "pkceEnvelope" TEXT,
  "pkceKeyId" TEXT,
  "nonceHash" TEXT,
  "status" "EmailOAuthAuthorizationStatus" NOT NULL DEFAULT 'PENDING',
  "leaseToken" UUID,
  "leaseEpoch" BIGINT NOT NULL DEFAULT 0,
  "leaseExpiresAt" TIMESTAMP(3),
  "failureCode" TEXT,
  "providerSubject" TEXT,
  "providerTenantId" TEXT,
  "providerMailboxId" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "claimedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "email_oauth_authorizations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "email_oauth_authorizations_generation_check" CHECK (
    "authorizationEpoch" >= 0
    AND "targetCredentialGeneration" >= 0
    AND "targetLifecycleGeneration" >= 0
    AND "targetRestoreGeneration" >= 0
    AND "leaseEpoch" >= 0
  ),
  CONSTRAINT "email_oauth_authorizations_hash_check" CHECK (
    length("sessionIdHash") = 64
    AND length("stateHash") = 64
    AND ("correlationHash" IS NULL OR length("correlationHash") = 64)
    AND ("nonceHash" IS NULL OR length("nonceHash") = 64)
  ),
  CONSTRAINT "email_oauth_authorizations_target_check" CHECK (
    "targetConnectorId" IS NOT NULL
    OR (
      "targetCredentialGeneration" = 0
      AND "targetLifecycleGeneration" = 0
      AND "targetRestoreGeneration" = 0
    )
  ),
  CONSTRAINT "email_oauth_authorizations_lease_check" CHECK (
    num_nonnulls("leaseToken", "leaseExpiresAt") IN (0, 2)
    AND (
      "status" <> 'EXCHANGING'
      OR num_nonnulls("leaseToken", "leaseExpiresAt") = 2
    )
  ),
  CONSTRAINT "email_oauth_authorizations_secret_lifecycle_check" CHECK (
    "status" IN ('PENDING', 'EXCHANGING')
    OR (
      "correlationHash" IS NULL
      AND "pkceEnvelope" IS NULL
      AND "pkceKeyId" IS NULL
      AND "nonceHash" IS NULL
      AND "leaseToken" IS NULL
      AND "leaseExpiresAt" IS NULL
    )
  ),
  CONSTRAINT "email_oauth_authorizations_pkce_check" CHECK (
    num_nonnulls("pkceEnvelope", "pkceKeyId") IN (0, 2)
    AND (
      "status" NOT IN ('PENDING', 'EXCHANGING')
      OR num_nonnulls("pkceEnvelope", "pkceKeyId") = 2
    )
  )
);

CREATE UNIQUE INDEX "email_oauth_authorizations_state_hash_key"
  ON "email_oauth_authorizations"("stateHash");
CREATE UNIQUE INDEX "email_oauth_authorizations_tenant_id_key"
  ON "email_oauth_authorizations"("tenantId", "id");
CREATE INDEX "email_oauth_authorizations_actor_status_idx"
  ON "email_oauth_authorizations"("tenantId", "actorUserId", "status");
CREATE INDEX "email_oauth_authorizations_connector_status_idx"
  ON "email_oauth_authorizations"("tenantId", "targetConnectorId", "status");
CREATE INDEX "email_oauth_authorizations_expiry_idx"
  ON "email_oauth_authorizations"("status", "expiresAt");
CREATE INDEX "email_oauth_authorizations_lease_idx"
  ON "email_oauth_authorizations"("leaseExpiresAt");

ALTER TABLE "email_oauth_authorizations"
  ADD CONSTRAINT "email_oauth_authorizations_actor_fkey"
  FOREIGN KEY ("tenantId", "actorUserId")
  REFERENCES "auth_users"("tenantId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "email_oauth_authorizations_target_connector_fkey"
  FOREIGN KEY ("tenantId", "targetConnectorId")
  REFERENCES "email_connectors"("tenantId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;

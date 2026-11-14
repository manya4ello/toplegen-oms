-- FEAT-121: portal-user API tokens and idempotency keys for external AI/MCP access.

CREATE TABLE "portal_api_tokens" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "portalUserId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "prefix" TEXT NOT NULL,
  "lastUsedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "portal_api_tokens_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "portal_api_idempotency_keys" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "portalUserId" UUID NOT NULL,
  "keyHash" TEXT NOT NULL,
  "method" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "statusCode" INTEGER NOT NULL,
  "responseJson" JSONB NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "portal_api_idempotency_keys_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "portal_api_tokens_tokenHash_key" ON "portal_api_tokens"("tokenHash");
CREATE INDEX "portal_api_tokens_tenantId_portalUserId_idx" ON "portal_api_tokens"("tenantId", "portalUserId");
CREATE INDEX "portal_api_tokens_prefix_idx" ON "portal_api_tokens"("prefix");
CREATE INDEX "portal_api_tokens_expiresAt_idx" ON "portal_api_tokens"("expiresAt");
CREATE INDEX "portal_api_tokens_revokedAt_idx" ON "portal_api_tokens"("revokedAt");

CREATE UNIQUE INDEX "portal_api_idempotency_keys_tenantId_portalUserId_keyHash_key" ON "portal_api_idempotency_keys"("tenantId", "portalUserId", "keyHash");
CREATE INDEX "portal_api_idempotency_keys_tenantId_portalUserId_idx" ON "portal_api_idempotency_keys"("tenantId", "portalUserId");
CREATE INDEX "portal_api_idempotency_keys_expiresAt_idx" ON "portal_api_idempotency_keys"("expiresAt");

ALTER TABLE "portal_api_tokens"
  ADD CONSTRAINT "portal_api_tokens_portalUserId_fkey"
  FOREIGN KEY ("portalUserId") REFERENCES "portal_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "portal_api_idempotency_keys"
  ADD CONSTRAINT "portal_api_idempotency_keys_portalUserId_fkey"
  FOREIGN KEY ("portalUserId") REFERENCES "portal_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

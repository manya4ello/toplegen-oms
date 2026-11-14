CREATE TABLE "api_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "api_tokens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "api_tokens_tokenHash_key" ON "api_tokens"("tokenHash");
CREATE INDEX "api_tokens_tenantId_userId_idx" ON "api_tokens"("tenantId", "userId");
CREATE INDEX "api_tokens_prefix_idx" ON "api_tokens"("prefix");
CREATE INDEX "api_tokens_expiresAt_idx" ON "api_tokens"("expiresAt");
CREATE INDEX "api_tokens_revokedAt_idx" ON "api_tokens"("revokedAt");

ALTER TABLE "api_tokens"
ADD CONSTRAINT "api_tokens_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "auth_users"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "api_idempotency_keys" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "userId" UUID NOT NULL,
    "keyHash" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "statusCode" INTEGER NOT NULL,
    "responseJson" JSONB NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "api_idempotency_keys_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "api_idempotency_keys_tenantId_userId_keyHash_key"
ON "api_idempotency_keys"("tenantId", "userId", "keyHash");

CREATE INDEX "api_idempotency_keys_tenantId_userId_idx"
ON "api_idempotency_keys"("tenantId", "userId");

CREATE INDEX "api_idempotency_keys_expiresAt_idx"
ON "api_idempotency_keys"("expiresAt");

ALTER TABLE "api_idempotency_keys"
ADD CONSTRAINT "api_idempotency_keys_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "auth_users"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

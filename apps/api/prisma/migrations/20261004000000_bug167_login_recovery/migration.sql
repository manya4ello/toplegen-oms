ALTER TABLE "password_reset_tokens"
  ADD COLUMN "recoveryGrantHash" TEXT,
  ADD COLUMN "recoveryExpiresAt" TIMESTAMP(3),
  ADD COLUMN "recoveryConsumedAt" TIMESTAMP(3),
  ADD COLUMN "recoveryAuthorizationEpoch" INTEGER,
  ADD COLUMN "recoveryTenantId" TEXT;

CREATE UNIQUE INDEX "password_reset_tokens_recoveryGrantHash_key"
  ON "password_reset_tokens"("recoveryGrantHash");

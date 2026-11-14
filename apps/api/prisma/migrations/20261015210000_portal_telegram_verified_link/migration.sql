CREATE TABLE "portal_telegram_bindings" (
 "id" UUID NOT NULL, "tenantId" TEXT NOT NULL, "botId" TEXT NOT NULL, "botUsername" TEXT NOT NULL,
 "tokenFingerprint" TEXT NOT NULL, "secretCipher" TEXT NOT NULL, "secretHash" TEXT NOT NULL,
 "generation" INTEGER NOT NULL DEFAULT 1, "active" BOOLEAN NOT NULL DEFAULT false,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "portal_telegram_bindings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "portal_telegram_bindings_tenantId_key" ON "portal_telegram_bindings"("tenantId");
CREATE UNIQUE INDEX "portal_telegram_bindings_botId_key" ON "portal_telegram_bindings"("botId");
CREATE TABLE "portal_telegram_challenges" (
 "id" UUID NOT NULL, "tenantId" TEXT NOT NULL, "portalUserId" UUID NOT NULL, "membershipId" UUID NOT NULL, "bindingId" UUID NOT NULL,
 "generation" INTEGER NOT NULL, "nonceHash" TEXT NOT NULL, "state" TEXT NOT NULL DEFAULT 'pending',
 "candidateVersion" INTEGER NOT NULL DEFAULT 0, "chatId" TEXT, "userId" TEXT, "displayName" TEXT, "username" TEXT,
 "expiresAt" TIMESTAMP(3) NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "portal_telegram_challenges_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "portal_telegram_challenges_nonceHash_key" ON "portal_telegram_challenges"("nonceHash");
CREATE INDEX "portal_telegram_challenges_tenantId_portalUserId_idx" ON "portal_telegram_challenges"("tenantId", "portalUserId");
ALTER TABLE "portal_user_tenants" ADD COLUMN "telegramBindingId" UUID,
 ADD COLUMN "telegramBindingGeneration" INTEGER, ADD COLUMN "telegramVerifiedAt" TIMESTAMP(3);
-- Existing chat IDs deliberately remain unverified. No business notifications or data erasure.

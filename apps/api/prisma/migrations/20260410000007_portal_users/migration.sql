-- Client portal: external users who represent CRM companies at one or more tenants

CREATE TABLE "portal_users" (
  "id"           UUID         NOT NULL DEFAULT gen_random_uuid(),
  "email"        TEXT         NOT NULL,
  "passwordHash" TEXT,
  "name"         TEXT         NOT NULL,
  "createdAt"    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  "lastLoginAt"  TIMESTAMPTZ,
  CONSTRAINT "portal_users_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "portal_users_email_key" ON "portal_users"("email");

CREATE TABLE "portal_user_tenants" (
  "id"              UUID         NOT NULL DEFAULT gen_random_uuid(),
  "portalUserId"    UUID         NOT NULL,
  "tenantId"        UUID         NOT NULL,
  "companyId"       UUID,
  "companyName"     TEXT         NOT NULL DEFAULT '',
  "canPlaceOrders"  BOOLEAN      NOT NULL DEFAULT false,
  "lang"            TEXT         NOT NULL DEFAULT 'en',
  "telegramChatId"  TEXT,
  "status"          TEXT         NOT NULL DEFAULT 'invited',
  "inviteToken"     TEXT,
  "inviteExpiresAt" TIMESTAMPTZ,
  "joinedAt"        TIMESTAMPTZ,
  "createdAt"       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT "portal_user_tenants_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "portal_user_tenants_portalUserId_fkey"
    FOREIGN KEY ("portalUserId") REFERENCES "portal_users"("id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX "portal_user_tenants_inviteToken_key"  ON "portal_user_tenants"("inviteToken") WHERE "inviteToken" IS NOT NULL;
CREATE UNIQUE INDEX "portal_user_tenants_portalUserId_tenantId_key" ON "portal_user_tenants"("portalUserId", "tenantId");
CREATE INDEX "portal_user_tenants_tenantId_idx"   ON "portal_user_tenants"("tenantId");
CREATE INDEX "portal_user_tenants_companyId_idx"  ON "portal_user_tenants"("companyId");

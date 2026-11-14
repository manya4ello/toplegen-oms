CREATE TABLE "mcp_oauth_clients" (
    "id" UUID NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientName" TEXT NOT NULL,
    "redirectUris" TEXT[],
    "grantTypes" TEXT[] DEFAULT ARRAY['authorization_code', 'refresh_token']::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "mcp_oauth_clients_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "mcp_oauth_authorization_codes" (
    "id" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "mcp_oauth_authorization_codes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "mcp_oauth_grants" (
    "id" UUID NOT NULL,
    "clientId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "accessTokenHash" TEXT NOT NULL,
    "refreshTokenHash" TEXT NOT NULL,
    "tokenPrefix" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "accessExpiresAt" TIMESTAMP(3) NOT NULL,
    "refreshExpiresAt" TIMESTAMP(3) NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "mcp_oauth_grants_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "mcp_oauth_clients_clientId_key" ON "mcp_oauth_clients"("clientId");
CREATE UNIQUE INDEX "mcp_oauth_authorization_codes_codeHash_key" ON "mcp_oauth_authorization_codes"("codeHash");
CREATE INDEX "mcp_oauth_authorization_codes_clientId_expiresAt_idx" ON "mcp_oauth_authorization_codes"("clientId", "expiresAt");
CREATE INDEX "mcp_oauth_authorization_codes_tenantId_userId_idx" ON "mcp_oauth_authorization_codes"("tenantId", "userId");
CREATE UNIQUE INDEX "mcp_oauth_grants_accessTokenHash_key" ON "mcp_oauth_grants"("accessTokenHash");
CREATE UNIQUE INDEX "mcp_oauth_grants_refreshTokenHash_key" ON "mcp_oauth_grants"("refreshTokenHash");
CREATE INDEX "mcp_oauth_grants_tenantId_userId_idx" ON "mcp_oauth_grants"("tenantId", "userId");
CREATE INDEX "mcp_oauth_grants_clientId_idx" ON "mcp_oauth_grants"("clientId");
CREATE INDEX "mcp_oauth_grants_accessExpiresAt_idx" ON "mcp_oauth_grants"("accessExpiresAt");
CREATE INDEX "mcp_oauth_grants_refreshExpiresAt_idx" ON "mcp_oauth_grants"("refreshExpiresAt");
CREATE INDEX "mcp_oauth_grants_revokedAt_idx" ON "mcp_oauth_grants"("revokedAt");

ALTER TABLE "mcp_oauth_authorization_codes" ADD CONSTRAINT "mcp_oauth_authorization_codes_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "mcp_oauth_clients"("clientId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "mcp_oauth_authorization_codes" ADD CONSTRAINT "mcp_oauth_authorization_codes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "auth_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "mcp_oauth_grants" ADD CONSTRAINT "mcp_oauth_grants_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "mcp_oauth_clients"("clientId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "mcp_oauth_grants" ADD CONSTRAINT "mcp_oauth_grants_userId_fkey" FOREIGN KEY ("userId") REFERENCES "auth_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

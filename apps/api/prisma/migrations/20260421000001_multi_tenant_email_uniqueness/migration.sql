-- Drop global unique constraints on login and email
DROP INDEX IF EXISTS "auth_users_login_key";
DROP INDEX IF EXISTS "auth_users_email_key";

-- Add tenant-scoped unique constraints
CREATE UNIQUE INDEX "auth_users_tenantId_login_key" ON "auth_users"("tenantId", "login");
CREATE UNIQUE INDEX "auth_users_tenantId_email_key" ON "auth_users"("tenantId", "email");

-- Add tenantId to system_settings
ALTER TABLE "system_settings" ADD COLUMN "tenantId" TEXT NOT NULL DEFAULT 'default';
CREATE INDEX "system_settings_tenantId_idx" ON "system_settings"("tenantId");

-- Add tenantId to auth_roles
ALTER TABLE "auth_roles" ADD COLUMN "tenantId" TEXT NOT NULL DEFAULT 'default';
CREATE INDEX "auth_roles_tenantId_idx" ON "auth_roles"("tenantId");

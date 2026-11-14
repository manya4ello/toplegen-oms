-- Migrate system_settings from single-column PK (key) to composite PK (tenantId, key)
-- so each tenant has its own settings namespace.

ALTER TABLE "system_settings" DROP CONSTRAINT "system_settings_pkey";
ALTER TABLE "system_settings" ADD PRIMARY KEY ("tenantId", "key");
DROP INDEX IF EXISTS "system_settings_tenantId_idx";

-- Add isTestTenant flag to tenants table
-- Used to mark test tenants that can be deleted via the test cleanup API.
-- Real tenants always have this as false (the default).
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "isTestTenant" BOOLEAN NOT NULL DEFAULT false;

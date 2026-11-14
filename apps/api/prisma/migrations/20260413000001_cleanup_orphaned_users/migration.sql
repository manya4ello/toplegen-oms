-- BUG-008: Remove auth_users whose tenantId references a non-existent tenant.
-- Bootstrap users (tenantId = 'default') are preserved.
-- E2E test cleanup: 36 orphaned users from 5 deleted test tenants.
DELETE FROM "auth_users"
WHERE "tenantId" != 'default'
  -- Legacy installations stored both identifiers as text; clean installs use
  -- the UUID type declared by the tenants migration. Compare through text so
  -- this data cleanup is valid for both histories.
  AND "tenantId" NOT IN (SELECT "id"::text FROM "tenants");

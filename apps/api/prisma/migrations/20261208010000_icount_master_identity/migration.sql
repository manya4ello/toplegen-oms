-- An existing collision aborts both index builds. Data reconciliation is a separate decision.
BEGIN;
CREATE UNIQUE INDEX crm_companies_icount_identity_key ON crm_companies ("tenantId", "externalId")
  WHERE "externalSource" = 'icount' AND "externalId" IS NOT NULL;
CREATE UNIQUE INDEX catalog_products_icount_identity_key ON catalog_products ("tenantId", "externalId")
  WHERE "externalSource" = 'icount' AND "externalId" IS NOT NULL;
COMMIT;

-- iCount document ids are numbered per iCount company, so two Toplegen
-- organisations can legitimately hold the same doc_id. A key without tenantId
-- let one organisation's document hide another's as "already imported" (#38).
-- Adding tenantId only relaxes the key, so existing rows cannot violate it.
BEGIN;
CREATE UNIQUE INDEX "fiscal_documents_tenantId_provider_externalId_key"
  ON "fiscal_documents"("tenantId", "provider", "externalId");
DROP INDEX "fiscal_documents_provider_externalId_key";
COMMIT;

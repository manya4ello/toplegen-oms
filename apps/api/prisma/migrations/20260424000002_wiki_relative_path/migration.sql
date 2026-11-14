-- BUG-095 / universal wiki import: preserve folder structure

ALTER TABLE "wiki_documents"
  ADD COLUMN "relativePath" TEXT;

-- Backfill: for existing rows use fileName as relativePath (flat structure)
UPDATE "wiki_documents"
  SET "relativePath" = "fileName"
  WHERE "relativePath" IS NULL;

CREATE INDEX "wiki_documents_tenantId_locale_relativePath_idx"
  ON "wiki_documents"("tenantId", "locale", "relativePath");

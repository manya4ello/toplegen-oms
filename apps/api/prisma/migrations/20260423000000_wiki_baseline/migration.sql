-- Historical bridge for Wiki tables that were originally introduced through
-- `prisma db push`. IF NOT EXISTS keeps this migration safe when adopted by a
-- legacy installation where the tables already exist.

BEGIN;

CREATE TABLE IF NOT EXISTS "wiki_collections" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "wiki_collections_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "wiki_documents" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "collectionId" UUID NOT NULL,
    "locale" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "mimeType" TEXT NOT NULL,
    "storageKey" TEXT,
    "textContent" TEXT,
    "uploadedBy" TEXT NOT NULL,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "wiki_documents_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "wiki_collections_tenantId_idx"
  ON "wiki_collections"("tenantId");
CREATE UNIQUE INDEX IF NOT EXISTS "wiki_collections_tenantId_locale_key"
  ON "wiki_collections"("tenantId", "locale");
CREATE INDEX IF NOT EXISTS "wiki_documents_tenantId_locale_idx"
  ON "wiki_documents"("tenantId", "locale");
CREATE INDEX IF NOT EXISTS "wiki_documents_collectionId_idx"
  ON "wiki_documents"("collectionId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'wiki_documents_collectionId_fkey'
  ) THEN
    ALTER TABLE "wiki_documents"
      ADD CONSTRAINT "wiki_documents_collectionId_fkey"
      FOREIGN KEY ("collectionId") REFERENCES "wiki_collections"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

COMMIT;

ALTER TABLE "doc_generated_documents"
ADD COLUMN "sourceRevisionId" TEXT,
ADD COLUMN "sourceRevisionNo" INTEGER,
ADD COLUMN "renderSnapshotJson" JSONB,
ADD COLUMN "pdfContent" BYTEA,
ADD COLUMN "artifactSha256" TEXT,
ADD COLUMN "artifactSize" INTEGER;

CREATE UNIQUE INDEX "doc_generated_documents_tenantId_entityType_entityId_documentType_language_version_key"
ON "doc_generated_documents"(
  "tenantId",
  "entityType",
  "entityId",
  "documentType",
  "language",
  "version"
)
WHERE "pdfContent" IS NOT NULL;

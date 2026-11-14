-- BUG-095: add processing pipeline fields to wiki_documents

ALTER TABLE "wiki_documents"
  ADD COLUMN "storagePath" TEXT,
  ADD COLUMN "processingStatus" TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN "errorMessage" TEXT;

CREATE INDEX "wiki_documents_tenantId_processingStatus_idx"
  ON "wiki_documents"("tenantId", "processingStatus");

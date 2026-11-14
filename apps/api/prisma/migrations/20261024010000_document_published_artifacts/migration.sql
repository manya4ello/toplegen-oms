CREATE UNIQUE INDEX "fiscal_documents_tenant_id_key" ON "fiscal_documents" ("tenantId", "id");
CREATE UNIQUE INDEX "doc_linked_documents_tenant_id_key" ON "doc_linked_documents" ("tenantId", "id");
CREATE TABLE "doc_published_artifacts" (
 "id" UUID PRIMARY KEY, "tenantId" TEXT NOT NULL,
 "sourceKind" TEXT NOT NULL, "sourceId" UUID NOT NULL,
 "fiscalDocumentId" UUID, "linkedDocumentId" UUID, "attachmentId" UUID,
 "attachmentHash" TEXT, "attachmentSize" INTEGER, "sourceFingerprint" TEXT NOT NULL,
 "revision" INTEGER NOT NULL CHECK ("revision" > 0), "operationId" UUID NOT NULL,
 "requestHash" TEXT NOT NULL, "publishedBy" UUID NOT NULL, "publishedAt" TIMESTAMP(3),
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "doc_artifact_source" CHECK (
   ("sourceKind"='fiscal_document' AND "fiscalDocumentId"="sourceId" AND "fiscalDocumentId" IS NOT NULL AND "linkedDocumentId" IS NULL) OR
   ("sourceKind"='linked_document' AND "linkedDocumentId"="sourceId" AND "linkedDocumentId" IS NOT NULL AND "fiscalDocumentId" IS NULL)),
 CONSTRAINT "doc_artifact_bytes" CHECK ("attachmentId" IS NULL OR
   ("attachmentHash" IS NOT NULL AND "attachmentHash" ~ '^[a-f0-9]{64}$' AND "attachmentSize" IS NOT NULL AND "attachmentSize">0 AND "publishedAt" IS NOT NULL)),
 CONSTRAINT "doc_artifact_fiscal_fk" FOREIGN KEY ("tenantId","fiscalDocumentId") REFERENCES "fiscal_documents" ("tenantId","id") ON DELETE CASCADE,
 CONSTRAINT "doc_artifact_linked_fk" FOREIGN KEY ("tenantId","linkedDocumentId") REFERENCES "doc_linked_documents" ("tenantId","id") ON DELETE CASCADE,
 -- Column-scoped nulling keeps the tenant non-null when a native file is deleted.
 CONSTRAINT "doc_artifact_attachment_fk" FOREIGN KEY ("tenantId","attachmentId") REFERENCES "attachments" ("tenantId","id") ON DELETE SET NULL ("attachmentId")
);
CREATE UNIQUE INDEX "doc_published_artifacts_tenantId_sourceKind_sourceId_key" ON "doc_published_artifacts" ("tenantId","sourceKind","sourceId");
CREATE UNIQUE INDEX "doc_published_artifacts_tenantId_operationId_key" ON "doc_published_artifacts" ("tenantId","operationId");
CREATE INDEX "doc_published_artifacts_tenantId_attachmentId_idx" ON "doc_published_artifacts" ("tenantId","attachmentId");

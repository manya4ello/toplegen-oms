ALTER TABLE sales_rfqs ADD COLUMN "piiRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sales_intake_threads ADD COLUMN "piiRevision" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE pii_residual_operations (
  id UUID PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "jobId" UUID NOT NULL,
  "actorUserId" UUID NOT NULL,
  "policyVersion" TEXT NOT NULL,
  "keyHash" TEXT NOT NULL,
  "requestDigest" TEXT NOT NULL,
  "previewDigest" TEXT NOT NULL,
  "selectionJson" JSONB NOT NULL,
  "sourcesJson" JSONB NOT NULL,
  "resultJson" JSONB NOT NULL,
  state TEXT NOT NULL DEFAULT 'preview',
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT pii_residual_operations_state CHECK (state IN ('preview', 'completed_with_exceptions', 'files_pending'))
);
CREATE UNIQUE INDEX pii_residual_operations_tenant_actor_key ON pii_residual_operations ("tenantId", "actorUserId", "keyHash");
CREATE INDEX pii_residual_operations_tenant_job ON pii_residual_operations ("tenantId", "jobId");

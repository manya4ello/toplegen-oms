CREATE TABLE "retention_execution_states" (
  "tenantId" TEXT NOT NULL PRIMARY KEY,
  "policyVersion" TEXT NOT NULL,
  "mode" TEXT NOT NULL DEFAULT 'preview_only',
  "revision" INTEGER NOT NULL DEFAULT 0,
  "approvedRunId" UUID,
  "activatedBy" TEXT,
  "activatedAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "retention_execution_mode" CHECK ("mode" IN ('preview_only', 'active', 'paused')),
  CONSTRAINT "retention_execution_approval" CHECK ("mode" <> 'active' OR ("approvedRunId" IS NOT NULL AND "activatedBy" IS NOT NULL AND "activatedAt" IS NOT NULL))
);
CREATE TABLE "retention_holds" (
  "id" UUID NOT NULL PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "categoryId" TEXT,
  "subjectType" TEXT,
  "subjectId" TEXT,
  "reason" TEXT NOT NULL,
  "ownerUserId" TEXT NOT NULL,
  "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewAt" TIMESTAMP(3) NOT NULL,
  "releasedAt" TIMESTAMP(3),
  "releasedBy" TEXT,
  "releaseReason" TEXT,
  CONSTRAINT "retention_hold_subject_pair" CHECK (("subjectType" IS NULL) = ("subjectId" IS NULL)),
  CONSTRAINT "retention_hold_review_window" CHECK ("reviewAt" > "assignedAt" AND "reviewAt" <= "assignedAt" + INTERVAL '90 days'),
  CONSTRAINT "retention_hold_release" CHECK (("releasedAt" IS NULL AND "releasedBy" IS NULL AND "releaseReason" IS NULL) OR ("releasedAt" IS NOT NULL AND "releasedBy" IS NOT NULL AND "releaseReason" IS NOT NULL))
);
CREATE INDEX "retention_holds_tenantId_releasedAt_id_idx" ON "retention_holds"("tenantId", "releasedAt", "id");
CREATE TABLE "retention_runs" (
  "id" UUID NOT NULL PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "policyVersion" TEXT NOT NULL,
  "policyRevision" INTEGER NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'preview',
  "status" TEXT NOT NULL,
  "summaryJson" JSONB NOT NULL,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "retention_run_kind" CHECK ("kind" IN ('preview', 'sweep')),
  CONSTRAINT "retention_run_status" CHECK ("status" IN ('complete', 'incomplete', 'failed'))
);
CREATE INDEX "retention_runs_tenantId_createdAt_id_idx" ON "retention_runs"("tenantId", "createdAt", "id");

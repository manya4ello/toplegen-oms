CREATE TABLE "inbox_cleanup_runs" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'previewed',
    "filtersJson" JSONB NOT NULL,
    "snapshotWatermark" TIMESTAMP(3) NOT NULL,
    "previewExpiresAt" TIMESTAMP(3) NOT NULL,
    "previewTokenHash" TEXT NOT NULL,
    "eligibleCount" INTEGER NOT NULL DEFAULT 0,
    "excludedCount" INTEGER NOT NULL DEFAULT 0,
    "appliedCount" INTEGER NOT NULL DEFAULT 0,
    "alreadyDoneCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "lastCursor" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "inbox_cleanup_runs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "inbox_cleanup_items" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "runId" UUID NOT NULL,
    "threadId" UUID NOT NULL,
    "captureId" UUID,
    "controlledTaskId" UUID,
    "reasonCode" TEXT NOT NULL,
    "previewStatus" TEXT NOT NULL,
    "exclusionReason" TEXT,
    "previewVersion" TIMESTAMP(3) NOT NULL,
    "priorStateJson" JSONB NOT NULL,
    "resultStateJson" JSONB,
    "applyStatus" TEXT NOT NULL DEFAULT 'pending',
    "errorCode" TEXT,
    "appliedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "inbox_cleanup_items_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "inbox_cleanup_runs_tenantId_id_key" ON "inbox_cleanup_runs"("tenantId", "id");
CREATE INDEX "inbox_cleanup_runs_tenantId_createdAt_idx" ON "inbox_cleanup_runs"("tenantId", "createdAt" DESC);
CREATE INDEX "inbox_cleanup_runs_tenantId_status_previewExpiresAt_idx" ON "inbox_cleanup_runs"("tenantId", "status", "previewExpiresAt");
CREATE UNIQUE INDEX "inbox_cleanup_items_tenantId_runId_threadId_key" ON "inbox_cleanup_items"("tenantId", "runId", "threadId");
CREATE INDEX "inbox_cleanup_items_tenantId_runId_applyStatus_id_idx" ON "inbox_cleanup_items"("tenantId", "runId", "applyStatus", "id");
CREATE INDEX "inbox_cleanup_items_tenantId_threadId_idx" ON "inbox_cleanup_items"("tenantId", "threadId");

ALTER TABLE "inbox_cleanup_items"
ADD CONSTRAINT "inbox_cleanup_items_tenantId_runId_fkey"
FOREIGN KEY ("tenantId", "runId") REFERENCES "inbox_cleanup_runs"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "inbox_cleanup_items"
ADD CONSTRAINT "inbox_cleanup_items_tenantId_threadId_fkey"
FOREIGN KEY ("tenantId", "threadId") REFERENCES "sales_intake_threads"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

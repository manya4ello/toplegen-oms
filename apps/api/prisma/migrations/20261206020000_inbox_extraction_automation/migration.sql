-- Additive only. Existing tenants and messages remain manual-only.
CREATE TABLE "email_extraction_automation_policies" (
  "tenantId" TEXT PRIMARY KEY, "automatic" BOOLEAN NOT NULL DEFAULT false,
  "bulk" BOOLEAN NOT NULL DEFAULT false, "connectorId" TEXT NOT NULL,
  "actorId" UUID NOT NULL, "enabledSince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "dailyTokenLimit" INTEGER NOT NULL DEFAULT 0 CHECK ("dailyTokenLimit" BETWEEN 0 AND 10000000),
  "budgetDay" DATE, "reservedTokens" INTEGER NOT NULL DEFAULT 0 CHECK ("reservedTokens" >= 0)
);
CREATE TABLE "email_extraction_automation_tasks" (
  "id" UUID PRIMARY KEY, "tenantId" TEXT NOT NULL, "threadId" UUID NOT NULL,
  "messageId" UUID NOT NULL, "actorId" UUID NOT NULL, "connectorId" TEXT NOT NULL,
  "mode" TEXT NOT NULL CHECK ("mode" IN ('automatic','bulk')),
  "sourceVersion" TEXT NOT NULL, "bodyHash" VARCHAR(64) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'queued' CHECK ("status" IN
    ('queued','running','completed','existing_job','queue_full','failed','disabled','denied','budget_denied','source_changed','interrupted','cancelled')),
  "reservedTokens" INTEGER NOT NULL DEFAULT 0 CHECK ("reservedTokens" >= 0),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "leaseUntil" TIMESTAMP(3),
  CONSTRAINT "email_extraction_automation_tasks_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "email_extraction_automation_policies"("tenantId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "email_extraction_automation_tasks_tenantId_threadId_fkey"
    FOREIGN KEY ("tenantId","threadId") REFERENCES "sales_intake_threads"("tenantId","id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "email_extraction_automation_tasks_threadId_messageId_fkey"
    FOREIGN KEY ("threadId","messageId") REFERENCES "sales_intake_messages"("threadId","id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "email_extraction_automation_tasks_tenantId_messageId_key"
  ON "email_extraction_automation_tasks"("tenantId","messageId");
CREATE INDEX "email_extraction_automation_tasks_status_createdAt_id_idx"
  ON "email_extraction_automation_tasks"("status","createdAt","id");
CREATE INDEX "email_extraction_automation_tasks_tenantId_status_idx"
  ON "email_extraction_automation_tasks"("tenantId","status");

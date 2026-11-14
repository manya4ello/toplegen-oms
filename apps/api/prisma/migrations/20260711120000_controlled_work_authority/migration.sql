BEGIN;

ALTER TABLE "tasks"
  ALTER COLUMN "assigneeId" DROP NOT NULL,
  ALTER COLUMN "assigneeName" DROP NOT NULL,
  ALTER COLUMN "creatorId" DROP NOT NULL,
  ALTER COLUMN "creatorName" DROP NOT NULL,
  ADD COLUMN "taskSeq" INTEGER,
  ADD COLUMN "controlVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "processKey" TEXT,
  ADD COLUMN "responsibleRoleCode" TEXT,
  ADD COLUMN "executorType" TEXT,
  ADD COLUMN "executorId" TEXT,
  ADD COLUMN "executorName" TEXT,
  ADD COLUMN "nextAction" TEXT,
  ADD COLUMN "waitingPartyType" TEXT,
  ADD COLUMN "waitingPartyId" TEXT,
  ADD COLUMN "waitingPartyName" TEXT,
  ADD COLUMN "waitingReason" TEXT,
  ADD COLUMN "sourceType" TEXT NOT NULL DEFAULT 'legacy',
  ADD COLUMN "sourceId" TEXT,
  ADD COLUMN "sourceLabel" TEXT,
  ADD COLUMN "exceptionReason" TEXT,
  ADD COLUMN "staleAt" TIMESTAMP(3),
  ADD COLUMN "activatedAt" TIMESTAMP(3);

-- Rebuild tenant-local task numbering deterministically. Numeric ordering keeps
-- TASK-1000 after TASK-999, while the stable tie-breakers also repair duplicate
-- or non-standard legacy numbers before the new unique constraints are added.
WITH ranked_tasks AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "tenantId"
      ORDER BY
        CASE
          WHEN "taskNo" ~ '^TASK-[0-9]+$'
            THEN SUBSTRING("taskNo" FROM 6)::BIGINT
          ELSE NULL
        END ASC NULLS LAST,
        "taskNo" ASC,
        "createdAt" ASC,
        "id" ASC
    ) AS "taskSeq"
  FROM "tasks"
)
UPDATE "tasks" AS task
SET
  "taskSeq" = ranked."taskSeq"::INTEGER,
  "taskNo" = 'TASK-' || LPAD(
    ranked."taskSeq"::TEXT,
    GREATEST(3, LENGTH(ranked."taskSeq"::TEXT)),
    '0'
  )
FROM ranked_tasks AS ranked
WHERE task."id" = ranked."id";

ALTER TABLE "tasks"
  ALTER COLUMN "taskSeq" SET NOT NULL;

ALTER TABLE "sys_alerts"
  ADD COLUMN "controlledTaskId" UUID,
  ADD COLUMN "dedupKey" TEXT;

-- Collapse legacy duplicate open signals before enforcing the durable key.
-- The application clears dedupKey when an alert is acknowledged, allowing a
-- future signal for the same entity/category after the cooldown window.
WITH ranked_open_alerts AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "tenantId", "entityType", "entityId", "category"
      ORDER BY "createdAt" ASC, "id" ASC
    ) AS duplicate_rank
  FROM "sys_alerts"
  WHERE "status" = 'open'
)
UPDATE "sys_alerts" AS alert
SET
  "status" = 'acknowledged',
  "acknowledgedAt" = COALESCE(alert."acknowledgedAt", alert."createdAt"::TEXT),
  "acknowledgedBy" = COALESCE(alert."acknowledgedBy", 'migration-dedup')
FROM ranked_open_alerts AS ranked
WHERE alert."id" = ranked."id"
  AND ranked.duplicate_rank > 1;

UPDATE "sys_alerts"
SET "dedupKey" =
  LENGTH("entityType")::TEXT || ':' || "entityType" || '|' ||
  LENGTH("entityId")::TEXT || ':' || "entityId" || '|' ||
  LENGTH("category")::TEXT || ':' || "category"
WHERE "status" = 'open';

ALTER TABLE "handoffs"
  ADD COLUMN "fromRoleCode" TEXT,
  ADD COLUMN "toRoleCode" TEXT,
  ADD COLUMN "controlledTaskId" UUID,
  ADD COLUMN "pendingKey" TEXT,
  ADD COLUMN "dueAt" TIMESTAMP(3),
  ADD COLUMN "reason" TEXT,
  ADD COLUMN "escalationReason" TEXT,
  ADD COLUMN "acceptedByUserId" TEXT,
  ADD COLUMN "acceptedByUserName" TEXT;

UPDATE "handoffs"
SET "dueAt" = "createdAt" + ("slaHours" * INTERVAL '1 hour')
WHERE "dueAt" IS NULL;

-- Preserve one authoritative pending responsibility transition per entity.
WITH ranked_pending_handoffs AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "tenantId", "entityType", "entityId"
      ORDER BY "createdAt" DESC, "id" DESC
    ) AS pending_rank
  FROM "handoffs"
  WHERE "status" = 'pending'
)
UPDATE "handoffs" AS handoff
SET
  "status" = 'canceled',
  "canceledAt" = COALESCE(handoff."canceledAt", CURRENT_TIMESTAMP)
FROM ranked_pending_handoffs AS ranked
WHERE handoff."id" = ranked."id"
  AND ranked.pending_rank > 1;

UPDATE "handoffs"
SET "pendingKey" = 'pending'
WHERE "status" = 'pending';

UPDATE "handoffs" h
SET "controlledTaskId" = h."entityId"::uuid
WHERE h."entityType" = 'task'
  AND h."entityId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  AND EXISTS (
    SELECT 1
    FROM "tasks" t
    WHERE t."id" = h."entityId"::uuid
      AND t."tenantId" = h."tenantId"
  );

CREATE TABLE "task_events" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "taskId" UUID NOT NULL,
  "eventType" TEXT NOT NULL,
  "actorType" TEXT NOT NULL DEFAULT 'human',
  "actorId" TEXT,
  "actorName" TEXT NOT NULL,
  "actorRoleCode" TEXT,
  "detailJson" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "task_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "tasks_tenantId_taskNo_key" ON "tasks"("tenantId", "taskNo");
CREATE UNIQUE INDEX "tasks_tenantId_id_key" ON "tasks"("tenantId", "id");
CREATE UNIQUE INDEX "tasks_tenantId_taskSeq_key" ON "tasks"("tenantId", "taskSeq");
CREATE UNIQUE INDEX "sys_alerts_tenantId_dedupKey_key" ON "sys_alerts"("tenantId", "dedupKey");
CREATE UNIQUE INDEX "handoffs_tenantId_entityType_entityId_pendingKey_key" ON "handoffs"("tenantId", "entityType", "entityId", "pendingKey");
CREATE INDEX "tasks_tenantId_assigneeId_status_idx" ON "tasks"("tenantId", "assigneeId", "status");
CREATE INDEX "tasks_tenantId_creatorId_status_idx" ON "tasks"("tenantId", "creatorId", "status");
CREATE INDEX "tasks_tenantId_executorId_status_idx" ON "tasks"("tenantId", "executorId", "status");
CREATE INDEX "tasks_tenantId_status_dueDate_idx" ON "tasks"("tenantId", "status", "dueDate");
CREATE INDEX "tasks_tenantId_status_dueDate_updatedAt_id_idx" ON "tasks"("tenantId", "status", "dueDate", "updatedAt", "id");
CREATE INDEX "tasks_tenantId_processKey_status_idx" ON "tasks"("tenantId", "processKey", "status");
CREATE INDEX "tasks_tenantId_responsibleRoleCode_status_idx" ON "tasks"("tenantId", "responsibleRoleCode", "status");
CREATE INDEX "tasks_tenantId_waitingPartyType_status_idx" ON "tasks"("tenantId", "waitingPartyType", "status");
CREATE INDEX "tasks_tenantId_staleAt_status_idx" ON "tasks"("tenantId", "staleAt", "status");
CREATE UNIQUE INDEX "tasks_tenantId_sourceType_sourceId_key" ON "tasks"("tenantId", "sourceType", "sourceId");
CREATE INDEX "task_events_tenantId_taskId_createdAt_idx" ON "task_events"("tenantId", "taskId", "createdAt");
CREATE INDEX "task_events_tenantId_eventType_createdAt_idx" ON "task_events"("tenantId", "eventType", "createdAt");
CREATE INDEX "sys_alerts_tenantId_controlledTaskId_status_idx" ON "sys_alerts"("tenantId", "controlledTaskId", "status");
CREATE INDEX "handoffs_tenantId_controlledTaskId_status_idx" ON "handoffs"("tenantId", "controlledTaskId", "status");
CREATE INDEX "handoffs_tenantId_dueAt_status_idx" ON "handoffs"("tenantId", "dueAt", "status");
CREATE INDEX "handoffs_status_dueAt_idx" ON "handoffs"("status", "dueAt");

ALTER TABLE "task_events"
  ADD CONSTRAINT "task_events_tenantId_taskId_fkey"
  FOREIGN KEY ("tenantId", "taskId") REFERENCES "tasks"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "sys_alerts"
  ADD CONSTRAINT "sys_alerts_tenantId_controlledTaskId_fkey"
  FOREIGN KEY ("tenantId", "controlledTaskId") REFERENCES "tasks"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "handoffs"
  ADD CONSTRAINT "handoffs_tenantId_controlledTaskId_fkey"
  FOREIGN KEY ("tenantId", "controlledTaskId") REFERENCES "tasks"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

COMMIT;

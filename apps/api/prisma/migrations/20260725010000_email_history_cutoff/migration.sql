BEGIN;

CREATE TYPE "EmailHistorySyncState" AS ENUM (
  'NOT_REQUESTED',
  'QUEUED',
  'RUNNING',
  'COMPLETED',
  'FAILED'
);

ALTER TABLE "email_connectors"
  ADD COLUMN "inboundCutoffAt" TIMESTAMP(3),
  ADD COLUMN "historySyncState" "EmailHistorySyncState" NOT NULL DEFAULT 'NOT_REQUESTED',
  ADD COLUMN "historyRequestedAt" TIMESTAMP(3),
  ADD COLUMN "historyRequestedByUserId" UUID,
  ADD COLUMN "historyStartedAt" TIMESTAMP(3),
  ADD COLUMN "historyCompletedAt" TIMESTAMP(3),
  ADD COLUMN "historyProcessedCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "historyFailureCode" TEXT;

UPDATE "email_connectors"
SET "inboundCutoffAt" = "createdAt"
WHERE "inboundCutoffAt" IS NULL;

ALTER TABLE "email_connectors"
  ALTER COLUMN "inboundCutoffAt" SET NOT NULL,
  ALTER COLUMN "inboundCutoffAt" SET DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX "email_connectors_history_sync_state_idx"
  ON "email_connectors" ("historySyncState", "updatedAt");

ALTER TABLE "capture_records"
  DROP CONSTRAINT "capture_records_classification_check",
  ADD CONSTRAINT "capture_records_classification_check"
    CHECK (
      "classificationStatus" IN (
        'pending',
        'succeeded',
        'needs_clarification',
        'failed',
        'deferred',
        'not_required'
      )
    ),
  DROP CONSTRAINT "capture_records_disposition_check",
  ADD CONSTRAINT "capture_records_disposition_check"
    CHECK (
      "disposition" IS NULL
      OR "disposition" IN (
        'controlled_new',
        'controlled_existing',
        'clarification_visible',
        'non_actionable',
        'duplicate',
        'denied',
        'unsupported',
        'failed_visible',
        'history_deferred',
        'escaped'
      )
    );

CREATE TEMP TABLE "_email_history_provider_error_cleanup" ON COMMIT DROP AS
SELECT
  capture."id",
  capture."tenantId",
  capture."controlledTaskId",
  capture."disposition" AS "priorDisposition"
FROM "capture_records" AS capture
JOIN "email_connectors" AS connector
  ON connector."tenantId" = capture."tenantId"
 AND capture."sourceChannel" =
   CASE connector."provider"::text
     WHEN 'GOOGLE' THEN 'gmail:' || connector."id"::text
     WHEN 'MICROSOFT' THEN 'microsoft:' || connector."id"::text
     ELSE 'imap:' || connector."id"::text
   END
WHERE capture."sourceType" = 'email'
  AND capture."sourceOccurredAt" < connector."inboundCutoffAt"
  AND capture."classificationStatus" = 'failed'
  AND capture."classificationMethod" = 'inbox-ai-classifier'
  AND capture."ambiguityJson"->>'failureCause' = 'provider_error'
  AND capture."disposition" IN ('clarification_visible', 'failed_visible');

UPDATE "tasks" AS task
SET
  "status" = 'canceled',
  "completedAt" = CURRENT_TIMESTAMP,
  "updatedAt" = CURRENT_TIMESTAMP
FROM "_email_history_provider_error_cleanup" AS cleanup
WHERE cleanup."controlledTaskId" = task."id"
  AND cleanup."tenantId" = task."tenantId"
  AND task."status" IN ('open', 'waiting');

UPDATE "capture_records" AS capture
SET
  "actionability" = 'unknown',
  "classificationStatus" = 'deferred',
  "classificationMethod" = 'inbox-history-cutoff',
  "classificationVersion" = 'v1',
  "ambiguityJson" = jsonb_build_object(
    'failureCause', 'provider_error',
    'historyDeferred', true
  ),
  "disposition" = 'history_deferred',
  "dispositionReason" = 'pre_connection_history_opt_in_required',
  "disposedAt" = CURRENT_TIMESTAMP,
  "version" = capture."version" + 1,
  "updatedAt" = CURRENT_TIMESTAMP
FROM "_email_history_provider_error_cleanup" AS cleanup
WHERE cleanup."id" = capture."id"
  AND cleanup."tenantId" = capture."tenantId";

INSERT INTO "capture_events" (
  "id",
  "tenantId",
  "captureId",
  "eventType",
  "actorType",
  "actorName",
  "priorDisposition",
  "newDisposition",
  "detailJson",
  "occurredAt"
)
SELECT
  gen_random_uuid(),
  cleanup."tenantId",
  cleanup."id",
  'history_deferred',
  'system',
  'Email history cutoff migration',
  cleanup."priorDisposition",
  'history_deferred',
  jsonb_build_object('reason', 'pre_connection_history_opt_in_required'),
  CURRENT_TIMESTAMP
FROM "_email_history_provider_error_cleanup" AS cleanup;

COMMIT;

BEGIN;

-- The initial cutoff migration deferred only provider_error classifications.
-- Production also contained pre-cutoff materialization and empty-input failures;
-- they are the same opt-in historical backlog and must not remain controlled work.
CREATE TEMP TABLE "_email_history_exception_cleanup" ON COMMIT DROP AS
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
  AND (
    capture."sourceOccurredAt" < connector."inboundCutoffAt"
    OR (
      capture."sourceOccurredAt" IS NULL
      AND capture."createdAt" < (
        SELECT MAX(migration."finished_at")
        FROM "_prisma_migrations" AS migration
        WHERE migration."migration_name" = '20260725010000_email_history_cutoff'
          AND migration."finished_at" IS NOT NULL
          AND migration."rolled_back_at" IS NULL
      )
    )
  )
  AND capture."classificationStatus" = 'failed'
  AND capture."disposition" IN ('clarification_visible', 'failed_visible');

UPDATE "tasks" AS task
SET
  "status" = 'canceled',
  "completedAt" = CURRENT_TIMESTAMP,
  "updatedAt" = CURRENT_TIMESTAMP
FROM "_email_history_exception_cleanup" AS cleanup
WHERE cleanup."controlledTaskId" = task."id"
  AND cleanup."tenantId" = task."tenantId"
  AND task."status" IN ('open', 'waiting');

UPDATE "capture_records" AS capture
SET
  "actionability" = 'unknown',
  "classificationStatus" = 'deferred',
  "classificationMethod" = 'inbox-history-cutoff',
  "classificationVersion" = 'v1',
  "ambiguityJson" = COALESCE(capture."ambiguityJson", '{}'::jsonb)
    || jsonb_build_object('historyDeferred', true),
  "disposition" = 'history_deferred',
  "dispositionReason" = 'pre_connection_history_opt_in_required',
  "disposedAt" = CURRENT_TIMESTAMP,
  "version" = capture."version" + 1,
  "updatedAt" = CURRENT_TIMESTAMP
FROM "_email_history_exception_cleanup" AS cleanup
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
  'Email history cutoff cleanup',
  cleanup."priorDisposition",
  'history_deferred',
  jsonb_build_object('reason', 'pre_connection_history_opt_in_required'),
  CURRENT_TIMESTAMP
FROM "_email_history_exception_cleanup" AS cleanup;

COMMIT;

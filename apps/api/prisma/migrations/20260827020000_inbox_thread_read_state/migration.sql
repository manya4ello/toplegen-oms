-- Provider timestamps can be older than a user's read receipt when delayed
-- sync persists mail later. Durable server arrival drives unread lifecycle.
ALTER TABLE "sales_intake_messages"
ADD COLUMN "persistedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX "sales_intake_messages_threadId_persistedAt_idx"
ON "sales_intake_messages"("threadId", "persistedAt");

CREATE TABLE "inbox_thread_reads" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "threadId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inbox_thread_reads_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "inbox_thread_reads_tenantId_threadId_userId_key"
ON "inbox_thread_reads"("tenantId", "threadId", "userId");

CREATE INDEX "inbox_thread_reads_tenantId_userId_readAt_idx"
ON "inbox_thread_reads"("tenantId", "userId", "readAt");

ALTER TABLE "inbox_thread_reads"
ADD CONSTRAINT "inbox_reads_thread_fkey"
FOREIGN KEY ("tenantId", "threadId") REFERENCES "sales_intake_threads"("tenantId", "id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "inbox_thread_reads"
ADD CONSTRAINT "inbox_reads_user_fkey"
FOREIGN KEY ("tenantId", "userId") REFERENCES "auth_users"("tenantId", "id")
ON DELETE CASCADE ON UPDATE CASCADE;

-- Safe rollout baseline: installing read tracking must not turn every retained
-- historical thread into unread work. Existing active users start with every
-- existing same-tenant thread read at the cutover instant. A later inbound
-- message has a later persistedAt and becomes unread through normal lifecycle
-- comparison. This does not opt historical email into processing or AI.
INSERT INTO "inbox_thread_reads" (
  "id", "tenantId", "threadId", "userId", "readAt", "createdAt", "updatedAt"
)
SELECT
  gen_random_uuid(),
  thread."tenantId",
  thread."id",
  app_user."id",
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "sales_intake_threads" AS thread
JOIN "auth_users" AS app_user
  ON app_user."tenantId" = thread."tenantId"
 AND app_user."isActive" = TRUE
ON CONFLICT ("tenantId", "threadId", "userId") DO NOTHING;

-- Repair only the exact legacy Inbox classifier-failure backlog. The capture
-- is the durable association between a recovery Task and its exact source
-- thread; unrelated Inbox/manual/system tasks are intentionally excluded.
WITH exact_classifier_failures AS (
  SELECT
    capture."tenantId",
    capture."controlledTaskId" AS "taskId",
    thread."id" AS "threadId",
    COALESCE(NULLIF(BTRIM(thread."senderText"), ''), 'unknown sender') AS sender,
    COALESCE(NULLIF(BTRIM(thread."subject"), ''), 'no subject') AS subject
  FROM "capture_records" AS capture
  JOIN "sales_intake_threads" AS thread
    ON thread."tenantId" = capture."tenantId"
   AND thread."id"::text = capture."primaryEntityId"
  JOIN "tasks" AS task
    ON task."tenantId" = capture."tenantId"
   AND task."id" = capture."controlledTaskId"
  WHERE capture."sourceType" = 'email'
    AND capture."classificationStatus" = 'failed'
    AND capture."classificationMethod" = 'inbox-ai-classifier'
    AND capture."primaryEntityType" = 'inbox_thread'
    AND capture."controlledTaskId" IS NOT NULL
    AND task."processKey" = 'inbox'
    AND task."title" = 'Inbox classification requires review'
    AND task."nextAction" = 'Classify the inbox item manually and confirm its next operational step'
)
UPDATE "tasks" AS task
SET
  "title" = LEFT('Review message from ' || failure.sender || ': ' || failure.subject, 240),
  "nextAction" = 'Open the source thread and choose: no action required, link existing work, or create an RFQ',
  "sourceLabel" = LEFT(failure.sender || ' — ' || failure.subject, 240),
  "updatedAt" = CURRENT_TIMESTAMP
FROM exact_classifier_failures AS failure
WHERE task."tenantId" = failure."tenantId"
  AND task."id" = failure."taskId";

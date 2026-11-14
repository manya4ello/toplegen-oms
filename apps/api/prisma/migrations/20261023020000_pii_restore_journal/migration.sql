ALTER TABLE data_erasure_jobs ADD COLUMN "subjectReceiptJson" jsonb,
  ADD COLUMN "replayJournalAckAt" timestamp(3), ADD COLUMN "payloadClearedAt" timestamp(3);
CREATE TABLE pii_journal_states (
  "tenantId" text PRIMARY KEY, installation text NOT NULL, cursor integer NOT NULL DEFAULT 0,
  "headHash" text NOT NULL, generation integer NOT NULL DEFAULT 1, "historyReady" boolean NOT NULL DEFAULT false, "enrolledAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (cursor >= 0 AND generation > 0 AND "headHash" ~ '^[a-f0-9]{64}$')
);
CREATE TABLE pii_journal_outbox (
  id text PRIMARY KEY, "tenantId" text NOT NULL, "operationId" text NOT NULL, "jobId" uuid NOT NULL,
  instructions jsonb NOT NULL, "intentCursor" integer NOT NULL, "intentHash" text NOT NULL,
  "committedAt" timestamp(3), "exportedAt" timestamp(3),
  CHECK ("intentCursor" > 0 AND "intentHash" ~ '^[a-f0-9]{64}$')
);
CREATE INDEX pii_journal_outbox_tenant_operation ON pii_journal_outbox ("tenantId", "operationId");

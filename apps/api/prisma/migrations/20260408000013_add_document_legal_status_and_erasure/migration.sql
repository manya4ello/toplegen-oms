-- Migration: 20260408000013_add_document_legal_status_and_erasure
-- Adds legal document status tracking to sales_quotations and sales_orders,
-- and creates PII erasure infrastructure tables.

-- ─── Task 1: sales_quotations — add legal document status columns ──────────────

ALTER TABLE "sales_quotations"
  ADD COLUMN "documentStatusLegal"      TEXT NOT NULL DEFAULT 'draft',
  ADD COLUMN "documentIssuedAt"         TIMESTAMPTZ,
  ADD COLUMN "documentSentAt"           TIMESTAMPTZ,
  ADD COLUMN "documentAcceptedAt"       TIMESTAMPTZ,
  ADD COLUMN "documentAcceptedBy"       TEXT,
  ADD COLUMN "documentAcceptanceMethod" TEXT;

CREATE INDEX "sales_quotations_documentStatusLegal_idx"
  ON "sales_quotations" ("documentStatusLegal");

-- ─── Task 1: sales_orders — add legal document status columns ─────────────────

ALTER TABLE "sales_orders"
  ADD COLUMN "documentStatusLegal"      TEXT NOT NULL DEFAULT 'draft',
  ADD COLUMN "documentIssuedAt"         TIMESTAMPTZ,
  ADD COLUMN "documentSentAt"           TIMESTAMPTZ,
  ADD COLUMN "documentAcceptedAt"       TIMESTAMPTZ,
  ADD COLUMN "documentAcceptedBy"       TEXT,
  ADD COLUMN "documentAcceptanceMethod" TEXT;

CREATE INDEX "sales_orders_documentStatusLegal_idx"
  ON "sales_orders" ("documentStatusLegal");

-- ─── Task 2: data_erasure_jobs ────────────────────────────────────────────────

CREATE TABLE "data_erasure_jobs" (
  "id"           UUID        NOT NULL DEFAULT gen_random_uuid(),
  "tenantId"     TEXT        NOT NULL DEFAULT 'default',
  "dsarId"       UUID,
  "targetUserId" UUID,
  "targetEmail"  TEXT        NOT NULL,
  "status"       TEXT        NOT NULL DEFAULT 'pending',
  "erasureScope" TEXT[]      NOT NULL DEFAULT '{}',
  "completedAt"  TIMESTAMPTZ,
  "errorJson"    JSONB,
  "requestedBy"  TEXT        NOT NULL,
  "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"    TIMESTAMPTZ NOT NULL,

  CONSTRAINT "data_erasure_jobs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "data_erasure_jobs_tenantId_idx"
  ON "data_erasure_jobs" ("tenantId");

CREATE INDEX "data_erasure_jobs_status_idx"
  ON "data_erasure_jobs" ("status");

CREATE INDEX "data_erasure_jobs_targetUserId_idx"
  ON "data_erasure_jobs" ("targetUserId");

-- ─── Task 2: pii_anonymization_logs ──────────────────────────────────────────

CREATE TABLE "pii_anonymization_logs" (
  "id"           UUID        NOT NULL DEFAULT gen_random_uuid(),
  "tenantId"     TEXT        NOT NULL DEFAULT 'default',
  "erasureJobId" UUID        NOT NULL,
  "entityTable"  TEXT        NOT NULL,
  "entityId"     TEXT        NOT NULL,
  "fieldsErased" TEXT[]      NOT NULL DEFAULT '{}',
  "anonymizedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT "pii_anonymization_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "pii_anonymization_logs_tenantId_idx"
  ON "pii_anonymization_logs" ("tenantId");

CREATE INDEX "pii_anonymization_logs_erasureJobId_idx"
  ON "pii_anonymization_logs" ("erasureJobId");

CREATE INDEX "pii_anonymization_logs_entityTable_entityId_idx"
  ON "pii_anonymization_logs" ("entityTable", "entityId");

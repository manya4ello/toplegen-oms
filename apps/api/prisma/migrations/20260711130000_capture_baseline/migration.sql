BEGIN;

CREATE UNIQUE INDEX "sales_rfqs_tenantId_sourceThreadId_key" ON "sales_rfqs"("tenantId", "sourceThreadId");
ALTER TABLE "api_idempotency_keys" ADD COLUMN "leaseUntil" TIMESTAMP(3);
ALTER TABLE "portal_api_idempotency_keys" ADD COLUMN "leaseUntil" TIMESTAMP(3);

CREATE TABLE "capture_source_runs" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL,
  "sourceChannel" TEXT,
  "coverageKind" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'available',
  "windowFrom" TIMESTAMP(3) NOT NULL,
  "windowTo" TIMESTAMP(3) NOT NULL,
  "observedCount" INTEGER,
  "materializedCount" INTEGER,
  "watermarkBefore" TEXT,
  "watermarkAfter" TEXT,
  "freshnessAt" TIMESTAMP(3),
  "unavailableReason" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "capture_source_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "capture_source_runs_status_check" CHECK ("status" IN ('available', 'partial', 'unavailable')),
  CONSTRAINT "capture_source_runs_window_check" CHECK ("windowTo" >= "windowFrom"),
  CONSTRAINT "capture_source_runs_counts_check" CHECK (
    ("observedCount" IS NULL OR "observedCount" >= 0) AND
    ("materializedCount" IS NULL OR "materializedCount" >= 0) AND
    ("observedCount" IS NULL OR "materializedCount" IS NULL OR "materializedCount" <= "observedCount")
  )
);

CREATE TABLE "capture_records" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL,
  "sourceChannel" TEXT,
  "dedupNamespace" TEXT NOT NULL,
  "dedupKeyHash" TEXT NOT NULL,
  "requestHash" TEXT,
  "externalRef" TEXT,
  "sourceOccurredAt" TIMESTAMP(3),
  "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "materializedAt" TIMESTAMP(3),
  "clockStartedAt" TIMESTAMP(3),
  "clockBasis" TEXT,
  "sourceRunId" UUID,
  "actionability" TEXT NOT NULL DEFAULT 'unknown',
  "classificationStatus" TEXT NOT NULL DEFAULT 'pending',
  "intentCode" TEXT,
  "classificationMethod" TEXT,
  "classificationVersion" TEXT,
  "confidence" DECIMAL(5,4),
  "ambiguityJson" JSONB,
  "classifiedAt" TIMESTAMP(3),
  "disposition" TEXT,
  "dispositionReason" TEXT,
  "disposedAt" TIMESTAMP(3),
  "primaryEntityType" TEXT,
  "primaryEntityId" TEXT,
  "primaryEntityLabel" TEXT,
  "controlledTaskId" UUID,
  "controlledAt" TIMESTAMP(3),
  "escapedDetectedAt" TIMESTAMP(3),
  "escapedReason" TEXT,
  "version" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "capture_records_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "capture_records_source_check" CHECK ("sourceType" IN ('email', 'messenger', 'mcp', 'portal', 'file', 'phone', 'offline')),
  CONSTRAINT "capture_records_actionability_check" CHECK ("actionability" IN ('unknown', 'actionable', 'non_actionable')),
  CONSTRAINT "capture_records_classification_check" CHECK ("classificationStatus" IN ('pending', 'succeeded', 'needs_clarification', 'failed', 'not_required')),
  CONSTRAINT "capture_records_disposition_check" CHECK ("disposition" IS NULL OR "disposition" IN ('controlled_new', 'controlled_existing', 'clarification_visible', 'non_actionable', 'duplicate', 'denied', 'unsupported', 'failed_visible', 'escaped')),
  CONSTRAINT "capture_records_confidence_check" CHECK ("confidence" IS NULL OR ("confidence" >= 0 AND "confidence" <= 1))
);

CREATE TABLE "capture_events" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "captureId" UUID NOT NULL,
  "eventType" TEXT NOT NULL,
  "actorType" TEXT NOT NULL,
  "actorId" TEXT,
  "actorName" TEXT NOT NULL,
  "actorRoleCode" TEXT,
  "interventionCause" TEXT,
  "priorDisposition" TEXT,
  "newDisposition" TEXT,
  "detailJson" JSONB,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "capture_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "capture_events_actor_type_check" CHECK ("actorType" IN ('human', 'ai', 'system')),
  CONSTRAINT "capture_events_intervention_check" CHECK ("interventionCause" IS NULL OR "interventionCause" IN ('product_failure', 'missing_automation', 'insufficient_permission', 'model_output', 'legitimate_manager_decision', 'external_dependency', 'data_quality', 'unknown'))
);

CREATE TABLE "capture_operational_links" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "captureId" UUID NOT NULL,
  "entityType" TEXT NOT NULL,
  "entityId" TEXT NOT NULL,
  "entityLabel" TEXT,
  "role" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "capture_operational_links_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "capture_operational_links_role_check" CHECK ("role" IN ('source', 'primary', 'related', 'created'))
);

CREATE TABLE "capture_baselines" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "windowFrom" TIMESTAMP(3) NOT NULL,
  "windowTo" TIMESTAMP(3) NOT NULL,
  "scopeJson" JSONB,
  "definitionVersion" TEXT NOT NULL,
  "availability" TEXT NOT NULL DEFAULT 'unavailable',
  "unavailableReason" TEXT,
  "frozenAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdByUserId" TEXT,
  "createdByName" TEXT NOT NULL,
  CONSTRAINT "capture_baselines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "capture_baselines_availability_check" CHECK ("availability" IN ('available', 'partial', 'unavailable')),
  CONSTRAINT "capture_baselines_window_check" CHECK ("windowTo" >= "windowFrom")
);

CREATE TABLE "capture_baseline_metrics" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "baselineId" UUID NOT NULL,
  "metricCode" TEXT NOT NULL,
  "availability" TEXT NOT NULL,
  "value" DECIMAL(24,6),
  "unit" TEXT NOT NULL,
  "numerator" INTEGER,
  "denominator" INTEGER,
  "sampleSize" INTEGER,
  "sourceFreshnessAt" TIMESTAMP(3),
  "unavailableReason" TEXT,
  "definitionVersion" TEXT NOT NULL,
  "calculatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "capture_baseline_metrics_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "capture_baseline_metrics_availability_check" CHECK ("availability" IN ('available', 'partial', 'unavailable')),
  CONSTRAINT "capture_baseline_metrics_nullability_check" CHECK (
    ("availability" = 'unavailable' AND "value" IS NULL AND "unavailableReason" IS NOT NULL) OR
    ("availability" <> 'unavailable' AND "value" IS NOT NULL)
  )
);

CREATE TABLE "capture_metric_evidence" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "metricId" UUID NOT NULL,
  "captureId" UUID NOT NULL,
  "captureEventId" UUID,
  "evidenceKey" TEXT NOT NULL DEFAULT 'capture',
  "inNumerator" BOOLEAN NOT NULL DEFAULT false,
  "inDenominator" BOOLEAN NOT NULL DEFAULT false,
  "contribution" DECIMAL(24,6),
  "exclusionCode" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "capture_metric_evidence_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "capture_source_runs_tenantId_id_key" ON "capture_source_runs"("tenantId", "id");
CREATE INDEX "capture_source_runs_tenantId_sourceType_windowFrom_windowTo_idx" ON "capture_source_runs"("tenantId", "sourceType", "windowFrom", "windowTo");
CREATE INDEX "capture_source_runs_tenantId_status_completedAt_idx" ON "capture_source_runs"("tenantId", "status", "completedAt");
CREATE UNIQUE INDEX "capture_records_tenantId_id_key" ON "capture_records"("tenantId", "id");
CREATE UNIQUE INDEX "capture_records_tenantId_sourceType_dedupNamespace_dedupKeyHash_key" ON "capture_records"("tenantId", "sourceType", "dedupNamespace", "dedupKeyHash");
CREATE INDEX "capture_records_tenantId_observedAt_id_idx" ON "capture_records"("tenantId", "observedAt", "id");
CREATE INDEX "capture_records_tenantId_sourceType_observedAt_idx" ON "capture_records"("tenantId", "sourceType", "observedAt");
CREATE INDEX "capture_records_tenantId_actionability_disposition_observed_idx" ON "capture_records"("tenantId", "actionability", "disposition", "observedAt");
CREATE INDEX "capture_records_tenantId_controlledTaskId_idx" ON "capture_records"("tenantId", "controlledTaskId");
CREATE INDEX "capture_records_tenantId_primaryEntityType_primaryEntityId_idx" ON "capture_records"("tenantId", "primaryEntityType", "primaryEntityId");
CREATE INDEX "capture_records_tenantId_escapedDetectedAt_idx" ON "capture_records"("tenantId", "escapedDetectedAt");
CREATE INDEX "capture_records_tenantId_sourceRunId_idx" ON "capture_records"("tenantId", "sourceRunId");
CREATE INDEX "capture_records_tenantId_materializedAt_observedAt_idx" ON "capture_records"("tenantId", "materializedAt", "observedAt");
CREATE UNIQUE INDEX "capture_events_tenantId_id_key" ON "capture_events"("tenantId", "id");
CREATE INDEX "capture_events_tenantId_captureId_occurredAt_idx" ON "capture_events"("tenantId", "captureId", "occurredAt");
CREATE INDEX "capture_events_tenantId_eventType_occurredAt_idx" ON "capture_events"("tenantId", "eventType", "occurredAt");
CREATE INDEX "capture_events_tenantId_interventionCause_occurredAt_idx" ON "capture_events"("tenantId", "interventionCause", "occurredAt");
CREATE INDEX "capture_events_tenantId_actorRoleCode_occurredAt_idx" ON "capture_events"("tenantId", "actorRoleCode", "occurredAt");
CREATE UNIQUE INDEX "capture_operational_links_tenantId_captureId_entityType_ent_key" ON "capture_operational_links"("tenantId", "captureId", "entityType", "entityId", "role");
CREATE INDEX "capture_operational_links_tenantId_entityType_entityId_idx" ON "capture_operational_links"("tenantId", "entityType", "entityId");
CREATE INDEX "capture_operational_links_tenantId_captureId_createdAt_idx" ON "capture_operational_links"("tenantId", "captureId", "createdAt");
CREATE UNIQUE INDEX "capture_baselines_tenantId_id_key" ON "capture_baselines"("tenantId", "id");
CREATE INDEX "capture_baselines_tenantId_windowFrom_windowTo_idx" ON "capture_baselines"("tenantId", "windowFrom", "windowTo");
CREATE INDEX "capture_baselines_tenantId_availability_frozenAt_idx" ON "capture_baselines"("tenantId", "availability", "frozenAt");
CREATE UNIQUE INDEX "capture_baseline_metrics_tenantId_id_key" ON "capture_baseline_metrics"("tenantId", "id");
CREATE UNIQUE INDEX "capture_baseline_metrics_tenantId_baselineId_metricCode_key" ON "capture_baseline_metrics"("tenantId", "baselineId", "metricCode");
CREATE INDEX "capture_baseline_metrics_tenantId_metricCode_calculatedAt_idx" ON "capture_baseline_metrics"("tenantId", "metricCode", "calculatedAt");
CREATE UNIQUE INDEX "capture_metric_evidence_tenantId_metricId_captureId_evidenc_key" ON "capture_metric_evidence"("tenantId", "metricId", "captureId", "evidenceKey");
CREATE INDEX "capture_metric_evidence_tenantId_metricId_inDenominator_inN_idx" ON "capture_metric_evidence"("tenantId", "metricId", "inDenominator", "inNumerator");
CREATE INDEX "capture_metric_evidence_tenantId_captureId_idx" ON "capture_metric_evidence"("tenantId", "captureId");

ALTER TABLE "capture_records" ADD CONSTRAINT "capture_records_tenantId_sourceRunId_fkey" FOREIGN KEY ("tenantId", "sourceRunId") REFERENCES "capture_source_runs"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "capture_records" ADD CONSTRAINT "capture_records_tenantId_controlledTaskId_fkey" FOREIGN KEY ("tenantId", "controlledTaskId") REFERENCES "tasks"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "capture_events" ADD CONSTRAINT "capture_events_tenantId_captureId_fkey" FOREIGN KEY ("tenantId", "captureId") REFERENCES "capture_records"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "capture_operational_links" ADD CONSTRAINT "capture_operational_links_tenantId_captureId_fkey" FOREIGN KEY ("tenantId", "captureId") REFERENCES "capture_records"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "capture_baseline_metrics" ADD CONSTRAINT "capture_baseline_metrics_tenantId_baselineId_fkey" FOREIGN KEY ("tenantId", "baselineId") REFERENCES "capture_baselines"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "capture_metric_evidence" ADD CONSTRAINT "capture_metric_evidence_tenantId_metricId_fkey" FOREIGN KEY ("tenantId", "metricId") REFERENCES "capture_baseline_metrics"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "capture_metric_evidence" ADD CONSTRAINT "capture_metric_evidence_tenantId_captureId_fkey" FOREIGN KEY ("tenantId", "captureId") REFERENCES "capture_records"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "capture_metric_evidence" ADD CONSTRAINT "capture_metric_evidence_tenantId_captureEventId_fkey" FOREIGN KEY ("tenantId", "captureEventId") REFERENCES "capture_events"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

COMMIT;

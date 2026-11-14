CREATE TABLE "retention_policies" (
  "id"               UUID        NOT NULL DEFAULT gen_random_uuid(),
  "tenantId"         TEXT        NOT NULL DEFAULT 'default',
  "entityType"       TEXT        NOT NULL,
  "retentionDays"    INTEGER     NOT NULL,
  "retentionTrigger" TEXT        NOT NULL,
  "legalBasis"       TEXT        NOT NULL,
  "notes"            TEXT,
  "isActive"         BOOLEAN     NOT NULL DEFAULT true,
  "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"        TIMESTAMPTZ NOT NULL,

  CONSTRAINT "retention_policies_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "retention_policies_tenantId_entityType_key"
  ON "retention_policies"("tenantId", "entityType");

CREATE INDEX "retention_policies_tenantId_idx"
  ON "retention_policies"("tenantId");

CREATE TABLE "vat_rules" (
  "id"          UUID        NOT NULL DEFAULT gen_random_uuid(),
  "tenantId"    TEXT        NOT NULL DEFAULT 'default',
  "countryCode" TEXT        NOT NULL,
  "ruleType"    TEXT        NOT NULL,
  "rate"        DECIMAL(5,4) NOT NULL,
  "label"       TEXT        NOT NULL,
  "isDefault"   BOOLEAN     NOT NULL DEFAULT false,
  "isActive"    BOOLEAN     NOT NULL DEFAULT true,
  "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"   TIMESTAMPTZ NOT NULL,

  CONSTRAINT "vat_rules_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "vat_rules_tenantId_idx"
  ON "vat_rules"("tenantId");

CREATE INDEX "vat_rules_tenantId_countryCode_idx"
  ON "vat_rules"("tenantId", "countryCode");

CREATE TABLE "proc_supplier_qualification_scopes" (
  "id" UUID NOT NULL PRIMARY KEY, "tenantId" TEXT NOT NULL,
  "kind" TEXT NOT NULL CHECK ("kind" IN ('all', 'category', 'product')),
  "value" TEXT NOT NULL, "enabled" BOOLEAN NOT NULL,
  "revision" INTEGER NOT NULL CHECK ("revision" > 0), "updatedAt" TIMESTAMP(3) NOT NULL,
  "actorId" UUID NOT NULL,
  CHECK (("kind" = 'all' AND "value" = '') OR ("kind" <> 'all' AND length("value") > 0))
);
CREATE UNIQUE INDEX "proc_supplier_qualification_scopes_tenantId_id_key" ON "proc_supplier_qualification_scopes" ("tenantId","id");
CREATE UNIQUE INDEX "proc_supplier_qualification_scopes_tenantId_kind_value_key" ON "proc_supplier_qualification_scopes" ("tenantId","kind","value");

CREATE TABLE "proc_supplier_qualification_decisions" (
  "id" UUID NOT NULL PRIMARY KEY, "tenantId" TEXT NOT NULL, "scopeId" UUID NOT NULL,
  "supplierCompanyId" UUID NOT NULL, "revision" INTEGER NOT NULL CHECK ("revision" > 0),
  "outcome" TEXT NOT NULL CHECK ("outcome" IN ('approved','blocked','exception')),
  "criteria" TEXT NOT NULL, "evidence" TEXT NOT NULL, "reason" TEXT NOT NULL,
  "validFrom" TIMESTAMP(3) NOT NULL, "validUntil" TIMESTAMP(3), "reviewDueAt" TIMESTAMP(3),
  "actorId" UUID NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("validUntil" IS NULL OR "validUntil" > "validFrom"),
  CHECK ("outcome" <> 'exception' OR "validUntil" IS NOT NULL),
  CONSTRAINT "proc_supplier_qualification_decisions_tenantId_scopeId_fkey" FOREIGN KEY ("tenantId","scopeId")
    REFERENCES "proc_supplier_qualification_scopes" ("tenantId","id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "proc_qualification_supplier_fkey" FOREIGN KEY ("tenantId","supplierCompanyId")
    REFERENCES "crm_companies" ("tenantId","id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "proc_qualification_revision_key" ON "proc_supplier_qualification_decisions" ("tenantId","scopeId","supplierCompanyId","revision");
CREATE INDEX "proc_qualification_supplier_created_idx" ON "proc_supplier_qualification_decisions" ("tenantId","supplierCompanyId","createdAt");

CREATE TABLE "proc_supplier_qualification_checks" (
  "id" UUID NOT NULL PRIMARY KEY, "tenantId" TEXT NOT NULL, "subjectId" UUID NOT NULL,
  "action" TEXT NOT NULL, "supplierCompanyId" UUID, "actorId" UUID NOT NULL,
  "evidenceJson" JSONB NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "proc_qualification_subject_created_idx" ON "proc_supplier_qualification_checks" ("tenantId","subjectId","createdAt");
CREATE INDEX "proc_qualification_check_supplier_idx" ON "proc_supplier_qualification_checks" ("tenantId","supplierCompanyId","createdAt");

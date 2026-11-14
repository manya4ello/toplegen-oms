-- Migration: add_legal_compliance
-- Created: 2026-04-08

-- ─── New tables ───────────────────────────────────────────────────────────────

CREATE TABLE "legal_document_versions" (
  "id"          UUID        NOT NULL DEFAULT gen_random_uuid(),
  "docType"     TEXT        NOT NULL,
  "version"     TEXT        NOT NULL,
  "contentHash" TEXT        NOT NULL,
  "effectiveAt" TIMESTAMPTZ NOT NULL,
  "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT "legal_document_versions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "legal_document_versions_docType_version_key"
  ON "legal_document_versions"("docType", "version");

CREATE INDEX "legal_document_versions_docType_idx"
  ON "legal_document_versions"("docType");

CREATE INDEX "legal_document_versions_effectiveAt_idx"
  ON "legal_document_versions"("effectiveAt" DESC);

-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE "legal_acceptances" (
  "id"        UUID        NOT NULL DEFAULT gen_random_uuid(),
  "versionId" UUID        NOT NULL,
  "tenantId"  TEXT        NOT NULL DEFAULT 'default',
  "userId"    UUID        NOT NULL,
  "ip"        TEXT        NOT NULL,
  "userAgent" TEXT        NOT NULL,
  "acceptedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT "legal_acceptances_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "legal_acceptances_versionId_fkey"
    FOREIGN KEY ("versionId") REFERENCES "legal_document_versions"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "legal_acceptances_tenantId_idx"  ON "legal_acceptances"("tenantId");
CREATE INDEX "legal_acceptances_userId_idx"     ON "legal_acceptances"("userId");
CREATE INDEX "legal_acceptances_versionId_idx"  ON "legal_acceptances"("versionId");

-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE "data_subject_requests" (
  "id"           UUID        NOT NULL DEFAULT gen_random_uuid(),
  "tenantId"     TEXT        NOT NULL DEFAULT 'default',
  "requestType"  TEXT        NOT NULL,
  "subjectEmail" TEXT        NOT NULL,
  "subjectName"  TEXT,
  "status"       TEXT        NOT NULL DEFAULT 'pending',
  "requestedAt"  TIMESTAMPTZ NOT NULL DEFAULT now(),
  "dueAt"        TIMESTAMPTZ,
  "completedAt"  TIMESTAMPTZ,
  "assignedTo"   TEXT,
  "notesJson"    JSONB,
  "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"    TIMESTAMPTZ NOT NULL,

  CONSTRAINT "data_subject_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "data_subject_requests_tenantId_idx"   ON "data_subject_requests"("tenantId");
CREATE INDEX "data_subject_requests_status_idx"     ON "data_subject_requests"("status");
CREATE INDEX "data_subject_requests_requestedAt_idx" ON "data_subject_requests"("requestedAt" DESC);

-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE "security_incidents" (
  "id"                         UUID        NOT NULL DEFAULT gen_random_uuid(),
  "tenantId"                   TEXT        NOT NULL DEFAULT 'default',
  "title"                      TEXT        NOT NULL,
  "severity"                   TEXT        NOT NULL,
  "status"                     TEXT        NOT NULL DEFAULT 'open',
  "detectedAt"                 TIMESTAMPTZ NOT NULL,
  "containedAt"                TIMESTAMPTZ,
  "resolvedAt"                 TIMESTAMPTZ,
  "regulatorNotificationDueAt" TIMESTAMPTZ,
  "gdpr72hDeadlineAt"          TIMESTAMPTZ,
  "isIsraeliSevereIncident"    BOOLEAN     NOT NULL DEFAULT false,
  "affectedDataTypes"          TEXT[]      NOT NULL DEFAULT '{}',
  "affectedTenants"            TEXT[]      NOT NULL DEFAULT '{}',
  "notesJson"                  JSONB,
  "createdAt"                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"                  TIMESTAMPTZ NOT NULL,

  CONSTRAINT "security_incidents_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "security_incidents_tenantId_idx"   ON "security_incidents"("tenantId");
CREATE INDEX "security_incidents_severity_idx"   ON "security_incidents"("severity");
CREATE INDEX "security_incidents_status_idx"     ON "security_incidents"("status");
CREATE INDEX "security_incidents_detectedAt_idx" ON "security_incidents"("detectedAt" DESC);

-- ─── Alter existing tables ────────────────────────────────────────────────────

-- crm_companies: 5 new columns
ALTER TABLE "crm_companies"
  ADD COLUMN "incorporationCountry"     TEXT,
  ADD COLUMN "vatId"                    TEXT,
  ADD COLUMN "sanctionsRiskLevel"       TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN "sanctionsScreeningStatus" TEXT NOT NULL DEFAULT 'not_screened',
  ADD COLUMN "sanctionsScreenedAt"      TIMESTAMPTZ;

CREATE INDEX "crm_companies_sanctionsScreeningStatus_idx"
  ON "crm_companies"("sanctionsScreeningStatus");

-- crm_contacts: 2 new columns
ALTER TABLE "crm_contacts"
  ADD COLUMN "privacyNoticeLocale" TEXT,
  ADD COLUMN "lawfulContactBasis"  TEXT;

-- tenants: 4 new columns
ALTER TABLE "tenants"
  ADD COLUMN "governingLaw"    TEXT,
  ADD COLUMN "dpaRequired"     BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "euCustomer"      BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "californiaRisk"  BOOLEAN NOT NULL DEFAULT false;

-- doc_generated_documents: legal snapshot column
ALTER TABLE "doc_generated_documents"
  ADD COLUMN "legalSnapshotJson" JSONB;

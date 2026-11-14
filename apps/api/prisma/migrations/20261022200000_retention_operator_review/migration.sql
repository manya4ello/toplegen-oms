ALTER TABLE "auth_users" ADD COLUMN "disabledAt" TIMESTAMP(3);
CREATE TABLE "retention_review_evidence" (
 "id" UUID NOT NULL, "tenantId" TEXT NOT NULL, "source" TEXT NOT NULL, "subjectId" UUID NOT NULL,
 "sourceFingerprint" TEXT NOT NULL, "eventAt" TIMESTAMP(3) NOT NULL, "obligationsEndedAt" TIMESTAMP(3) NOT NULL,
 "reason" TEXT NOT NULL, "reviewedBy" UUID NOT NULL, "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "revision" INTEGER NOT NULL DEFAULT 1, "historyJson" JSONB NOT NULL,
 CONSTRAINT "retention_review_evidence_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "retention_review_evidence_tenantId_source_subjectId_key" ON "retention_review_evidence"("tenantId","source","subjectId");
CREATE INDEX "retention_review_evidence_tenantId_source_subjectId_idx" ON "retention_review_evidence"("tenantId","source","subjectId");

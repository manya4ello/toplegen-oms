-- Additive email-only supplier-response workflow. Existing offer rows remain
-- valid because all authoritative links added to legacy tables are nullable.

ALTER TABLE "proc_supplier_offer_lines" ADD COLUMN "quotedQty" DECIMAL(18,6),
ADD COLUMN "sourceRevisionLineId" UUID,
ADD COLUMN "supplierNote" TEXT,
ADD COLUMN "supplierProductCode" TEXT,
ADD COLUMN "uom" TEXT;

ALTER TABLE "proc_supplier_offers" ADD COLUMN "incoterm" TEXT,
ADD COLUMN "paymentTerms" TEXT,
ADD COLUMN "reviewedAt" TIMESTAMP(3),
ADD COLUMN "reviewedByUserId" UUID,
ADD COLUMN "reviewedRevisionId" UUID,
ADD COLUMN "supplierInquiryId" UUID,
ADD COLUMN "supplierReference" TEXT;

CREATE TABLE "proc_supplier_response_operations" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "actorUserId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "subjectId" UUID NOT NULL,
    "operationKeyHash" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "responseJson" JSONB,
    "leaseUntil" TIMESTAMP(3),
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proc_supplier_response_operations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "proc_supplier_responses" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "supplierInquiryId" UUID NOT NULL,
    "sourceThreadId" UUID NOT NULL,
    "sourceMessageId" UUID NOT NULL,
    "subjectSnapshot" TEXT,
    "senderSnapshot" TEXT NOT NULL,
    "bodyTextSnapshot" TEXT NOT NULL,
    "receivedAtSnapshot" TIMESTAMP(3) NOT NULL,
    "providerMessageIdSnapshot" TEXT,
    "contentHash" TEXT NOT NULL,
    "parseStatus" TEXT NOT NULL DEFAULT 'pending',
    "parseModel" TEXT,
    "parsePromptVersion" TEXT,
    "parseInputJson" JSONB,
    "parseRawOutput" TEXT,
    "parseResultJson" JSONB,
    "parseFailure" TEXT,
    "createdByUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proc_supplier_responses_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "proc_supplier_response_revisions" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "responseId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "supersedesRevisionId" UUID,
    "supplierReference" TEXT,
    "currencyCode" TEXT,
    "validUntil" TIMESTAMP(3),
    "leadTimeDays" INTEGER,
    "paymentTerms" TEXT,
    "incoterm" TEXT,
    "notes" TEXT,
    "createdByUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proc_supplier_response_revisions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "proc_supplier_response_revision_lines" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "revisionId" UUID NOT NULL,
    "inquiryLineId" UUID,
    "lineNo" INTEGER NOT NULL,
    "disposition" TEXT NOT NULL,
    "descriptionSnapshot" TEXT NOT NULL,
    "supplierProductCode" TEXT,
    "quotedQty" DECIMAL(18,6),
    "uom" TEXT,
    "unitPrice" DECIMAL(18,6),
    "currencyCode" TEXT,
    "leadTimeDays" INTEGER,
    "moq" DECIMAL(18,6),
    "qtyMultiple" DECIMAL(18,6),
    "validUntil" TIMESTAMP(3),
    "alternativeProductId" UUID,
    "supplierNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proc_supplier_response_revision_lines_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "proc_supplier_response_operations_tenantId_status_leaseUnti_idx" ON "proc_supplier_response_operations"("tenantId", "status", "leaseUntil");
CREATE INDEX "proc_supplier_response_operations_tenantId_kind_subjectId_idx" ON "proc_supplier_response_operations"("tenantId", "kind", "subjectId");
CREATE UNIQUE INDEX "proc_supplier_response_operations_tenantId_actorUserId_kind_key" ON "proc_supplier_response_operations"("tenantId", "actorUserId", "kind", "subjectId", "operationKeyHash");

CREATE INDEX "proc_supplier_responses_tenantId_supplierInquiryId_idx" ON "proc_supplier_responses"("tenantId", "supplierInquiryId");
CREATE INDEX "proc_supplier_responses_tenantId_sourceThreadId_idx" ON "proc_supplier_responses"("tenantId", "sourceThreadId");
CREATE INDEX "proc_supplier_responses_tenantId_parseStatus_idx" ON "proc_supplier_responses"("tenantId", "parseStatus");
CREATE UNIQUE INDEX "proc_supplier_responses_tenantId_sourceMessageId_key" ON "proc_supplier_responses"("tenantId", "sourceMessageId");

CREATE UNIQUE INDEX "proc_supplier_response_revisions_supersedesRevisionId_key" ON "proc_supplier_response_revisions"("supersedesRevisionId");
CREATE INDEX "proc_supplier_response_revisions_tenantId_responseId_idx" ON "proc_supplier_response_revisions"("tenantId", "responseId");
CREATE INDEX "proc_supplier_response_revisions_tenantId_status_idx" ON "proc_supplier_response_revisions"("tenantId", "status");
CREATE UNIQUE INDEX "proc_supplier_response_revisions_responseId_version_key" ON "proc_supplier_response_revisions"("responseId", "version");

CREATE INDEX "proc_supplier_response_revision_lines_tenantId_revisionId_idx" ON "proc_supplier_response_revision_lines"("tenantId", "revisionId");
CREATE INDEX "proc_supplier_response_revision_lines_inquiryLineId_idx" ON "proc_supplier_response_revision_lines"("inquiryLineId");
CREATE INDEX "proc_supplier_response_revision_lines_alternativeProductId_idx" ON "proc_supplier_response_revision_lines"("alternativeProductId");
CREATE UNIQUE INDEX "proc_supplier_response_revision_lines_revisionId_lineNo_key" ON "proc_supplier_response_revision_lines"("revisionId", "lineNo");
CREATE UNIQUE INDEX "proc_supplier_response_revision_lines_revisionId_inquiryLin_key" ON "proc_supplier_response_revision_lines"("revisionId", "inquiryLineId");

CREATE UNIQUE INDEX "proc_supplier_offer_lines_sourceRevisionLineId_key" ON "proc_supplier_offer_lines"("sourceRevisionLineId");
CREATE UNIQUE INDEX "proc_supplier_offers_reviewedRevisionId_key" ON "proc_supplier_offers"("reviewedRevisionId");
CREATE INDEX "proc_supplier_offers_tenantId_supplierInquiryId_status_idx" ON "proc_supplier_offers"("tenantId", "supplierInquiryId", "status");

ALTER TABLE "proc_supplier_responses" ADD CONSTRAINT "proc_supplier_responses_supplierInquiryId_fkey" FOREIGN KEY ("supplierInquiryId") REFERENCES "proc_supplier_inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "proc_supplier_responses" ADD CONSTRAINT "proc_supplier_responses_sourceThreadId_fkey" FOREIGN KEY ("sourceThreadId") REFERENCES "sales_intake_threads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "proc_supplier_responses" ADD CONSTRAINT "proc_supplier_responses_sourceMessageId_fkey" FOREIGN KEY ("sourceMessageId") REFERENCES "sales_intake_messages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_supplier_response_revisions" ADD CONSTRAINT "proc_supplier_response_revisions_responseId_fkey" FOREIGN KEY ("responseId") REFERENCES "proc_supplier_responses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "proc_supplier_response_revisions" ADD CONSTRAINT "proc_supplier_response_revisions_supersedesRevisionId_fkey" FOREIGN KEY ("supersedesRevisionId") REFERENCES "proc_supplier_response_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_supplier_response_revision_lines" ADD CONSTRAINT "proc_supplier_response_revision_lines_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "proc_supplier_response_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "proc_supplier_response_revision_lines" ADD CONSTRAINT "proc_supplier_response_revision_lines_inquiryLineId_fkey" FOREIGN KEY ("inquiryLineId") REFERENCES "proc_supplier_inquiry_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "proc_supplier_response_revision_lines" ADD CONSTRAINT "proc_supplier_response_revision_lines_alternativeProductId_fkey" FOREIGN KEY ("alternativeProductId") REFERENCES "catalog_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_supplier_offers" ADD CONSTRAINT "proc_supplier_offers_supplierInquiryId_fkey" FOREIGN KEY ("supplierInquiryId") REFERENCES "proc_supplier_inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "proc_supplier_offers" ADD CONSTRAINT "proc_supplier_offers_reviewedRevisionId_fkey" FOREIGN KEY ("reviewedRevisionId") REFERENCES "proc_supplier_response_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "proc_supplier_offer_lines" ADD CONSTRAINT "proc_supplier_offer_lines_sourceRevisionLineId_fkey" FOREIGN KEY ("sourceRevisionLineId") REFERENCES "proc_supplier_response_revision_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

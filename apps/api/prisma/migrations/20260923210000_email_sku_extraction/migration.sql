CREATE TABLE "email_extraction_jobs" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "threadId" UUID NOT NULL,
    "messageId" UUID NOT NULL,
    "requestedByUserId" UUID NOT NULL,
    "sourceContentHash" VARCHAR(64) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'processing',
    "providerCode" TEXT,
    "model" TEXT,
    "promptVersion" VARCHAR(40) NOT NULL,
    "inputCharCount" INTEGER NOT NULL,
    "inputTruncated" BOOLEAN NOT NULL DEFAULT false,
    "inputTokenCount" INTEGER,
    "outputTokenCount" INTEGER,
    "providerResponseId" TEXT,
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "email_extraction_jobs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "email_extraction_jobs_status_check"
        CHECK ("status" IN ('processing', 'completed', 'failed')),
    CONSTRAINT "email_extraction_jobs_input_chars_check"
        CHECK ("inputCharCount" >= 0),
    CONSTRAINT "email_extraction_jobs_input_tokens_check"
        CHECK ("inputTokenCount" IS NULL OR "inputTokenCount" >= 0),
    CONSTRAINT "email_extraction_jobs_output_tokens_check"
        CHECK ("outputTokenCount" IS NULL OR "outputTokenCount" >= 0),
    CONSTRAINT "email_extraction_jobs_tenantId_id_key"
        UNIQUE ("tenantId", "id"),
    CONSTRAINT "email_extraction_jobs_tenant_message_key"
        UNIQUE ("tenantId", "messageId"),
    CONSTRAINT "email_extraction_jobs_tenantId_threadId_fkey"
        FOREIGN KEY ("tenantId", "threadId")
        REFERENCES "sales_intake_threads" ("tenantId", "id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "email_extraction_jobs_threadId_messageId_fkey"
        FOREIGN KEY ("threadId", "messageId")
        REFERENCES "sales_intake_messages" ("threadId", "id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "email_extraction_jobs_tenantId_status_createdAt_idx"
    ON "email_extraction_jobs" ("tenantId", "status", "createdAt");

CREATE TABLE "email_extracted_items" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "jobId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "rawText" VARCHAR(500) NOT NULL,
    "sku" VARCHAR(160),
    "mpn" VARCHAR(160),
    "brand" VARCHAR(160),
    "description" VARCHAR(1000),
    "quantity" DECIMAL(18,4),
    "unit" VARCHAR(40),
    "unitPrice" DECIMAL(18,6),
    "currencyCode" VARCHAR(3),
    "confidence" DECIMAL(5,4) NOT NULL,
    "matchStatus" TEXT NOT NULL,
    "matchedProductId" UUID,
    "matchCandidatesJson" JSONB NOT NULL DEFAULT '{"candidates": [], "truncated": false}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_extracted_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "email_extracted_items_tenantId_jobId_fkey"
        FOREIGN KEY ("tenantId", "jobId")
        REFERENCES "email_extraction_jobs" ("tenantId", "id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "email_extracted_items_match_status_check"
        CHECK ("matchStatus" IN ('matched', 'ambiguous', 'not_found')),
    CONSTRAINT "email_extracted_items_confidence_check"
        CHECK ("confidence" >= 0 AND "confidence" <= 1),
    CONSTRAINT "email_extracted_items_quantity_check"
        CHECK ("quantity" IS NULL OR "quantity" >= 0),
    CONSTRAINT "email_extracted_items_unit_price_check"
        CHECK ("unitPrice" IS NULL OR "unitPrice" >= 0),
    CONSTRAINT "email_extracted_items_tenantId_jobId_ordinal_key"
        UNIQUE ("tenantId", "jobId", "ordinal")
);

CREATE INDEX "email_extracted_items_tenantId_matchedProductId_idx"
    ON "email_extracted_items" ("tenantId", "matchedProductId");

-- Reconcile schema changes that historically reached Delta installations via
-- `prisma db push` but never received deployable migrations. Existence guards
-- make the release safe for both clean databases and those legacy installs.

BEGIN;

-- DropForeignKey
ALTER TABLE "brand_tier_discounts" DROP CONSTRAINT IF EXISTS "brand_tier_discounts_tierId_fkey";

-- DropForeignKey
ALTER TABLE "portal_user_tenants" DROP CONSTRAINT IF EXISTS "portal_user_tenants_portalUserId_fkey";

-- DropForeignKey
ALTER TABLE "pricing_tiers" DROP CONSTRAINT IF EXISTS "pricing_tiers_contourId_fkey";

-- DropForeignKey
ALTER TABLE "sales_rfqs" DROP CONSTRAINT IF EXISTS "sales_rfqs_requesterCompanyId_fkey";

-- DropIndex
DROP INDEX IF EXISTS "crm_companies_managerUserId_idx";

-- DropIndex
DROP INDEX IF EXISTS "doc_document_templates_documentType_language_key";

-- AlterTable
ALTER TABLE "ai_interaction_logs" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "api_idempotency_keys" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "api_tokens" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "auth_login_attempts" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "brand_tier_discounts" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "catalog_products" ALTER COLUMN "lifecycleStatus" SET DEFAULT 'candidate';

-- AlterTable
ALTER TABLE "contract_prices" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "crm_activity_attachments" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "crm_companies" ADD COLUMN IF NOT EXISTS     "creditLimit" DECIMAL(65,30),
ADD COLUMN IF NOT EXISTS     "creditLimitCurrency" TEXT,
ADD COLUMN IF NOT EXISTS     "defaultIncoterm" TEXT,
ADD COLUMN IF NOT EXISTS     "defaultPaymentTerms" TEXT,
ALTER COLUMN "sanctionsScreenedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "crm_company_channels" ALTER COLUMN "capabilities" DROP DEFAULT;

-- AlterTable
ALTER TABLE "data_erasure_jobs" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "completedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "data_subject_requests" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "requestedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "dueAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "completedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "email_connections" ALTER COLUMN "userId" DROP DEFAULT;

-- AlterTable
ALTER TABLE "internal_staff" ALTER COLUMN "invite_expires_at" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "legal_acceptances" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "acceptedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "legal_document_versions" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "effectiveAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "messenger_connections" ALTER COLUMN "tenantId" DROP DEFAULT;

-- AlterTable
ALTER TABLE "pii_anonymization_logs" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "anonymizedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "portal_api_idempotency_keys" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "portal_api_tokens" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "portal_user_tenants" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "inviteExpiresAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "joinedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "portal_users" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "lastLoginAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "price_calculation_logs" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "pricing_contours" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "pricing_tiers" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "proc_demand_group_items" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "proc_demand_groups" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "proc_supplier_offer_lines" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "retention_policies" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "sales_orders" ADD COLUMN IF NOT EXISTS     "actualMarginPct" DOUBLE PRECISION,
ADD COLUMN IF NOT EXISTS     "lockedPricesJson" JSONB,
ADD COLUMN IF NOT EXISTS     "plannedMarginPct" DOUBLE PRECISION,
ADD COLUMN IF NOT EXISTS     "priceUnlockApprovedBy" TEXT,
ADD COLUMN IF NOT EXISTS     "priceUnlockRequestedBy" TEXT,
ADD COLUMN IF NOT EXISTS     "pricesLockedAt" TIMESTAMP(3),
ALTER COLUMN "documentIssuedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "documentSentAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "documentAcceptedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "sales_quotations" ALTER COLUMN "documentIssuedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "documentSentAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "documentAcceptedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "security_incidents" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "detectedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "containedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "resolvedAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "regulatorNotificationDueAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "gdpr72hDeadlineAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "smtp_imap_connections" ALTER COLUMN "updatedAt" DROP DEFAULT,
ALTER COLUMN "userId" DROP DEFAULT;

-- AlterTable
ALTER TABLE "supplier_margin_floors" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "support_ticket_messages" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "support_tickets" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS     "frozenAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS     "frozenById" TEXT,
ADD COLUMN IF NOT EXISTS     "storageQuotaBytes" BIGINT NOT NULL DEFAULT 5368709120,
ADD COLUMN IF NOT EXISTS     "storageUsedBytes" BIGINT NOT NULL DEFAULT 0,
ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "trialEndsAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "user_saved_views" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "vat_rules" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMP(3);

-- CreateTable
CREATE TABLE IF NOT EXISTS "tenant_lifecycle_logs" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "tenantName" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorType" TEXT NOT NULL,
    "actorEmail" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_lifecycle_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "support_ticket_reads" (
    "ticketId" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "lastReadAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_ticket_reads_pkey" PRIMARY KEY ("ticketId","userId")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "return_requests" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "returnNo" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'requested',
    "customerCompanyName" TEXT NOT NULL,
    "responsibleUser" TEXT NOT NULL,
    "linkedOrderNo" TEXT NOT NULL,
    "linkedOrderId" TEXT NOT NULL,
    "totalAmount" TEXT,
    "currencyCode" TEXT NOT NULL DEFAULT 'ILS',
    "linesJson" JSONB,
    "creditNoteJson" JSONB,
    "timelineJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "return_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "attachments" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "entityLabel" TEXT,
    "fileName" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "mimeType" TEXT NOT NULL DEFAULT 'application/octet-stream',
    "category" TEXT NOT NULL DEFAULT 'other',
    "notes" TEXT,
    "uploadedBy" TEXT NOT NULL,
    "uploadedByUserId" TEXT NOT NULL,
    "storageKey" TEXT,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "tenant_applications" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectReason" TEXT,
    "tenantId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "password_reset_tokens" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "userType" TEXT NOT NULL DEFAULT 'auth_user',
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "tenant_lifecycle_logs_tenantId_idx" ON "tenant_lifecycle_logs"("tenantId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "return_requests_tenantId_idx" ON "return_requests"("tenantId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "return_requests_returnNo_idx" ON "return_requests"("returnNo");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "attachments_tenantId_idx" ON "attachments"("tenantId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "attachments_entityType_entityId_idx" ON "attachments"("entityType", "entityId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "tenant_applications_status_idx" ON "tenant_applications"("status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "tenant_applications_email_idx" ON "tenant_applications"("email");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "password_reset_tokens_token_key" ON "password_reset_tokens"("token");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "password_reset_tokens_token_idx" ON "password_reset_tokens"("token");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "password_reset_tokens_userId_idx" ON "password_reset_tokens"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "data_erasure_jobs_dsarId_idx" ON "data_erasure_jobs"("dsarId");

-- CreateIndex
-- The historical index with this name was partial (`WHERE inviteToken IS NOT
-- NULL`), while the Prisma contract is an ordinary nullable unique index.
DROP INDEX IF EXISTS "portal_user_tenants_inviteToken_key";
CREATE UNIQUE INDEX IF NOT EXISTS "portal_user_tenants_inviteToken_key" ON "portal_user_tenants"("inviteToken");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "portal_user_tenants_inviteToken_idx" ON "portal_user_tenants"("inviteToken");

-- AddForeignKey
ALTER TABLE "sales_rfqs" ADD CONSTRAINT "sales_rfqs_requesterCompanyId_fkey" FOREIGN KEY ("requesterCompanyId") REFERENCES "crm_companies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_user_tenants" ADD CONSTRAINT "portal_user_tenants_portalUserId_fkey" FOREIGN KEY ("portalUserId") REFERENCES "portal_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pricing_tiers" ADD CONSTRAINT "pricing_tiers_contourId_fkey" FOREIGN KEY ("contourId") REFERENCES "pricing_contours"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brand_tier_discounts" ADD CONSTRAINT "brand_tier_discounts_tierId_fkey" FOREIGN KEY ("tierId") REFERENCES "pricing_tiers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RenameIndex
DO $$
BEGIN
  IF to_regclass('public."exchange_rates_tenantId_fromCurrency_toCurrency_rateDate_source"') IS NOT NULL
     AND to_regclass('public."exchange_rates_tenantId_fromCurrency_toCurrency_rateDate_so_key"') IS NULL THEN
    ALTER INDEX "exchange_rates_tenantId_fromCurrency_toCurrency_rateDate_source"
      RENAME TO "exchange_rates_tenantId_fromCurrency_toCurrency_rateDate_so_key";
  END IF;
END $$;

-- RenameIndex
DO $$
BEGIN
  IF to_regclass('public."Tenant_slug_key"') IS NOT NULL
     AND to_regclass('public.tenants_slug_key') IS NULL THEN
    ALTER INDEX "Tenant_slug_key" RENAME TO "tenants_slug_key";
  END IF;
END $$;

COMMIT;

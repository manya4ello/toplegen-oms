ALTER TABLE "crm_companies"
ADD CONSTRAINT "crm_companies_tenant_id_key" UNIQUE ("tenantId", "id");

ALTER TABLE "crm_contacts"
ADD CONSTRAINT "crm_contacts_company_id_key" UNIQUE ("companyId", "id");

ALTER TABLE "crm_company_channels"
ADD CONSTRAINT "crm_company_channels_company_id_key" UNIQUE ("companyId", "id");

ALTER TABLE "doc_generated_documents"
ADD CONSTRAINT "doc_generated_documents_tenant_id_key" UNIQUE ("tenantId", "id");

ALTER TABLE "sales_quotations"
ADD COLUMN "deliveryState" TEXT NOT NULL DEFAULT 'not_sent',
ADD COLUMN "currentDeliveryId" UUID,
ADD COLUMN "sentAt" TIMESTAMP(3),
ADD COLUMN "sentByUserId" UUID;

UPDATE "sales_quotations"
SET "deliveryState" = CASE
  WHEN "status" IN ('sent', 'accepted') THEN 'legacy_unverified'
  ELSE 'not_sent'
END;

ALTER TABLE "sales_quotations"
ADD CONSTRAINT "sales_quotations_delivery_state_check" CHECK (
  "deliveryState" IN (
    'not_sent',
    'sending',
    'sent',
    'failed_before_send',
    'outcome_unknown',
    'confirmed_not_delivered',
    'confirmed_delivered',
    'legacy_unverified'
  )
),
ADD CONSTRAINT "sales_quotations_delivery_evidence_check" CHECK (
  CASE
    WHEN "deliveryState" IN ('sent', 'confirmed_delivered')
      THEN "currentDeliveryId" IS NOT NULL AND "sentAt" IS NOT NULL AND "sentByUserId" IS NOT NULL
    WHEN "deliveryState" IN ('not_sent', 'failed_before_send', 'confirmed_not_delivered')
      THEN "sentAt" IS NULL AND "sentByUserId" IS NULL
    ELSE TRUE
  END
);

CREATE TABLE "sales_quotation_deliveries" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "quotationId" UUID NOT NULL,
  "revisionId" TEXT NOT NULL,
  "revisionNo" INTEGER NOT NULL,
  "revisionSnapshotHash" TEXT NOT NULL,
  "revisionSnapshotJson" JSONB NOT NULL,
  "approvalSnapshotJson" JSONB,
  "documentId" UUID NOT NULL,
  "documentSha256" TEXT NOT NULL,
  "documentSize" INTEGER NOT NULL,
  "documentLanguage" TEXT NOT NULL,
  "documentTitle" TEXT NOT NULL,
  "documentSnapshotJson" JSONB NOT NULL,
  "attachmentFileName" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'sending',
  "activeSlot" TEXT,
  "provider" TEXT NOT NULL,
  "senderIdentityId" TEXT NOT NULL,
  "senderConnectionId" UUID NOT NULL,
  "senderIdentityVersion" TEXT NOT NULL,
  "senderIdentityFingerprint" TEXT NOT NULL,
  "senderFromEmail" TEXT NOT NULL,
  "senderDisplayName" TEXT,
  "customerCompanyId" UUID NOT NULL,
  "recipientSourceType" TEXT NOT NULL,
  "recipientSourceId" UUID NOT NULL,
  "recipientContactId" UUID,
  "recipientChannelId" UUID,
  "recipientEmail" TEXT NOT NULL,
  "recipientDisplayName" TEXT,
  "language" TEXT NOT NULL,
  "subjectSnapshot" TEXT NOT NULL,
  "bodyTextSnapshot" TEXT NOT NULL,
  "bodyHtmlSnapshot" TEXT,
  "preparerUserId" UUID,
  "preparerLogin" TEXT NOT NULL,
  "editorUserId" UUID NOT NULL,
  "editorLogin" TEXT NOT NULL,
  "approverUserId" UUID,
  "approverLogin" TEXT,
  "senderUserId" UUID NOT NULL,
  "senderLogin" TEXT NOT NULL,
  "payloadHash" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "rfcMessageId" TEXT NOT NULL,
  "resolvedByUserId" UUID,
  "resolvedByLogin" TEXT,
  "resolvedAt" TIMESTAMP(3),
  "resolutionDecision" TEXT,
  "resolutionEvidenceNote" TEXT,
  "providerLookupStatus" TEXT,
  "providerLookupMessageId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "sales_quotation_deliveries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_quotation_deliveries_status_check" CHECK (
    "status" IN ('sending', 'sent', 'failed_before_send', 'outcome_unknown', 'confirmed_not_delivered', 'confirmed_delivered')
  ),
  CONSTRAINT "sales_quotation_deliveries_active_slot_check" CHECK (
    ("status" IN ('sending', 'sent', 'outcome_unknown', 'confirmed_delivered') AND "activeSlot" = 'active')
    OR ("status" IN ('failed_before_send', 'confirmed_not_delivered') AND "activeSlot" IS NULL)
  ),
  CONSTRAINT "sales_quotation_deliveries_provider_check" CHECK ("provider" IN ('gmail', 'smtp')),
  CONSTRAINT "sales_quotation_deliveries_language_check" CHECK ("language" IN ('en', 'ru', 'he') AND "documentLanguage" = "language"),
  CONSTRAINT "sales_quotation_deliveries_revision_check" CHECK ("revisionNo" > 0 AND length("revisionId") BETWEEN 1 AND 200),
  CONSTRAINT "sales_quotation_deliveries_document_check" CHECK (
    "documentSize" > 0
    AND length("attachmentFileName") BETWEEN 1 AND 240
    AND "revisionSnapshotHash" ~ '^[0-9a-f]{64}$'
    AND "documentSha256" ~ '^[0-9a-f]{64}$'
    AND "payloadHash" ~ '^[0-9a-f]{64}$'
    AND "requestHash" ~ '^[0-9a-f]{64}$'
    AND "senderIdentityFingerprint" ~ '^[0-9a-f]{64}$'
    AND jsonb_typeof("revisionSnapshotJson") = 'object'
    AND jsonb_typeof("documentSnapshotJson") = 'object'
    AND ("approvalSnapshotJson" IS NULL OR jsonb_typeof("approvalSnapshotJson") = 'object')
  ),
  CONSTRAINT "sales_quotation_deliveries_recipient_source_check" CHECK (
    ("recipientSourceType" = 'contact' AND "recipientContactId" = "recipientSourceId" AND "recipientChannelId" IS NULL)
    OR ("recipientSourceType" = 'channel' AND "recipientChannelId" = "recipientSourceId" AND "recipientContactId" IS NULL)
  ),
  CONSTRAINT "sales_quotation_deliveries_resolution_check" CHECK (
    CASE
      WHEN "status" IN ('confirmed_delivered', 'confirmed_not_delivered')
        THEN "resolvedByUserId" IS NOT NULL
          AND "resolvedByLogin" IS NOT NULL
          AND "resolvedAt" IS NOT NULL
          AND "resolutionDecision" = "status"
          AND "resolutionEvidenceNote" IS NOT NULL
          AND length(trim("resolutionEvidenceNote")) > 0
      ELSE "resolutionDecision" IS NULL
        AND "resolvedByUserId" IS NULL
        AND "resolvedByLogin" IS NULL
        AND "resolvedAt" IS NULL
        AND "resolutionEvidenceNote" IS NULL
    END
  )
);

CREATE TABLE "sales_quotation_delivery_attempts" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "deliveryId" UUID NOT NULL,
  "attemptNo" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "leaseToken" UUID,
  "leaseUntil" TIMESTAMP(3),
  "provider" TEXT NOT NULL,
  "identityId" TEXT NOT NULL,
  "fromEmail" TEXT NOT NULL,
  "rfcMessageId" TEXT NOT NULL,
  "providerMessageId" TEXT,
  "failureCode" TEXT,
  "failureDetail" TEXT,
  "startedAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "sales_quotation_delivery_attempts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_quotation_delivery_attempts_status_check" CHECK ("status" IN ('sending', 'sent', 'failed_before_send', 'outcome_unknown')),
  CONSTRAINT "sales_quotation_delivery_attempts_provider_check" CHECK ("provider" IN ('gmail', 'smtp')),
  CONSTRAINT "sales_quotation_delivery_attempts_lease_check" CHECK (
    ("status" = 'sending' AND "leaseToken" IS NOT NULL AND "leaseUntil" IS NOT NULL AND "startedAt" IS NOT NULL AND "finishedAt" IS NULL)
    OR ("status" <> 'sending' AND "leaseToken" IS NULL AND "leaseUntil" IS NULL AND "startedAt" IS NOT NULL AND "finishedAt" IS NOT NULL)
  )
);

CREATE TABLE "sales_quotation_delivery_operations" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "quotationId" UUID NOT NULL,
  "deliveryId" UUID,
  "kind" TEXT NOT NULL,
  "actorUserId" UUID NOT NULL,
  "operationKeyHash" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'running',
  "responseJson" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "sales_quotation_delivery_operations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_quotation_delivery_operations_kind_check" CHECK ("kind" IN ('send', 'resolve')),
  CONSTRAINT "sales_quotation_delivery_operations_status_check" CHECK (
    ("status" = 'running' AND "responseJson" IS NULL)
    OR ("status" = 'completed' AND jsonb_typeof("responseJson") = 'object')
  ),
  CONSTRAINT "sales_quotation_delivery_operations_hash_check" CHECK (
    "operationKeyHash" ~ '^[0-9a-f]{64}$' AND "requestHash" ~ '^[0-9a-f]{64}$'
  )
);

CREATE UNIQUE INDEX "sales_quotation_deliveries_tenant_id_key"
ON "sales_quotation_deliveries"("tenantId", "id");
CREATE UNIQUE INDEX "sales_quotation_deliveries_active_key"
ON "sales_quotation_deliveries"("tenantId", "quotationId", "activeSlot");
CREATE UNIQUE INDEX "sales_quotation_deliveries_rfc_message_id_key"
ON "sales_quotation_deliveries"("rfcMessageId");
CREATE INDEX "sales_quotation_deliveries_tenant_quotation_created_idx"
ON "sales_quotation_deliveries"("tenantId", "quotationId", "createdAt" DESC);
CREATE INDEX "sales_quotation_deliveries_tenant_status_idx"
ON "sales_quotation_deliveries"("tenantId", "status");
CREATE INDEX "sales_quotation_deliveries_tenant_document_idx"
ON "sales_quotation_deliveries"("tenantId", "documentId");

CREATE UNIQUE INDEX "sales_quotation_delivery_attempts_delivery_attempt_key"
ON "sales_quotation_delivery_attempts"("deliveryId", "attemptNo");
CREATE INDEX "sales_quotation_delivery_attempts_tenant_status_lease_idx"
ON "sales_quotation_delivery_attempts"("tenantId", "status", "leaseUntil");
CREATE INDEX "sales_quotation_delivery_attempts_tenant_delivery_idx"
ON "sales_quotation_delivery_attempts"("tenantId", "deliveryId");
CREATE INDEX "sales_quotation_delivery_attempts_identity_message_idx"
ON "sales_quotation_delivery_attempts"("tenantId", "identityId", "providerMessageId");

CREATE UNIQUE INDEX "sales_quotation_delivery_operations_key"
ON "sales_quotation_delivery_operations"("tenantId", "quotationId", "kind", "operationKeyHash");
CREATE INDEX "sales_quotation_delivery_operations_tenant_quotation_idx"
ON "sales_quotation_delivery_operations"("tenantId", "quotationId", "kind");
CREATE INDEX "sales_quotation_delivery_operations_tenant_status_idx"
ON "sales_quotation_delivery_operations"("tenantId", "status");

ALTER TABLE "sales_quotation_deliveries"
ADD CONSTRAINT "sales_quotation_deliveries_quotation_fkey"
FOREIGN KEY ("tenantId", "quotationId") REFERENCES "sales_quotations"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "sales_quotation_deliveries_document_fkey"
FOREIGN KEY ("tenantId", "documentId") REFERENCES "doc_generated_documents"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "sales_quotation_deliveries_company_fkey"
FOREIGN KEY ("tenantId", "customerCompanyId") REFERENCES "crm_companies"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "sales_quotation_deliveries_contact_fkey"
FOREIGN KEY ("customerCompanyId", "recipientContactId") REFERENCES "crm_contacts"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "sales_quotation_deliveries_channel_fkey"
FOREIGN KEY ("customerCompanyId", "recipientChannelId") REFERENCES "crm_company_channels"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "sales_quotation_delivery_attempts"
ADD CONSTRAINT "sales_quotation_delivery_attempts_delivery_fkey"
FOREIGN KEY ("tenantId", "deliveryId") REFERENCES "sales_quotation_deliveries"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "sales_quotation_delivery_operations"
ADD CONSTRAINT "sales_quotation_delivery_operations_quotation_fkey"
FOREIGN KEY ("tenantId", "quotationId") REFERENCES "sales_quotations"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
ADD CONSTRAINT "sales_quotation_delivery_operations_delivery_fkey"
FOREIGN KEY ("tenantId", "deliveryId") REFERENCES "sales_quotation_deliveries"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "sales_quotations"
ADD CONSTRAINT "sales_quotations_current_delivery_fkey"
FOREIGN KEY ("tenantId", "currentDeliveryId") REFERENCES "sales_quotation_deliveries"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "sales_quotations_current_delivery_id_key"
ON "sales_quotations"("currentDeliveryId");
CREATE UNIQUE INDEX "sales_quotations_tenant_current_delivery_key"
ON "sales_quotations"("tenantId", "currentDeliveryId");
CREATE INDEX "sales_quotations_tenant_delivery_state_idx"
ON "sales_quotations"("tenantId", "deliveryState");

CREATE OR REPLACE FUNCTION "sales_quotation_delivery_immutable_snapshot_guard"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."id" IS DISTINCT FROM NEW."id"
    OR OLD."tenantId" IS DISTINCT FROM NEW."tenantId"
    OR OLD."quotationId" IS DISTINCT FROM NEW."quotationId"
    OR OLD."revisionId" IS DISTINCT FROM NEW."revisionId"
    OR OLD."revisionNo" IS DISTINCT FROM NEW."revisionNo"
    OR OLD."revisionSnapshotHash" IS DISTINCT FROM NEW."revisionSnapshotHash"
    OR OLD."revisionSnapshotJson" IS DISTINCT FROM NEW."revisionSnapshotJson"
    OR OLD."approvalSnapshotJson" IS DISTINCT FROM NEW."approvalSnapshotJson"
    OR OLD."documentId" IS DISTINCT FROM NEW."documentId"
    OR OLD."documentSha256" IS DISTINCT FROM NEW."documentSha256"
    OR OLD."documentSize" IS DISTINCT FROM NEW."documentSize"
    OR OLD."documentLanguage" IS DISTINCT FROM NEW."documentLanguage"
    OR OLD."documentTitle" IS DISTINCT FROM NEW."documentTitle"
    OR OLD."documentSnapshotJson" IS DISTINCT FROM NEW."documentSnapshotJson"
    OR OLD."attachmentFileName" IS DISTINCT FROM NEW."attachmentFileName"
    OR OLD."provider" IS DISTINCT FROM NEW."provider"
    OR OLD."senderIdentityId" IS DISTINCT FROM NEW."senderIdentityId"
    OR OLD."senderConnectionId" IS DISTINCT FROM NEW."senderConnectionId"
    OR OLD."senderIdentityVersion" IS DISTINCT FROM NEW."senderIdentityVersion"
    OR OLD."senderIdentityFingerprint" IS DISTINCT FROM NEW."senderIdentityFingerprint"
    OR OLD."senderFromEmail" IS DISTINCT FROM NEW."senderFromEmail"
    OR OLD."senderDisplayName" IS DISTINCT FROM NEW."senderDisplayName"
    OR OLD."customerCompanyId" IS DISTINCT FROM NEW."customerCompanyId"
    OR OLD."recipientSourceType" IS DISTINCT FROM NEW."recipientSourceType"
    OR OLD."recipientSourceId" IS DISTINCT FROM NEW."recipientSourceId"
    OR OLD."recipientContactId" IS DISTINCT FROM NEW."recipientContactId"
    OR OLD."recipientChannelId" IS DISTINCT FROM NEW."recipientChannelId"
    OR OLD."recipientEmail" IS DISTINCT FROM NEW."recipientEmail"
    OR OLD."recipientDisplayName" IS DISTINCT FROM NEW."recipientDisplayName"
    OR OLD."language" IS DISTINCT FROM NEW."language"
    OR OLD."subjectSnapshot" IS DISTINCT FROM NEW."subjectSnapshot"
    OR OLD."bodyTextSnapshot" IS DISTINCT FROM NEW."bodyTextSnapshot"
    OR OLD."bodyHtmlSnapshot" IS DISTINCT FROM NEW."bodyHtmlSnapshot"
    OR OLD."preparerUserId" IS DISTINCT FROM NEW."preparerUserId"
    OR OLD."preparerLogin" IS DISTINCT FROM NEW."preparerLogin"
    OR OLD."editorUserId" IS DISTINCT FROM NEW."editorUserId"
    OR OLD."editorLogin" IS DISTINCT FROM NEW."editorLogin"
    OR OLD."approverUserId" IS DISTINCT FROM NEW."approverUserId"
    OR OLD."approverLogin" IS DISTINCT FROM NEW."approverLogin"
    OR OLD."senderUserId" IS DISTINCT FROM NEW."senderUserId"
    OR OLD."senderLogin" IS DISTINCT FROM NEW."senderLogin"
    OR OLD."payloadHash" IS DISTINCT FROM NEW."payloadHash"
    OR OLD."requestHash" IS DISTINCT FROM NEW."requestHash"
    OR OLD."rfcMessageId" IS DISTINCT FROM NEW."rfcMessageId"
    OR OLD."createdAt" IS DISTINCT FROM NEW."createdAt"
  THEN
    RAISE EXCEPTION 'quotation delivery reservation snapshots are immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "sales_quotation_delivery_immutable_snapshot_trigger"
BEFORE UPDATE ON "sales_quotation_deliveries"
FOR EACH ROW EXECUTE FUNCTION "sales_quotation_delivery_immutable_snapshot_guard"();

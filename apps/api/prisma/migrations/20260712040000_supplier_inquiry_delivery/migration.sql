ALTER TABLE "proc_supplier_inquiries"
ADD COLUMN "deliveryState" TEXT NOT NULL DEFAULT 'not_sent',
ADD COLUMN "currentDeliveryId" UUID,
ADD COLUMN "sentAt" TIMESTAMP(3),
ADD COLUMN "sentByUserId" UUID;

UPDATE "proc_supplier_inquiries"
SET "deliveryState" = CASE
  WHEN "status" IN ('sent', 'partially_answered', 'answered', 'closed')
    THEN 'legacy_unverified'
  ELSE 'not_sent'
END;

ALTER TABLE "proc_supplier_inquiries"
ADD CONSTRAINT "proc_supplier_inquiries_deliveryState_check" CHECK (
  "deliveryState" IN (
    'not_sent',
    'reserved',
    'sending',
    'sent',
    'failed_before_send',
    'outcome_unknown',
    'confirmed_not_delivered',
    'confirmed_delivered',
    'legacy_unverified'
  )
);

CREATE TABLE "proc_supplier_inquiry_deliveries" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "supplierInquiryId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'reserved',
    "activeSlot" TEXT,
    "supersedesDeliveryId" UUID,
    "actorUserId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "senderIdentityId" TEXT NOT NULL,
    "senderConnectionId" UUID,
    "senderFromEmail" TEXT NOT NULL,
    "senderDisplayName" TEXT,
    "recipientSourceType" TEXT NOT NULL,
    "recipientSourceId" UUID,
    "recipientEmail" TEXT NOT NULL,
    "recipientDisplayName" TEXT,
    "language" TEXT NOT NULL,
    "templateVersion" TEXT NOT NULL,
    "subjectSnapshot" TEXT NOT NULL,
    "bodyTextSnapshot" TEXT NOT NULL,
    "bodyHtmlSnapshot" TEXT,
    "lineSnapshotJson" JSONB NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "rfcMessageId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proc_supplier_inquiry_deliveries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "proc_supplier_inquiry_deliveries_status_check" CHECK (
      "status" IN (
        'reserved',
        'sending',
        'sent',
        'failed_before_send',
        'outcome_unknown',
        'confirmed_not_delivered',
        'confirmed_delivered'
      )
    ),
    CONSTRAINT "proc_supplier_inquiry_deliveries_provider_check" CHECK (
      "provider" IN ('gmail', 'smtp')
    )
);

CREATE TABLE "proc_supplier_inquiry_delivery_attempts" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "deliveryId" UUID NOT NULL,
    "attemptNo" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "leaseToken" TEXT,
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

    CONSTRAINT "proc_supplier_inquiry_delivery_attempts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "proc_supplier_inquiry_delivery_attempts_status_check" CHECK (
      "status" IN (
        'sending',
        'sent',
        'failed_before_send',
        'outcome_unknown'
      )
    ),
    CONSTRAINT "proc_supplier_inquiry_delivery_attempts_provider_check" CHECK (
      "provider" IN ('gmail', 'smtp')
    )
);

CREATE TABLE "proc_supplier_inquiry_delivery_operations" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "supplierInquiryId" UUID NOT NULL,
    "deliveryId" UUID,
    "kind" TEXT NOT NULL,
    "actorUserId" UUID NOT NULL,
    "operationKeyHash" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "responseJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proc_supplier_inquiry_delivery_operations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "proc_supplier_inquiry_delivery_operations_status_check" CHECK (
      "status" IN ('running', 'completed')
    )
);

CREATE UNIQUE INDEX "proc_supplier_inquiries_currentDeliveryId_key"
ON "proc_supplier_inquiries"("currentDeliveryId");
CREATE INDEX "proc_supplier_inquiries_tenantId_deliveryState_idx"
ON "proc_supplier_inquiries"("tenantId", "deliveryState");

CREATE UNIQUE INDEX "proc_supplier_inquiry_deliveries_supersedesDeliveryId_key"
ON "proc_supplier_inquiry_deliveries"("supersedesDeliveryId");
CREATE UNIQUE INDEX "proc_supplier_inquiry_deliveries_rfcMessageId_key"
ON "proc_supplier_inquiry_deliveries"("rfcMessageId");
CREATE UNIQUE INDEX "proc_supplier_inquiry_deliveries_supplierInquiryId_revision_key"
ON "proc_supplier_inquiry_deliveries"("supplierInquiryId", "revision");
CREATE UNIQUE INDEX "proc_supplier_inquiry_deliveries_tenantId_supplierInquiryId_key"
ON "proc_supplier_inquiry_deliveries"("tenantId", "supplierInquiryId", "activeSlot");
CREATE INDEX "proc_supplier_inquiry_deliveries_tenantId_supplierInquiryId_idx"
ON "proc_supplier_inquiry_deliveries"("tenantId", "supplierInquiryId", "createdAt" DESC);
CREATE INDEX "proc_supplier_inquiry_deliveries_tenantId_status_idx"
ON "proc_supplier_inquiry_deliveries"("tenantId", "status");

CREATE UNIQUE INDEX "proc_supplier_inquiry_delivery_attempts_deliveryId_attemptN_key"
ON "proc_supplier_inquiry_delivery_attempts"("deliveryId", "attemptNo");
CREATE INDEX "proc_supplier_inquiry_delivery_attempts_tenantId_status_lea_idx"
ON "proc_supplier_inquiry_delivery_attempts"("tenantId", "status", "leaseUntil");
CREATE INDEX "proc_supplier_inquiry_delivery_attempts_tenantId_deliveryId_idx"
ON "proc_supplier_inquiry_delivery_attempts"("tenantId", "deliveryId");
CREATE INDEX "proc_supplier_inquiry_delivery_attempts_tenantId_identityId_idx"
ON "proc_supplier_inquiry_delivery_attempts"("tenantId", "identityId", "providerMessageId");

CREATE UNIQUE INDEX "proc_supplier_inquiry_delivery_operations_tenantId_supplier_key"
ON "proc_supplier_inquiry_delivery_operations"("tenantId", "supplierInquiryId", "kind", "operationKeyHash");
CREATE INDEX "proc_supplier_inquiry_delivery_operations_tenantId_supplier_idx"
ON "proc_supplier_inquiry_delivery_operations"("tenantId", "supplierInquiryId", "kind");
CREATE INDEX "proc_supplier_inquiry_delivery_operations_tenantId_status_idx"
ON "proc_supplier_inquiry_delivery_operations"("tenantId", "status");

ALTER TABLE "proc_supplier_inquiry_deliveries"
ADD CONSTRAINT "proc_supplier_inquiry_deliveries_supplierInquiryId_fkey"
FOREIGN KEY ("supplierInquiryId") REFERENCES "proc_supplier_inquiries"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_supplier_inquiry_deliveries"
ADD CONSTRAINT "proc_supplier_inquiry_deliveries_supersedesDeliveryId_fkey"
FOREIGN KEY ("supersedesDeliveryId") REFERENCES "proc_supplier_inquiry_deliveries"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_supplier_inquiry_delivery_attempts"
ADD CONSTRAINT "proc_supplier_inquiry_delivery_attempts_deliveryId_fkey"
FOREIGN KEY ("deliveryId") REFERENCES "proc_supplier_inquiry_deliveries"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_supplier_inquiry_delivery_operations"
ADD CONSTRAINT "proc_supplier_inquiry_delivery_operations_supplierInquiryI_fkey"
FOREIGN KEY ("supplierInquiryId") REFERENCES "proc_supplier_inquiries"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_supplier_inquiry_delivery_operations"
ADD CONSTRAINT "proc_supplier_inquiry_delivery_operations_deliveryId_fkey"
FOREIGN KEY ("deliveryId") REFERENCES "proc_supplier_inquiry_deliveries"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_supplier_inquiries"
ADD CONSTRAINT "proc_supplier_inquiries_currentDeliveryId_fkey"
FOREIGN KEY ("currentDeliveryId") REFERENCES "proc_supplier_inquiry_deliveries"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

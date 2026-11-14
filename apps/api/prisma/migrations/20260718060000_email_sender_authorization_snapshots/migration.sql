ALTER TABLE "communication_delivery_attempts"
  ADD COLUMN "senderIdentityVersion" TEXT,
  ADD COLUMN "senderIdentityFingerprint" TEXT,
  ADD COLUMN "senderOwnership" TEXT,
  ADD COLUMN "senderAuthorizationVersion" TEXT,
  ADD COLUMN "senderAuthorizationFingerprint" TEXT;

ALTER TABLE "sales_quotation_deliveries"
  ADD COLUMN "senderOwnership" TEXT,
  ADD COLUMN "senderAuthorizationVersion" TEXT,
  ADD COLUMN "senderAuthorizationFingerprint" TEXT;

UPDATE "sales_quotation_deliveries"
SET
  "senderOwnership" = 'legacy',
  "senderAuthorizationVersion" = 'legacy:migrated',
  "senderAuthorizationFingerprint" = repeat('0', 64);

ALTER TABLE "sales_quotation_deliveries"
  ALTER COLUMN "senderOwnership" SET NOT NULL,
  ALTER COLUMN "senderAuthorizationVersion" SET NOT NULL,
  ALTER COLUMN "senderAuthorizationFingerprint" SET NOT NULL,
  ADD CONSTRAINT "sales_quotation_deliveries_sender_ownership_check"
    CHECK ("senderOwnership" IN ('personal', 'organization', 'legacy')),
  ADD CONSTRAINT "sales_quotation_deliveries_sender_authorization_version_check"
    CHECK (length("senderAuthorizationVersion") > 0),
  ADD CONSTRAINT "sales_quotation_deliveries_sender_authorization_fingerprint_check"
    CHECK ("senderAuthorizationFingerprint" ~ '^[0-9a-f]{64}$');

ALTER TABLE "proc_supplier_inquiry_deliveries"
  ADD COLUMN "senderIdentityVersion" TEXT,
  ADD COLUMN "senderIdentityFingerprint" TEXT,
  ADD COLUMN "senderOwnership" TEXT,
  ADD COLUMN "senderAuthorizationVersion" TEXT,
  ADD COLUMN "senderAuthorizationFingerprint" TEXT;

UPDATE "proc_supplier_inquiry_deliveries"
SET
  "senderIdentityVersion" = 'legacy:migrated',
  "senderIdentityFingerprint" = repeat('0', 64),
  "senderOwnership" = 'legacy',
  "senderAuthorizationVersion" = 'legacy:migrated',
  "senderAuthorizationFingerprint" = repeat('0', 64);

ALTER TABLE "proc_supplier_inquiry_deliveries"
  ALTER COLUMN "senderIdentityVersion" SET NOT NULL,
  ALTER COLUMN "senderIdentityFingerprint" SET NOT NULL,
  ALTER COLUMN "senderOwnership" SET NOT NULL,
  ALTER COLUMN "senderAuthorizationVersion" SET NOT NULL,
  ALTER COLUMN "senderAuthorizationFingerprint" SET NOT NULL,
  ADD CONSTRAINT "proc_supplier_inquiry_deliveries_sender_identity_version_check"
    CHECK (length("senderIdentityVersion") > 0),
  ADD CONSTRAINT "proc_supplier_inquiry_deliveries_sender_identity_fingerprint_check"
    CHECK ("senderIdentityFingerprint" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "proc_supplier_inquiry_deliveries_sender_ownership_check"
    CHECK ("senderOwnership" IN ('personal', 'organization', 'legacy')),
  ADD CONSTRAINT "proc_supplier_inquiry_deliveries_sender_authorization_version_check"
    CHECK (length("senderAuthorizationVersion") > 0),
  ADD CONSTRAINT "proc_supplier_inquiry_deliveries_sender_authorization_fingerprint_check"
    CHECK ("senderAuthorizationFingerprint" ~ '^[0-9a-f]{64}$');

ALTER TABLE "notification_rules"
  ADD COLUMN "senderIdentityId" TEXT,
  ADD COLUMN "senderActorUserId" UUID;

CREATE TABLE "log_shipment_notification_deliveries" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "shipmentId" UUID NOT NULL,
  "actorUserId" UUID NOT NULL,
  "idempotencyKeyHash" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "channelId" TEXT NOT NULL,
  "recipient" TEXT NOT NULL,
  "senderIdentityId" TEXT NOT NULL,
  "senderIdentityVersion" TEXT NOT NULL,
  "senderIdentityFingerprint" TEXT NOT NULL,
  "senderOwnership" TEXT NOT NULL,
  "senderAuthorizationVersion" TEXT NOT NULL,
  "senderAuthorizationFingerprint" TEXT NOT NULL,
  "activeScopeKey" TEXT,
  "rfcMessageId" TEXT NOT NULL,
  "providerMessageId" TEXT,
  "errorCode" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "log_shipment_notification_deliveries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "log_shipment_notification_deliveries_shipment_fkey"
    FOREIGN KEY ("shipmentId") REFERENCES "log_shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "log_shipment_notification_deliveries_rfcMessageId_key"
  ON "log_shipment_notification_deliveries"("rfcMessageId");
CREATE UNIQUE INDEX "log_shipment_notification_deliveries_activeScopeKey_key"
  ON "log_shipment_notification_deliveries"("activeScopeKey");
CREATE UNIQUE INDEX "log_shipment_notification_delivery_key"
  ON "log_shipment_notification_deliveries"("tenantId", "actorUserId", "idempotencyKeyHash", "channelId");
CREATE INDEX "log_shipment_notification_deliveries_tenantId_shipmentId_state_idx"
  ON "log_shipment_notification_deliveries"("tenantId", "shipmentId", "state");
CREATE INDEX "log_shipment_notification_deliveries_tenantId_shipmentId_channelId_recipient_idx"
  ON "log_shipment_notification_deliveries"("tenantId", "shipmentId", "channelId", "recipient");

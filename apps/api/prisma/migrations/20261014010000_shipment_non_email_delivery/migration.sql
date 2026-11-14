CREATE TABLE "log_shipment_non_email_deliveries" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "shipmentId" UUID NOT NULL,
    "actorUserId" UUID NOT NULL,
    "idempotencyKeyHash" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "activeScopeKey" TEXT,
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "log_shipment_non_email_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "log_shipment_non_email_deliveries_activeScopeKey_key" ON "log_shipment_non_email_deliveries"("activeScopeKey");
CREATE UNIQUE INDEX "log_shipment_non_email_delivery_key" ON "log_shipment_non_email_deliveries"("tenantId", "actorUserId", "idempotencyKeyHash", "channelId");
CREATE INDEX "log_shipment_non_email_deliveries_tenantId_shipmentId_state_idx" ON "log_shipment_non_email_deliveries"("tenantId", "shipmentId", "state");
CREATE INDEX "log_shipment_non_email_deliveries_tenantId_shipmentId_chann_idx" ON "log_shipment_non_email_deliveries"("tenantId", "shipmentId", "channelId", "recipient");
ALTER TABLE "log_shipment_non_email_deliveries" ADD CONSTRAINT "log_shipment_non_email_deliveries_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "log_shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "sales_intake_messages"
  ADD COLUMN "channel" TEXT,
  ADD COLUMN "connectorId" TEXT,
  ADD COLUMN "channelId" TEXT,
  ADD COLUMN "externalUpdateId" TEXT,
  ADD COLUMN "externalMessageId" TEXT,
  ADD COLUMN "externalSenderId" TEXT,
  ADD COLUMN "contentType" TEXT NOT NULL DEFAULT 'text',
  ADD COLUMN "state" TEXT NOT NULL DEFAULT 'received',
  ADD COLUMN "riskLevel" TEXT,
  ADD COLUMN "autonomyMode" TEXT,
  ADD COLUMN "policyId" UUID,
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "originalDraftHash" TEXT,
  ADD COLUMN "preparerType" TEXT,
  ADD COLUMN "preparerUserId" UUID,
  ADD COLUMN "preparerLogin" TEXT,
  ADD COLUMN "editorUserId" UUID,
  ADD COLUMN "editorLogin" TEXT,
  ADD COLUMN "approverUserId" UUID,
  ADD COLUMN "approverLogin" TEXT,
  ADD COLUMN "approvedAt" TIMESTAMP(3),
  ADD COLUMN "senderUserId" UUID,
  ADD COLUMN "senderLogin" TEXT,
  ADD COLUMN "senderIdentityId" TEXT,
  ADD COLUMN "providerMessageId" TEXT,
  ADD COLUMN "sentAt" TIMESTAMP(3),
  ADD COLUMN "failureCode" TEXT,
  ADD COLUMN "failureDetail" TEXT;

CREATE UNIQUE INDEX "sales_intake_messages_provider_update_key"
  ON "sales_intake_messages"("threadId", "connectorId", "externalUpdateId");
CREATE INDEX "sales_intake_messages_state_idx"
  ON "sales_intake_messages"("threadId", "state", "receivedAt" DESC);

ALTER TABLE "sales_intake_messages"
  ADD CONSTRAINT "sales_intake_messages_content_type_check"
  CHECK ("contentType" IN ('text', 'photo', 'voice', 'document', 'unsupported')),
  ADD CONSTRAINT "sales_intake_messages_state_check"
  CHECK ("state" IN ('received', 'unsupported', 'draft', 'approval_required', 'approved', 'sending', 'sent', 'failed_before_send', 'outcome_unknown')),
  ADD CONSTRAINT "sales_intake_messages_risk_level_check"
  CHECK ("riskLevel" IS NULL OR "riskLevel" IN ('normal', 'attention', 'urgent')),
  ADD CONSTRAINT "sales_intake_messages_autonomy_mode_check"
  CHECK ("autonomyMode" IS NULL OR "autonomyMode" IN ('read_only', 'draft_only', 'approval_required', 'autonomous')),
  ADD CONSTRAINT "sales_intake_messages_revision_check"
  CHECK ("revision" >= 1);

CREATE TABLE "communication_transport_bindings" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "threadId" UUID NOT NULL,
  "channel" TEXT NOT NULL,
  "connectorId" TEXT,
  "externalThreadRef" TEXT NOT NULL,
  "label" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "disabledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "communication_transport_bindings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "communication_transport_bindings_channel_check"
    CHECK ("channel" IN ('email', 'telegram', 'whatsapp', 'internal')),
  CONSTRAINT "communication_transport_bindings_active_check"
    CHECK (("isActive" = true AND "disabledAt" IS NULL) OR "isActive" = false)
);
CREATE UNIQUE INDEX "communication_transport_bindings_identity_key"
  ON "communication_transport_bindings"("tenantId", "threadId", "channel", "externalThreadRef");
CREATE INDEX "communication_transport_bindings_thread_idx"
  ON "communication_transport_bindings"("tenantId", "threadId", "isActive");
CREATE INDEX "communication_transport_bindings_connector_idx"
  ON "communication_transport_bindings"("tenantId", "channel", "connectorId");
ALTER TABLE "communication_transport_bindings"
  ADD CONSTRAINT "communication_transport_bindings_thread_fkey"
  FOREIGN KEY ("tenantId", "threadId") REFERENCES "sales_intake_threads"("tenantId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "communication_policies" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "roleCode" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "riskLevel" TEXT NOT NULL,
  "autonomyMode" TEXT NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "communication_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "communication_policies_channel_check"
    CHECK ("channel" IN ('*', 'email', 'telegram', 'whatsapp', 'internal')),
  CONSTRAINT "communication_policies_action_check"
    CHECK ("action" IN ('*', 'reply', 'alert', 'approval', 'delegation', 'capture')),
  CONSTRAINT "communication_policies_risk_check"
    CHECK ("riskLevel" IN ('*', 'normal', 'attention', 'urgent')),
  CONSTRAINT "communication_policies_autonomy_check"
    CHECK ("autonomyMode" IN ('read_only', 'draft_only', 'approval_required', 'autonomous'))
);
CREATE UNIQUE INDEX "communication_policies_scope_key"
  ON "communication_policies"("tenantId", "roleCode", "channel", "action", "riskLevel");
CREATE INDEX "communication_policies_active_idx"
  ON "communication_policies"("tenantId", "isActive");

CREATE TABLE "communication_delivery_attempts" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "threadId" UUID NOT NULL,
  "messageId" UUID NOT NULL,
  "actorUserId" UUID NOT NULL,
  "operationKeyHash" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "attemptNo" INTEGER NOT NULL DEFAULT 1,
  "retryCount" INTEGER NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'sending',
  "channel" TEXT NOT NULL,
  "connectorId" TEXT,
  "recipient" TEXT NOT NULL,
  "senderIdentityId" TEXT,
  "providerMessageId" TEXT,
  "failureCode" TEXT,
  "failureDetail" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "communication_delivery_attempts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "communication_delivery_attempts_status_check"
    CHECK ("status" IN ('sending', 'sent', 'failed_before_send', 'outcome_unknown')),
  CONSTRAINT "communication_delivery_attempts_channel_check"
    CHECK ("channel" IN ('email', 'telegram', 'whatsapp')),
  CONSTRAINT "communication_delivery_attempts_counter_check"
    CHECK ("attemptNo" >= 1 AND "retryCount" >= 0)
);
CREATE UNIQUE INDEX "communication_delivery_attempts_operation_key"
  ON "communication_delivery_attempts"("tenantId", "actorUserId", "operationKeyHash");
CREATE INDEX "communication_delivery_attempts_thread_idx"
  ON "communication_delivery_attempts"("tenantId", "threadId", "createdAt" DESC);
CREATE INDEX "communication_delivery_attempts_state_idx"
  ON "communication_delivery_attempts"("tenantId", "status", "updatedAt");
ALTER TABLE "communication_delivery_attempts"
  ADD CONSTRAINT "communication_delivery_attempts_message_fkey"
  FOREIGN KEY ("threadId", "messageId") REFERENCES "sales_intake_messages"("threadId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "communication_delivery_attempts_thread_fkey"
  FOREIGN KEY ("tenantId", "threadId") REFERENCES "sales_intake_threads"("tenantId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "communication_message_links" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "threadId" UUID NOT NULL,
  "messageId" UUID NOT NULL,
  "entityType" TEXT NOT NULL,
  "entityId" TEXT NOT NULL,
  "entityRef" TEXT,
  "role" TEXT NOT NULL DEFAULT 'context',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "communication_message_links_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "communication_message_links_identity_key"
  ON "communication_message_links"("tenantId", "messageId", "entityType", "entityId", "role");
CREATE INDEX "communication_message_links_entity_idx"
  ON "communication_message_links"("tenantId", "entityType", "entityId");
ALTER TABLE "communication_message_links"
  ADD CONSTRAINT "communication_message_links_message_fkey"
  FOREIGN KEY ("threadId", "messageId") REFERENCES "sales_intake_messages"("threadId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "communication_message_links_thread_fkey"
  FOREIGN KEY ("tenantId", "threadId") REFERENCES "sales_intake_threads"("tenantId", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

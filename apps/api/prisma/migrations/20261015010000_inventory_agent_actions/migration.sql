CREATE TABLE "inventory_agent_actions" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "actorUserId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "prepareKey" UUID NOT NULL,
    "requestHash" TEXT NOT NULL,
    "inputJson" JSONB NOT NULL,
    "previewJson" JSONB NOT NULL,
    "previewHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "confirmKey" UUID,
    "confirmHash" TEXT,
    "receiptJson" JSONB,
    "committedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "inventory_agent_actions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "inventory_agent_actions_tenantId_kind_prepareKey_key" ON "inventory_agent_actions"("tenantId", "kind", "prepareKey");
CREATE UNIQUE INDEX "inventory_agent_actions_tenantId_kind_confirmKey_key" ON "inventory_agent_actions"("tenantId", "kind", "confirmKey");
CREATE INDEX "inventory_agent_actions_tenantId_actorUserId_createdAt_idx" ON "inventory_agent_actions"("tenantId", "actorUserId", "createdAt");

-- CreateTable
CREATE TABLE "handoffs" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "entityLabel" TEXT,
    "fromUserId" TEXT,
    "fromUserName" TEXT NOT NULL,
    "toUserId" TEXT,
    "toUserName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "slaHours" INTEGER NOT NULL DEFAULT 24,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMP(3),
    "escalatedAt" TIMESTAMP(3),
    "canceledAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "handoffs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "handoffs_tenantId_status_idx" ON "handoffs"("tenantId", "status");

-- CreateIndex
CREATE INDEX "handoffs_tenantId_toUserId_status_idx" ON "handoffs"("tenantId", "toUserId", "status");

-- CreateIndex
CREATE INDEX "handoffs_entityType_entityId_idx" ON "handoffs"("entityType", "entityId");

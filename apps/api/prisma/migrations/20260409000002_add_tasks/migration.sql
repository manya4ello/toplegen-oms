-- CreateTable
CREATE TABLE "tasks" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "taskNo" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "priority" TEXT NOT NULL DEFAULT 'normal',
    "dueDate" TIMESTAMP(3),
    "notes" TEXT,
    "assigneeId" UUID NOT NULL,
    "assigneeName" TEXT NOT NULL,
    "creatorId" UUID NOT NULL,
    "creatorName" TEXT NOT NULL,
    "completedAt" TIMESTAMP(3),
    "rfqId" UUID,
    "rfqNo" TEXT,
    "quotationId" UUID,
    "quotationNo" TEXT,
    "salesOrderId" UUID,
    "salesOrderNo" TEXT,
    "purchaseOrderId" UUID,
    "purchaseOrderNo" TEXT,
    "shipmentId" UUID,
    "shipmentNo" TEXT,
    "companyId" UUID,
    "companyName" TEXT,
    "claimId" UUID,
    "claimNo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tasks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tasks_tenantId_idx" ON "tasks"("tenantId");
CREATE INDEX "tasks_tenantId_assigneeId_idx" ON "tasks"("tenantId", "assigneeId");
CREATE INDEX "tasks_tenantId_status_idx" ON "tasks"("tenantId", "status");
CREATE INDEX "tasks_tenantId_rfqId_idx" ON "tasks"("tenantId", "rfqId");
CREATE INDEX "tasks_tenantId_salesOrderId_idx" ON "tasks"("tenantId", "salesOrderId");
CREATE INDEX "tasks_tenantId_purchaseOrderId_idx" ON "tasks"("tenantId", "purchaseOrderId");
CREATE INDEX "tasks_tenantId_shipmentId_idx" ON "tasks"("tenantId", "shipmentId");
CREATE INDEX "tasks_tenantId_companyId_idx" ON "tasks"("tenantId", "companyId");
CREATE INDEX "tasks_tenantId_claimId_idx" ON "tasks"("tenantId", "claimId");

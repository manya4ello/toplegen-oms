CREATE TABLE "proc_direct_trade_drafts" (
    "id" UUID PRIMARY KEY,
    "tenantId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "searchText" TEXT NOT NULL,
    "sourceThreadId" UUID,
    "sourceMessageId" UUID,
    "sourceMailJson" JSONB,
    "createdByUserId" UUID NOT NULL,
    "operationKeyHash" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "confirmedRecordNo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "proc_direct_trade_drafts_operation_key"
    ON "proc_direct_trade_drafts" ("tenantId","createdByUserId","operationKeyHash");
CREATE INDEX "proc_direct_trade_drafts_register"
    ON "proc_direct_trade_drafts" ("tenantId","confirmedRecordNo","createdAt" DESC);

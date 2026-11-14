CREATE TABLE "ai_interaction_logs" (
  "id"          UUID         NOT NULL DEFAULT gen_random_uuid(),
  "tenantId"    TEXT         NOT NULL,
  "userId"      TEXT         NOT NULL,
  "source"      TEXT         NOT NULL,
  "lang"        TEXT,
  "question"    VARCHAR(500) NOT NULL,
  "answer"      VARCHAR(1000) NOT NULL,
  "sourceType"  TEXT,
  "tokensUsed"  INTEGER,
  "durationMs"  INTEGER,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ai_interaction_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ai_interaction_logs_tenantId_createdAt_idx" ON "ai_interaction_logs"("tenantId", "createdAt");
CREATE INDEX "ai_interaction_logs_userId_createdAt_idx" ON "ai_interaction_logs"("userId", "createdAt");

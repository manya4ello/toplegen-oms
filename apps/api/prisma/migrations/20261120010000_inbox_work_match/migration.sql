ALTER TABLE "sales_intake_threads"
  ADD COLUMN "workMatchJson" JSONB,
  ADD COLUMN "workMatchState" TEXT,
  ADD COLUMN "workMatchAppliedAt" TIMESTAMP(3),
  ADD COLUMN "workMatchRevokedAt" TIMESTAMP(3);

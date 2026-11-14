ALTER TABLE "proc_direct_trade_records"
  ADD COLUMN "voidedAt" TIMESTAMP(3),
  ADD COLUMN "voidedByUserId" UUID,
  ADD COLUMN "voidedByName" TEXT,
  ADD COLUMN "voidReason" TEXT;

ALTER TABLE "proc_direct_trade_records"
  ADD CONSTRAINT "proc_direct_trade_records_void_metadata_check"
  CHECK (
    (
      "status" = 'voided'
      AND "voidedAt" IS NOT NULL
      AND "voidedByUserId" IS NOT NULL
      AND "voidedByName" IS NOT NULL
      AND "voidReason" IS NOT NULL
      AND length(btrim("voidReason")) >= 5
    )
    OR
    (
      "status" <> 'voided'
      AND "voidedAt" IS NULL
      AND "voidedByUserId" IS NULL
      AND "voidedByName" IS NULL
      AND "voidReason" IS NULL
    )
  );

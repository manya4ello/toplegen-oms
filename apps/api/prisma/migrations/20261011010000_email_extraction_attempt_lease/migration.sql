-- Additive upgrade: preserve every existing result and allow legacy processing
-- rows to be reclaimed only after their existing updatedAt is five minutes old.
-- Terminal rows retain the last token, but no active deadline.
ALTER TABLE "email_extraction_jobs"
  ADD COLUMN "leaseToken" UUID,
  ADD COLUMN "leaseUntil" TIMESTAMP(3);

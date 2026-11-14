-- Additive only: legacy receipts retain their IDs and unknown source metadata.
ALTER TABLE "email_extraction_jobs"
  ADD COLUMN "generation" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "sourceSchemaVersion" INTEGER,
  ADD COLUMN "sourceSnapshotJson" JSONB;
ALTER TABLE "email_extraction_jobs"
  ADD CONSTRAINT "email_extraction_jobs_generation_nonnegative" CHECK ("generation" >= 0);
ALTER TABLE "email_extracted_items" ADD COLUMN "sourceEvidenceJson" JSONB;

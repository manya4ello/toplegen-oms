-- U18 follow-up: unavailable financial projections are NULL, never a synthetic zero.
ALTER TABLE "fin_margin_snapshots"
  ALTER COLUMN "revenueAmount" DROP NOT NULL;

-- BUG-118: persist last-test result on integration_configs so the iCount
-- settings UI can show "Last tested: <ts> · OK/Failed" instead of a pill
-- that says "Connected" forever and a stale banner that never updates.

ALTER TABLE "integration_configs"
  ADD COLUMN "lastTestedAt" TIMESTAMP(3),
  ADD COLUMN "lastTestOk"   BOOLEAN;

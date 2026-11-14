ALTER TABLE retention_execution_states
 ADD COLUMN "currentRunId" uuid,
 ADD COLUMN "sweepRunId" uuid,
 ADD COLUMN "leaseToken" uuid,
 ADD COLUMN "leaseEpoch" integer NOT NULL DEFAULT 0,
 ADD COLUMN "leaseExpiresAt" timestamp(3),
 ADD COLUMN "nextSweepAt" timestamp(3);
ALTER TABLE retention_runs ADD COLUMN "checkpointJson" jsonb NOT NULL DEFAULT '{}';
ALTER TABLE retention_runs DROP CONSTRAINT retention_run_status;
ALTER TABLE retention_runs ADD CONSTRAINT retention_run_status CHECK (status IN ('complete', 'incomplete', 'failed', 'blocked'));

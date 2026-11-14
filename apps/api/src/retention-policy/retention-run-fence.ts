import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { readDiagnosticProof } from './retention-diagnostics-proof';
import { RETENTION_POLICY_VERSION } from './retention-category-policy';

export interface RetentionRunFence { runId: string; token: string; epoch: number }

/** Called under retention-policy:<tenant> in the SAME transaction as mutation. */
export async function assertRetentionRunFence(tx: Prisma.TransactionClient, tenant: string, fence?: RetentionRunFence, requireDiagnosticProof = false): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ currentRunId: string | null; leaseToken: string | null; leaseEpoch: number; live: boolean }>>`
    SELECT "currentRunId", "leaseToken", "leaseEpoch", COALESCE("leaseExpiresAt" > clock_timestamp(), false) AS live
    FROM retention_execution_states WHERE "tenantId" = ${tenant}`;
  const state = rows[0];
  // Older direct adapter contract tests have no scheduled run. A scheduled run
  // can never be entered without its fence, including during lease takeover.
  if (!fence && !state?.currentRunId) return;
  if (!fence || !state || !state.live || state.currentRunId !== fence.runId || state.leaseToken !== fence.token || state.leaseEpoch !== fence.epoch) {
    throw new ConflictException('Retention run lease lost');
  }
  if (requireDiagnosticProof && !readDiagnosticProof(tenant, RETENTION_POLICY_VERSION).ready) throw new ConflictException('Diagnostic proof missing or expired');
}

import { Prisma } from '@prisma/client';

export async function lockDirectTrade(tx: Prisma.TransactionClient, tenantId: string, id: string) {
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`direct-trade-void:${tenantId}:${id.toLowerCase()}`}, 0::bigint))`,
  );
}

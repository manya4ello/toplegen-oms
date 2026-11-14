import { Prisma } from '@prisma/client';

export async function lockFinanceEntry(
  tx: Prisma.TransactionClient,
  tenantId: string,
  entryId: string,
): Promise<void> {
  const key = `finance-entry:${tenantId}:${entryId.toLowerCase()}`;
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
  );
}

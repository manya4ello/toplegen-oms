import { Prisma } from '@prisma/client';

/** Shared by native contact writes and selected erasure; always tenant/company scoped. */
export async function lockCompanyContacts(tx: Prisma.TransactionClient, tenantId: string, companyId: string): Promise<void> {
  await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`company-contacts:${tenantId}:${companyId}`}, 0::bigint))`);
}

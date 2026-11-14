import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';

// Exact routing identity only; never a tenant-wide/provider-duration lock.
export function messengerRoutingMarker(tenantId: string, platform: string, address: string): string {
  return `routing:${createHash('sha256').update(JSON.stringify([tenantId, platform, address])).digest('hex')}`;
}
export async function lockMessengerRoute(db: Prisma.TransactionClient, tenantId: string, platform: string, address: string) {
  const marker = messengerRoutingMarker(tenantId, platform, address);
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${marker}, 0))`;
  return marker;
}

import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export async function lockPortalUserFence(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id" FROM "portal_users" WHERE "id" = ${userId}::uuid FOR UPDATE
  `);
  if (rows.length !== 1) return false;
  // Membership writers also include company offboarding, which locks the
  // membership rows directly. Lock existing rows in stable order so those
  // revocations serialize even when they do not touch the principal row.
  await tx.$queryRaw(Prisma.sql`
    SELECT "id" FROM "portal_user_tenants"
    WHERE "portalUserId" = ${userId}::uuid ORDER BY "id" FOR UPDATE
  `);
  return true;
}

/** Caller holds the global user fence before consulting durable membership erasure. */
export async function assertPortalMembershipNotErased(tx: Prisma.TransactionClient, tenantId: string, membershipId: string): Promise<void> {
  const erased = await tx.piiAnonymizationLog.findFirst({ where: { tenantId, entityTable: 'portal_user_tenants', entityId: membershipId, fieldsErased: { has: 'access' } }, select: { id: true } });
  if (erased) throw new ForbiddenException('Erased portal membership cannot be reinvited');
}

export async function lockActivePortalMembership(tx: Prisma.TransactionClient, tenantId: string, portalUserId: string) {
  if (!await lockPortalUserFence(tx, portalUserId)) throw new UnauthorizedException('Portal access revoked');
  const member = await tx.portalUserTenant.findUnique({ where: { portalUserId_tenantId: { tenantId, portalUserId } }, include: { portalUser: { select: { authorizationEpoch: true } } } });
  if (!member || member.status !== 'active') throw new UnauthorizedException('Portal access revoked');
  return member;
}


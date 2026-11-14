import { Prisma, type AuthUser as PersistedAuthUser } from '@prisma/client';
import { UnauthorizedException } from '@nestjs/common';
import type { RequestAuthContext } from '../common/request-context.service';
import { isHumanPrincipal, type AuthUser } from './auth.types';

/** Check only after taking this user's row lock, using proof captured by AuthGuard. */
export function assertCurrentHumanSession(
  actor: AuthUser,
  auth: RequestAuthContext | undefined,
  current: Pick<PersistedAuthUser, 'id' | 'tenantId' | 'isActive' | 'principalType' | 'authorizationEpoch'>,
): void {
  if (auth?.source !== 'session' || !auth.sessionId || auth.actorUserId !== actor.id
    || !Number.isSafeInteger(auth.authorizationEpoch) || auth.authorizationEpoch < 0) {
    throw new UnauthorizedException('Browser session required');
  }
  if (!current.isActive || !isHumanPrincipal(current.principalType)
    || current.id !== actor.id || current.tenantId !== actor.tenantId
    || current.authorizationEpoch !== auth.authorizationEpoch) {
    throw new UnauthorizedException('Session security state changed');
  }
}

export async function lockAuthUserActorFence(
  transaction: Prisma.TransactionClient,
  tenantId: string,
  userId: string,
): Promise<boolean> {
  const rows = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id"
    FROM "auth_users"
    WHERE "id" = ${userId}::uuid
      AND "tenantId" = ${tenantId}
    FOR UPDATE
  `);
  return rows.length === 1;
}

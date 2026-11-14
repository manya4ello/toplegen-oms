import { createHash, randomBytes } from 'node:crypto';
import type { PrismaService } from '../database/prisma.service';

export function createLoginRecoveryGrant(
  tenantId: string,
  epoch: number,
  now = new Date(),
) {
  const raw = randomBytes(32).toString('hex');
  return {
    raw,
    data: {
      recoveryGrantHash: createHash('sha256').update(raw).digest('hex'),
      recoveryExpiresAt: new Date(now.getTime() + 5 * 60_000),
      recoveryConsumedAt: null,
      recoveryAuthorizationEpoch: epoch,
      recoveryTenantId: tenantId,
    },
  };
}

/** Commit the burn before checking context or credentials. Never hold a token
 * lock while waiting for a principal: resets lock principal, then tokens. */
export async function burnLoginRecoveryGrant(
  prisma: PrismaService,
  raw: unknown,
) {
  if (typeof raw !== 'string' || !/^[a-f0-9]{64}$/.test(raw)) return null;
  const recoveryGrantHash = createHash('sha256').update(raw).digest('hex');
  return prisma.$transaction(async (tx) => {
    const row = await tx.passwordResetToken.findUnique({
      where: { recoveryGrantHash },
    });
    if (!row || row.recoveryConsumedAt) return null;
    const burned = await tx.passwordResetToken.updateMany({
      where: { id: row.id, recoveryGrantHash, recoveryConsumedAt: null },
      data: { recoveryConsumedAt: new Date() },
    });
    return burned.count === 1 ? row : null;
  });
}

export type BurnedLoginRecoveryGrant = NonNullable<
  Awaited<ReturnType<typeof burnLoginRecoveryGrant>>
>;

export function recoveryMatches(
  grant: BurnedLoginRecoveryGrant,
  realm: 'auth_user' | 'portal_user',
  userId: string,
  tenantId: string,
  epoch: number,
): boolean {
  return (
    grant.userType === realm &&
    grant.userId === userId &&
    grant.recoveryTenantId === tenantId &&
    grant.recoveryAuthorizationEpoch === epoch &&
    !!grant.recoveryExpiresAt &&
    grant.recoveryExpiresAt.getTime() > Date.now()
  );
}

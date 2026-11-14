import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser as PersistedAuthUser } from '@prisma/client';
import type { PrismaService } from '../database/prisma.service';

type IdentityDatabase = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** DB function owns normalization. Do not trim/lower the input before this call. */
export async function normalizeAuthIdentifier(db: IdentityDatabase, input: string): Promise<string> {
  const [row] = await db.$queryRaw<Array<{ value: string }>>(Prisma.sql`SELECT auth_identity_normalize(${input}) AS value`);
  if (!row) throw new ServiceUnavailableException('Identity normalization unavailable');
  return row.value;
}

export async function authIdentifierOwner(db: IdentityDatabase, tenantId: string, input: string): Promise<string | null> {
  const [row] = await db.$queryRaw<Array<{ userId: string }>>(Prisma.sql`
    SELECT "userId" FROM "auth_user_identifiers"
    WHERE "tenantId" = ${tenantId} AND "normalizedIdentifier" = auth_identity_normalize(${input})`);
  return row?.userId ?? null;
}

export async function authConfirmedIdentifierMatches(db: IdentityDatabase, tenantId: string, userId: string, input: string): Promise<boolean> {
  const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM "auth_users" WHERE id = ${userId}::uuid AND "tenantId" = ${tenantId}
    AND (auth_identity_normalize(login) = auth_identity_normalize(${input}) OR auth_identity_normalize(email) = auth_identity_normalize(${input}))`);
  return rows.length === 1;
}

export async function findAuthUsersByConfirmedIdentifier(db: IdentityDatabase, input: string, tenantId?: string): Promise<PersistedAuthUser[]> {
  return findAuthUsersByIdentifier(db, input, tenantId, false);
}

export async function findAuthUsersByPasswordIdentifier(db: IdentityDatabase, input: string, tenantId?: string): Promise<PersistedAuthUser[]> {
  return findAuthUsersByIdentifier(db, input, tenantId, true);
}

async function findAuthUsersByIdentifier(db: IdentityDatabase, input: string, tenantId: string | undefined, pending: boolean): Promise<PersistedAuthUser[]> {
  return db.$queryRaw<PersistedAuthUser[]>(Prisma.sql`
    SELECT u.* FROM "auth_users" u
    WHERE u."isActive" AND u."principalType" = 'human'
      ${tenantId ? Prisma.sql`AND u."tenantId" = ${tenantId}` : Prisma.empty}
      AND (auth_identity_normalize(u.login) = auth_identity_normalize(${input})
        OR auth_identity_normalize(u.email) = auth_identity_normalize(${input})
        ${pending ? Prisma.sql`OR (u."pendingEmailExpiresAt" > clock_timestamp() AND u."pendingEmailTokenHash" IS NOT NULL AND auth_identity_normalize(u."pendingEmail") = auth_identity_normalize(${input}))` : Prisma.empty})`);
}

class IdentityLockSetChanged extends Error {}

/** U2 reuses this transaction boundary; callback must not acquire earlier user locks. */
export async function withAuthIdentityLocks<T>(
  db: PrismaService,
  tenantId: string,
  actorId: string,
  targetId: string,
  identifier: string | null,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  beforeClaim?: (tx: Prisma.TransactionClient) => Promise<{ result: T } | null>,
): Promise<T> {
  if (!db.connectionEnabled) throw new ServiceUnavailableException('Database required for identity changes');
  actorId = actorId.toLowerCase(); targetId = targetId.toLowerCase();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const discoveredOwner = identifier === null ? null : await authIdentifierOwner(db, tenantId, identifier);
    const ids = [...new Set([actorId, targetId, ...(discoveredOwner ? [discoveredOwner] : [])])].sort();
    try {
      return await db.$transaction(async (tx) => {
        // Sorting/deduping before any lock also handles actor == target safely.
        for (const id of ids) {
          const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT id FROM "auth_users" WHERE "tenantId" = ${tenantId} AND id = ${id}::uuid FOR UPDATE`);
          if (rows.length !== 1 && (id === actorId || id === targetId)) throw new ConflictException('Identity actor or target unavailable');
        }
        const replay = await beforeClaim?.(tx);
        if (replay) return replay.result;
        if (identifier !== null) {
          const owner = await authIdentifierOwner(tx, tenantId, identifier);
          if (owner && !ids.includes(owner)) throw new IdentityLockSetChanged();
          if (owner && owner !== targetId) {
            // Only an expired pending-only claim may be reclaimed. Permanent login/email never is.
            const cleared = await tx.$executeRaw(Prisma.sql`
              UPDATE "auth_users" SET "pendingEmail" = NULL, "pendingEmailTokenHash" = NULL,
                "pendingEmailExpiresAt" = NULL, "pendingEmailRequestId" = NULL, "updatedAt" = clock_timestamp()
              WHERE id = ${owner}::uuid AND "tenantId" = ${tenantId}
                AND "pendingEmailExpiresAt" <= clock_timestamp()
                AND auth_identity_normalize("pendingEmail") = auth_identity_normalize(${identifier})
                AND auth_identity_normalize(login) IS DISTINCT FROM auth_identity_normalize(${identifier})
                AND auth_identity_normalize(email) IS DISTINCT FROM auth_identity_normalize(${identifier})`);
            if (cleared !== 1) throw new ConflictException('Identifier already assigned');
          }
        }
        return work(tx);
      }, { timeout: 15_000, maxWait: 5000 });
    } catch (error) {
      if (error instanceof IdentityLockSetChanged && attempt < 2) continue;
      if (error instanceof IdentityLockSetChanged) throw new ConflictException('Identity ownership changed; refresh before retrying');
      throw error;
    }
  }
  throw new ConflictException('Identity ownership changed');
}

/** No submitted email/token is included in the user-facing error. */
export function rethrowIdentityConflict(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    throw new ConflictException('Identifier already assigned');
  }
  throw error;
}

import type { Prisma } from '@prisma/client';

type CredentialClient = Pick<
  Prisma.TransactionClient,
  'apiToken' | 'mcpOAuthGrant' | 'mcpOAuthAuthorizationCode'
>;

/**
 * Personal API tokens and MCP OAuth grants are independent of the session
 * authorizationEpoch. When a person's credentials are recovered or their
 * account is switched off, every such credential is revoked for good, so it
 * cannot come back after a password reset or a later reactivation (#34).
 * Run it inside the transaction that changes the account.
 */
export async function revokeUserApiCredentials(
  client: CredentialClient,
  tenantId: string,
  userId: string,
  now: Date = new Date(),
): Promise<{ apiTokens: number; mcpGrants: number }> {
  const apiTokens = await client.apiToken.updateMany({
    where: { tenantId, userId, revokedAt: null },
    data: { revokedAt: now },
  });
  const mcpGrants = await client.mcpOAuthGrant.updateMany({
    where: { tenantId, userId, revokedAt: null },
    data: { revokedAt: now },
  });
  await client.mcpOAuthAuthorizationCode.updateMany({
    where: { tenantId, userId, consumedAt: null },
    data: { consumedAt: now },
  });
  return { apiTokens: apiTokens.count, mcpGrants: mcpGrants.count };
}

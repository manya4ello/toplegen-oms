import type { PrismaService } from '../database/prisma.service';
import { hashMcpOAuthSecret, mcpResourceUrl } from './mcp-oauth.constants';

/** Pre-auth credential lookup. Never use request tenant headers as authority. */
export async function findMcpAccessGrant(prisma: PrismaService, token: string) {
  const tokenHash = hashMcpOAuthSecret(token);
  const current = await prisma.mcpOAuthGrant.findUnique({
    where: { accessTokenHash: tokenHash }, include: { user: true },
  });
  if (current) return current.resource === mcpResourceUrl() ? current : null;
  const previous = await prisma.mcpOAuthTokenHistory.findUnique({
    where: { tokenHash }, include: { grant: { include: { user: true } } },
  });
  if (!previous || previous.kind !== 'access' || previous.grant.refreshPolicy !== 'rotating_v2'
    || previous.grant.resource !== mcpResourceUrl()) return null;
  // Each old access token keeps its OWN lease, never the newest token's lease.
  return { ...previous.grant, accessExpiresAt: previous.expiresAt };
}

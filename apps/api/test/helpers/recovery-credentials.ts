import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { AuthService } from '../../src/auth/auth.service';
import { McpOAuthService } from '../../src/auth/mcp-oauth.service';
import { hashMcpOAuthSecret, mcpResourceUrl } from '../../src/auth/mcp-oauth.constants';

/** Synthetic persisted credentials shared by the existing recovery entrypoint tests. */
export async function seedRecoveryCredentials(db: PrismaClient, tenantId: string, userId: string, includeMcp = true) {
  const pat = `tpl_pat_recovery-${randomUUID()}`;
  const token = await db.apiToken.create({ data: { tenantId, userId, name: 'Synthetic recovery PAT', prefix: 'tpl_pat_rec',
    tokenHash: hashMcpOAuthSecret(pat), expiresAt: new Date(Date.now() + 3_600_000) } });
  let mcp: string | null = null, refresh: string | null = null, code: string | null = null;
  const clientId = `tpl_mcp_client_${randomUUID()}`, resource = mcpResourceUrl();
  const redirectUri = 'https://client.example.test/recovery-callback', verifier = 'v'.repeat(64);
  if (includeMcp) {
    await db.mcpOAuthClient.create({ data: { clientId, clientName: 'Synthetic recovery client', redirectUris: [redirectUri],
      refreshPolicy: 'legacy_stable_v1' } });
    mcp = `tpl_mcp_at_${randomUUID()}`; refresh = `tpl_mcp_rt_${randomUUID()}`; code = `tpl_mcp_code_${randomUUID()}`;
    await db.mcpOAuthGrant.create({ data: { clientId, tenantId, userId, refreshPolicy: 'legacy_stable_v1',
      accessTokenHash: hashMcpOAuthSecret(mcp), refreshTokenHash: hashMcpOAuthSecret(refresh),
      tokenPrefix: 'tpl_mcp_at', resource, scope: 'mcp:tools',
      accessExpiresAt: new Date(Date.now() + 3_600_000), refreshExpiresAt: new Date(Date.now() + 86_400_000) } });
    await db.mcpOAuthAuthorizationCode.create({ data: { clientId, tenantId, userId,
      codeHash: hashMcpOAuthSecret(code), redirectUri,
      codeChallenge: Buffer.from(hashMcpOAuthSecret(verifier), 'hex').toString('base64url'),
      resource, scope: 'mcp:tools', expiresAt: new Date(Date.now() + 60_000) } });
  }
  return { pat, mcp, async expectRevoked(auth: AuthService) {
    expect((await db.apiToken.findUniqueOrThrow({ where: { id: token.id } })).revokedAt).not.toBeNull();
    await expect(auth.authenticateBearerToken(pat)).rejects.toThrow('Invalid or expired API token');
    if (mcp && refresh && code) {
      expect(await db.mcpOAuthGrant.count({ where: { tenantId, userId, revokedAt: null } })).toBe(0);
      const pending = await db.mcpOAuthAuthorizationCode.findUniqueOrThrow({ where: { codeHash: hashMcpOAuthSecret(code) } });
      expect(pending.consumedAt).not.toBeNull();
      await expect(auth.authenticateBearerToken(mcp)).rejects.toThrow('Invalid or expired AI connection token');
      const oauth = new McpOAuthService(db as never, { recordEvent: async () => undefined } as never);
      for (const input of [
        { grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: redirectUri, code_verifier: verifier, resource },
        { grant_type: 'refresh_token', client_id: clientId, refresh_token: refresh, resource },
      ]) {
        const error = await oauth.exchangeToken(input).then(() => null, (failure: unknown) => failure);
        expect(error).toMatchObject({ status: 400, response: expect.objectContaining({ error: 'invalid_grant' }) });
      }
    }
  } };
}

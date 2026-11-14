import { createHmac, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import type { AuthUser } from './auth.types';
import { isHumanPrincipal } from './auth.types';
import { AuditService } from '../users/audit.service';
import type { RequestAuthContext } from '../common/request-context.service';
import { assertCurrentHumanSession, lockAuthUserActorFence } from './auth-user-fence';
import {
  MCP_ACCESS_TOKEN_PREFIX,
  MCP_CLIENT_ID_PREFIX,
  MCP_REFRESH_TOKEN_PREFIX,
  MCP_SCOPE,
  hashMcpOAuthSecret,
  mcpAuthorizationEndpoint,
  mcpAuthorizationServerUrl,
  mcpResourceUrl,
} from './mcp-oauth.constants';
import type {
  McpAuthorizationDecisionInput,
  McpAuthorizationInput,
  McpClientRegistrationInput,
  McpRevocationInput,
  McpTokenInput,
} from './mcp-oauth.types';

const AUTHORIZATION_CODE_TTL_MS = 5 * 60_000;
const ACCESS_TOKEN_TTL_MS = 60 * 60_000;
const REFRESH_TOKEN_TTL_MS = 90 * 24 * 60 * 60_000;

@Injectable()
export class McpOAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  protectedResourceMetadata() {
    return {
      resource: mcpResourceUrl(),
      authorization_servers: [mcpAuthorizationServerUrl()],
      scopes_supported: [MCP_SCOPE],
      bearer_methods_supported: ['header'],
    };
  }

  authorizationServerMetadata() {
    const issuer = mcpAuthorizationServerUrl();
    return {
      issuer,
      authorization_endpoint: mcpAuthorizationEndpoint(),
      token_endpoint: new URL('/oauth/token', issuer).toString(),
      registration_endpoint: new URL('/oauth/register', issuer).toString(),
      revocation_endpoint: new URL('/oauth/revoke', issuer).toString(),
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
      scopes_supported: [MCP_SCOPE],
    };
  }

  async registerClient(input: McpClientRegistrationInput) {
    this.requireDatabase();
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || typeof input.client_name !== 'string'
      || !Array.isArray(input.redirect_uris)
      || input.redirect_uris.some((uri) => typeof uri !== 'string')
      || (input.grant_types !== undefined && (!Array.isArray(input.grant_types) || input.grant_types.some((v) => typeof v !== 'string')))
      || (input.response_types !== undefined && (!Array.isArray(input.response_types) || input.response_types.some((v) => typeof v !== 'string')))) {
      this.oauthError('invalid_client_metadata', 'Invalid client metadata');
    }
    if (input.application_type !== undefined && input.application_type !== 'native' && input.application_type !== 'web') {
      this.oauthError('invalid_client_metadata', 'application_type must be native or web');
    }
    const clientName = input.client_name?.trim();
    if (!clientName || clientName.length > 120) {
      this.oauthError('invalid_client_metadata', 'client_name is required and must be 120 characters or less');
    }
    const redirectUris = [...new Set(input.redirect_uris ?? [])];
    if (redirectUris.length < 1 || redirectUris.length > 10) {
      this.oauthError('invalid_redirect_uri', 'Provide between 1 and 10 redirect_uris');
    }
    for (const uri of redirectUris) {
      this.assertRedirectUri(uri);
      const url = new URL(uri);
      if (input.application_type === 'web' && (url.protocol !== 'https:'
        || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
        this.oauthError('invalid_redirect_uri', 'Web clients require non-loopback HTTPS redirects');
      }
    }
    if ((input.token_endpoint_auth_method ?? 'none') !== 'none') {
      this.oauthError('invalid_client_metadata', 'Only public PKCE clients are supported');
    }
    const grantTypes = input.grant_types ?? ['authorization_code', 'refresh_token'];
    if (
      !grantTypes.includes('authorization_code') ||
      grantTypes.some((value) => value !== 'authorization_code' && value !== 'refresh_token')
    ) {
      this.oauthError('invalid_client_metadata', 'Unsupported grant type');
    }
    const responseTypes = input.response_types ?? ['code'];
    if (responseTypes.length !== 1 || responseTypes[0] !== 'code') {
      this.oauthError('invalid_client_metadata', 'Only the code response type is supported');
    }

    const clientId = this.secret(MCP_CLIENT_ID_PREFIX);
    await this.prisma.mcpOAuthClient.create({
      data: { clientId, clientName, redirectUris, grantTypes, refreshPolicy: 'rotating_v2' },
    });
    return {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: grantTypes,
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(input.application_type === undefined ? {} : { application_type: input.application_type }),
    };
  }

  async describeAuthorization(input: McpAuthorizationInput) {
    const validated = await this.validateAuthorization(input);
    // Registration is open and the client picks its own name, so the name
    // alone proves nothing (#35). The consent screen shows where the code goes:
    // the redirect host, and whether it stays on the person's own computer.
    const redirect = new URL(validated.redirectUri);
    return {
      clientId: validated.client.clientId,
      clientName: validated.client.clientName,
      clientVerified: false,
      redirectHost: redirect.host,
      redirectLoopback: redirect.protocol === 'http:'
        && ['127.0.0.1', 'localhost', '[::1]'].includes(redirect.hostname),
      redirectUri: validated.redirectUri,
      resource: validated.resource,
      scope: validated.scope,
      state: input.state ?? null,
    };
  }

  async decideAuthorization(actor: AuthUser, input: McpAuthorizationDecisionInput, sessionAuth?: RequestAuthContext) {
    const validated = await this.validateAuthorization(input);
    if (input.approved !== true) {
      return {
        redirectUrl: this.redirectWith(validated.redirectUri, {
          error: 'access_denied',
          iss: mcpAuthorizationServerUrl(),
          state: input.state,
        }),
      };
    }

    const rawCode = this.secret('tpl_mcp_code_');
    await this.prisma.$transaction(async tx => {
      if (!(await lockAuthUserActorFence(tx, actor.tenantId, actor.id))) throw new UnauthorizedException('User not found or inactive');
      const current = await tx.authUser.findFirst({ where: { id: actor.id, tenantId: actor.tenantId } });
      if (!current) throw new UnauthorizedException('User not found or inactive');
      assertCurrentHumanSession(actor, sessionAuth, current);
      await tx.mcpOAuthAuthorizationCode.create({
      data: {
        codeHash: hashMcpOAuthSecret(rawCode),
        clientId: validated.client.clientId,
        tenantId: actor.tenantId,
        userId: actor.id,
        redirectUri: validated.redirectUri,
        codeChallenge: validated.codeChallenge,
        resource: validated.resource,
        scope: validated.scope,
        expiresAt: new Date(Date.now() + AUTHORIZATION_CODE_TTL_MS),
      },
      });
    });
    await this.audit.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'auth.mcp_oauth_authorized',
      entityType: 'mcp_oauth_client',
      entityId: validated.client.id,
      entityLabel: validated.client.clientName,
      detail: { resource: validated.resource, scope: validated.scope },
    });
    return {
      redirectUrl: this.redirectWith(validated.redirectUri, {
        code: rawCode,
        iss: mcpAuthorizationServerUrl(),
        state: input.state,
      }),
    };
  }

  async exchangeToken(input: McpTokenInput) {
    this.requireDatabase();
    if (input.grant_type === 'authorization_code') {
      return this.exchangeAuthorizationCode(input);
    }
    if (input.grant_type === 'refresh_token') {
      return this.exchangeRefreshToken(input);
    }
    this.oauthError('unsupported_grant_type', 'Unsupported grant_type');
  }

  async revokeToken(input: McpRevocationInput): Promise<{ ok: true }> {
    this.requireDatabase();
    if (!input.token) return { ok: true };
    const tokenHash = hashMcpOAuthSecret(input.token);
    const historical = await this.prisma.mcpOAuthTokenHistory.findUnique({ where: { tokenHash } });
    await this.prisma.mcpOAuthGrant.updateMany({
      where: {
        clientId: input.client_id,
        OR: [{ accessTokenHash: tokenHash }, { refreshTokenHash: tokenHash }, ...(historical ? [{ id: historical.grantId }] : [])],
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    });
    return { ok: true };
  }

  async listConnections(actor: AuthUser) {
    this.requireDatabase();
    const grants = await this.prisma.mcpOAuthGrant.findMany({
      where: {
        tenantId: actor.tenantId,
        userId: actor.id,
        revokedAt: null,
        refreshExpiresAt: { gt: new Date() },
      },
      include: { client: true },
      orderBy: { createdAt: 'desc' },
    });
    return {
      resourceUrl: mcpResourceUrl(),
      items: grants.map((grant) => ({
        id: grant.id,
        clientName: grant.client.clientName,
        scope: grant.scope,
        refreshPolicy: grant.refreshPolicy,
        createdAt: grant.createdAt.toISOString(),
        lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
        expiresAt: grant.refreshExpiresAt.toISOString(),
      })),
    };
  }

  async revokeConnection(actor: AuthUser, id: string): Promise<{ ok: true }> {
    this.requireDatabase();
    const result = await this.prisma.mcpOAuthGrant.updateMany({
      where: { id, tenantId: actor.tenantId, userId: actor.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) throw new BadRequestException('AI connection not found');
    await this.audit.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'auth.mcp_oauth_revoked',
      entityType: 'mcp_oauth_grant',
      entityId: id,
      entityLabel: id,
    });
    return { ok: true };
  }

  private async exchangeAuthorizationCode(input: McpTokenInput) {
    const clientId = input.client_id?.trim();
    const rawCode = input.code?.trim();
    const redirectUri = input.redirect_uri?.trim();
    const verifier = input.code_verifier?.trim();
    if (!clientId || !rawCode || !redirectUri || !verifier) {
      this.oauthError('invalid_request', 'client_id, code, redirect_uri, and code_verifier are required');
    }
    const codeHash = hashMcpOAuthSecret(rawCode);
    const known = await this.prisma.mcpOAuthAuthorizationCode.findUnique({
      where: { codeHash },
    });
    if (!known) this.oauthError('invalid_grant', 'Authorization code is invalid, expired, or already used');
    return this.prisma.$transaction(async tx => {
      // Principal first: recovery consumes pending codes and revokes grants
      // behind this same lock, so an admitted exchange cannot escape it.
      if (!(await lockAuthUserActorFence(tx, known.tenantId, known.userId))) {
        this.oauthError('invalid_grant', 'Authorization code is invalid, expired, or already used');
      }
      const code = await tx.mcpOAuthAuthorizationCode.findUnique({
      where: { codeHash },
      include: { user: true, client: true },
    });
    if (
      !code ||
      code.userId !== known.userId || code.tenantId !== known.tenantId ||
      code.clientId !== clientId ||
      code.redirectUri !== redirectUri ||
      !input.resource ||
      code.resource !== input.resource ||
      code.resource !== mcpResourceUrl() ||
      code.consumedAt ||
      code.expiresAt <= new Date() ||
      !code.user.isActive ||
      !isHumanPrincipal(code.user.principalType) ||
      code.user.tenantId !== code.tenantId ||
      this.pkceChallenge(verifier) !== code.codeChallenge
    ) {
      this.oauthError('invalid_grant', 'Authorization code is invalid, expired, or already used');
    }

    const refreshToken = this.secret(MCP_REFRESH_TOKEN_PREFIX);
    const policy = code.client.refreshPolicy;
    const accessToken = policy === 'legacy_stable_v1'
      ? this.accessTokenForRefreshToken(refreshToken) : this.secret(MCP_ACCESS_TOKEN_PREFIX);
    const now = new Date();
    const accessExpiresAt = new Date(now.getTime() + ACCESS_TOKEN_TTL_MS);
    const refreshExpiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_MS);
      const consumed = await tx.mcpOAuthAuthorizationCode.updateMany({
        where: { id: code.id, consumedAt: null, expiresAt: { gt: now } },
        data: { consumedAt: now },
      });
      if (consumed.count !== 1) {
        throw new UnauthorizedException('Authorization code already used');
      }
      const grant = await tx.mcpOAuthGrant.create({
        data: {
          clientId,
          tenantId: code.tenantId,
          userId: code.userId,
          refreshPolicy: policy,
          accessTokenHash: hashMcpOAuthSecret(accessToken),
          refreshTokenHash: hashMcpOAuthSecret(refreshToken),
          tokenPrefix: accessToken.slice(0, 24),
          resource: code.resource,
          scope: code.scope,
          accessExpiresAt,
          refreshExpiresAt,
        },
      });
      if (policy === 'rotating_v2') {
        await tx.mcpOAuthTokenHistory.create({ data: {
          grantId: grant.id, tokenHash: hashMcpOAuthSecret(refreshToken), kind: 'refresh', expiresAt: refreshExpiresAt,
        } });
      }
      return this.tokenResponse(accessToken, refreshToken, code.scope);
    });
  }

  private async exchangeRefreshToken(input: McpTokenInput) {
    const clientId = input.client_id?.trim();
    const rawRefresh = input.refresh_token?.trim();
    if (!clientId || !rawRefresh) {
      this.oauthError('invalid_request', 'client_id and refresh_token are required');
    }
    const grant = await this.prisma.mcpOAuthGrant.findUnique({
      where: { refreshTokenHash: hashMcpOAuthSecret(rawRefresh) },
      include: { user: true },
    });
    if (grant?.refreshPolicy === 'rotating_v2' || !grant) {
      return this.exchangeRotatingRefresh(clientId, rawRefresh, input.resource);
    }
    return this.prisma.$transaction(async tx => {
      if (!(await lockAuthUserActorFence(tx, grant.tenantId, grant.userId))) {
        this.oauthError('invalid_grant', 'Refresh token is invalid or expired');
      }
      const current = await tx.mcpOAuthGrant.findUnique({ where: { id: grant.id }, include: { user: true } });
    if (
      !current || current.refreshPolicy !== 'legacy_stable_v1' ||
      current.userId !== grant.userId || current.tenantId !== grant.tenantId ||
      current.clientId !== clientId ||
      !input.resource ||
      current.resource !== input.resource ||
      current.resource !== mcpResourceUrl() ||
      current.revokedAt ||
      current.refreshExpiresAt <= new Date() ||
      !current.user.isActive ||
      !isHumanPrincipal(current.user.principalType) ||
      current.user.tenantId !== current.tenantId
    ) {
      this.oauthError('invalid_grant', 'Refresh token is invalid or expired');
    }
    // Public MCP clients such as OpenClaw may perform overlapping refreshes or
    // keep using the access token that was valid immediately before refresh.
    // Keep both tokens stable for the lifetime of the grant and use refresh
    // only to extend the short access-token lease. The refresh token remains
    // revocable and still expires independently after 90 days.
    const accessToken = this.accessTokenForRefreshToken(rawRefresh);
    const rotated = await tx.mcpOAuthGrant.updateMany({
      where: {
        id: current.id,
        refreshTokenHash: hashMcpOAuthSecret(rawRefresh),
        revokedAt: null,
        refreshExpiresAt: { gt: new Date() },
      },
      data: {
        accessTokenHash: hashMcpOAuthSecret(accessToken),
        tokenPrefix: accessToken.slice(0, 24),
        accessExpiresAt: new Date(Date.now() + ACCESS_TOKEN_TTL_MS),
      },
    });
    if (rotated.count !== 1) this.oauthError('invalid_grant', 'Refresh token is invalid or expired');
    return this.tokenResponse(accessToken, rawRefresh, current.scope);
    });
  }

  private async exchangeRotatingRefresh(clientId: string, rawRefresh: string, resource: string | undefined) {
    const tokenHash = hashMcpOAuthSecret(rawRefresh);
    const known = await this.prisma.mcpOAuthTokenHistory.findUnique({ where: { tokenHash } });
    if (!known || known.kind !== 'refresh') this.oauthError('invalid_grant', 'Refresh token is invalid or expired');
    const owner = await this.prisma.mcpOAuthGrant.findUnique({ where: { id: known.grantId } });
    if (!owner) this.oauthError('invalid_grant', 'Refresh token is invalid or expired');
    const result = await this.prisma.$transaction(async (tx) => {
      if (!(await lockAuthUserActorFence(tx, owner.tenantId, owner.userId))) return null;
      // Same row lock as native UPDATE/revoke, retained through spent-history write.
      await tx.$queryRaw`SELECT id FROM mcp_oauth_grants WHERE id = ${known.grantId}::uuid FOR UPDATE`;
      const grant = await tx.mcpOAuthGrant.findUnique({ where: { id: known.grantId }, include: { user: true } });
      const entry = await tx.mcpOAuthTokenHistory.findUnique({ where: { tokenHash } });
      const now = new Date();
      if (!grant || !entry || grant.refreshPolicy !== 'rotating_v2' || grant.clientId !== clientId
        || grant.userId !== owner.userId || grant.tenantId !== owner.tenantId
        || !resource || grant.resource !== resource || resource !== mcpResourceUrl()
        || grant.revokedAt || grant.refreshExpiresAt <= now || !grant.user.isActive
        || !isHumanPrincipal(grant.user.principalType) || grant.user.tenantId !== grant.tenantId) return null;
      if (entry.spentAt || grant.refreshTokenHash !== tokenHash) {
        // Return normally so revocation COMMITs before invalid_grant is thrown.
        await tx.mcpOAuthGrant.update({ where: { id: grant.id }, data: { revokedAt: now } });
        return null;
      }
      const refreshToken = this.secret(MCP_REFRESH_TOKEN_PREFIX);
      const accessToken = this.secret(MCP_ACCESS_TOKEN_PREFIX);
      await tx.mcpOAuthTokenHistory.create({ data: {
        grantId: grant.id, tokenHash: grant.accessTokenHash, kind: 'access', expiresAt: grant.accessExpiresAt,
      } });
      await tx.mcpOAuthTokenHistory.update({ where: { tokenHash }, data: { spentAt: now } });
      await tx.mcpOAuthTokenHistory.create({ data: {
        grantId: grant.id, tokenHash: hashMcpOAuthSecret(refreshToken), kind: 'refresh', expiresAt: grant.refreshExpiresAt,
      } });
      await tx.mcpOAuthGrant.update({ where: { id: grant.id }, data: {
        refreshTokenHash: hashMcpOAuthSecret(refreshToken), accessTokenHash: hashMcpOAuthSecret(accessToken),
        tokenPrefix: accessToken.slice(0, 24), accessExpiresAt: new Date(now.getTime() + ACCESS_TOKEN_TTL_MS),
      } });
      return this.tokenResponse(accessToken, refreshToken, grant.scope);
    });
    if (!result) this.oauthError('invalid_grant', 'Refresh token is invalid or expired; reconnect if a refresh response was lost');
    return result;
  }

  private async validateAuthorization(input: McpAuthorizationInput) {
    this.requireDatabase();
    if (input.response_type !== 'code') this.oauthError('unsupported_response_type', 'Only response_type=code is supported');
    if (!input.client_id || !input.redirect_uri) this.oauthError('invalid_request', 'client_id and redirect_uri are required');
    if (!input.code_challenge || input.code_challenge_method !== 'S256') {
      this.oauthError('invalid_request', 'PKCE with code_challenge_method=S256 is required');
    }
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(input.code_challenge)) {
      this.oauthError('invalid_request', 'Invalid PKCE code_challenge');
    }
    const client = await this.prisma.mcpOAuthClient.findUnique({ where: { clientId: input.client_id } });
    if (!client) this.oauthError('unauthorized_client', 'Unknown client_id');
    if (!client.redirectUris.includes(input.redirect_uri)) this.oauthError('invalid_request', 'redirect_uri is not registered');
    if (!input.resource) this.oauthError('invalid_target', 'resource is required');
    const resource = input.resource;
    if (resource !== mcpResourceUrl()) this.oauthError('invalid_target', 'Unsupported resource');
    const scope = input.scope?.trim() || MCP_SCOPE;
    if (scope !== MCP_SCOPE) this.oauthError('invalid_scope', `Only ${MCP_SCOPE} is supported`);
    return { client, redirectUri: input.redirect_uri, codeChallenge: input.code_challenge, resource, scope };
  }

  private assertRedirectUri(value: string): void {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      this.oauthError('invalid_redirect_uri', 'redirect_uris must contain absolute URLs');
    }
    const isLoopback =
      url.protocol === 'http:' &&
      (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]');
    if (url.username || url.password || url.hash || (url.protocol !== 'https:' && !isLoopback)) {
      this.oauthError('invalid_redirect_uri', 'Redirect URIs must use HTTPS, except loopback native clients');
    }
  }

  private tokenResponse(accessToken: string, refreshToken: string, scope: string) {
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
      refresh_token: refreshToken,
      scope,
    };
  }

  private redirectWith(uri: string, values: Record<string, string | undefined>): string {
    const url = new URL(uri);
    for (const [key, value] of Object.entries(values)) if (value) url.searchParams.set(key, value);
    return url.toString();
  }

  private pkceChallenge(verifier: string): string {
    return Buffer.from(hashMcpOAuthSecret(verifier), 'hex').toString('base64url');
  }

  private secret(prefix: string): string {
    return `${prefix}${randomBytes(32).toString('base64url')}`;
  }

  private accessTokenForRefreshToken(refreshToken: string): string {
    const secret = process.env.AUTH_SESSION_SECRET;
    if (!secret) throw new Error('AUTH_SESSION_SECRET is not set');
    return `${MCP_ACCESS_TOKEN_PREFIX}${createHmac('sha256', secret)
      .update(`mcp-oauth-access:v1:${refreshToken}`)
      .digest('base64url')}`;
  }

  private requireDatabase(): void {
    if (!this.prisma.connectionEnabled) throw new BadRequestException('Database connection required for AI connections');
  }

  private oauthError(error: string, description: string): never {
    throw new HttpException({ error, error_description: description }, HttpStatus.BAD_REQUEST);
  }
}

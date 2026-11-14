import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { AuditService } from '../users/audit.service';
import { AuthService } from './auth.service';
import { isHumanPrincipal, type AuthUser } from './auth.types';
import { withAuthIdentityLocks } from './auth-identity-boundary';
import type { UserCredentialKind, UserCredentialsSummary } from './user-credentials.types';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class UserCredentialsService {
  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly context: TenantContextService,
    private readonly profile: DeploymentProfileService,
  ) {}

  private async withOwner<T>(targetId: string, actor: AuthUser, work: (tx: Prisma.TransactionClient, currentActor: AuthUser, ownerId: string) => Promise<T>): Promise<T> {
    if (!this.db.connectionEnabled) throw new ServiceUnavailableException('Database required for credential administration');
    if (!isHumanPrincipal(actor.principalType) || actor.portalCompanyId || actor.portalRole || !actor.permissions.includes('users.manage')) {
      throw new ForbiddenException('Credential administration unavailable');
    }
    if (!actor.tenantId || !uuid.test(actor.id) || !uuid.test(targetId)) throw new BadRequestException('Invalid credential scope');
    const actorId = actor.id.toLowerCase(), ownerId = targetId.toLowerCase();
    if (actorId === ownerId) throw new ForbiddenException('Use your personal credential settings');
    this.profile.assertTenantAllowed(actor.tenantId);
    try {
      return await withAuthIdentityLocks(this.db, actor.tenantId, actorId, ownerId, null, async tx => {
        const current = await tx.authUser.findFirst({ where: { id: actorId, tenantId: actor.tenantId } });
        const currentActor = current ? this.auth.identityActorFromRecord(current) : null;
        if (!current?.isActive || current.principalType !== 'human' || current.portalCompanyId || current.portalRole || !currentActor?.permissions.includes('users.manage')) {
          throw new ForbiddenException('Credential administration unavailable');
        }
        const owner = await tx.authUser.findFirst({ where: { id: ownerId, tenantId: actor.tenantId } });
        if (!owner || owner.principalType !== 'human' || owner.portalCompanyId || owner.portalRole) throw new NotFoundException('Employee not found');
        return work(tx, currentActor, ownerId);
      });
    } catch (error) {
      if (error instanceof ConflictException && error.message === 'Identity actor or target unavailable') throw new NotFoundException('Employee not found');
      throw error;
    }
  }

  async list(targetId: string, actor: AuthUser): Promise<UserCredentialsSummary> {
    return this.withOwner(targetId, actor, async (tx, _currentActor, ownerId) => {
      const personalTokens = await tx.apiToken.findMany({
        where: { tenantId: actor.tenantId, userId: ownerId },
        select: { id: true, name: true, prefix: true, createdAt: true, lastUsedAt: true, expiresAt: true, revokedAt: true },
        orderBy: { createdAt: 'desc' },
      });
      const mcpConnections = await tx.mcpOAuthGrant.findMany({
        where: { tenantId: actor.tenantId, userId: ownerId, revokedAt: null, refreshExpiresAt: { gt: new Date() } },
        select: { id: true, scope: true, refreshPolicy: true, createdAt: true, lastUsedAt: true, refreshExpiresAt: true, client: { select: { clientName: true } } },
        orderBy: { createdAt: 'desc' },
      });
      return {
        userId: ownerId,
        personalTokens: personalTokens.map(token => ({ id: token.id, name: token.name, prefix: token.prefix,
          createdAt: token.createdAt.toISOString(), lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
          expiresAt: token.expiresAt.toISOString(), revokedAt: token.revokedAt?.toISOString() ?? null })),
        mcpConnections: mcpConnections.map(grant => ({ id: grant.id, clientName: grant.client.clientName, scope: grant.scope,
          refreshPolicy: grant.refreshPolicy, createdAt: grant.createdAt.toISOString(), lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
          expiresAt: grant.refreshExpiresAt.toISOString() })),
      };
    });
  }

  async revoke(targetId: string, kind: UserCredentialKind, credentialId: string, actor: AuthUser): Promise<{ ok: true }> {
    if (!uuid.test(credentialId)) throw new BadRequestException('Invalid credential id');
    await this.withOwner(targetId, actor, async (tx, currentActor, ownerId) => {
      const where = { id: credentialId.toLowerCase(), tenantId: actor.tenantId, userId: ownerId, revokedAt: null };
      const data = { revokedAt: new Date() };
      const result = kind === 'personal-tokens' ? await tx.apiToken.updateMany({ where, data }) : await tx.mcpOAuthGrant.updateMany({ where, data });
      if (result.count !== 1) throw new NotFoundException('Credential not found');
      await this.context.run(actor.tenantId, () => this.audit.recordEventDurably({
        actorUserId: currentActor.id, actorLogin: currentActor.login,
        action: kind === 'personal-tokens' ? 'auth.api_token_revoked' : 'auth.mcp_oauth_revoked',
        entityType: kind === 'personal-tokens' ? 'api_token' : 'mcp_oauth_grant', entityId: where.id,
        detail: { ownerUserId: ownerId },
      }, randomUUID(), tx));
    });
    this.audit.invalidateCache();
    return { ok: true };
  }
}

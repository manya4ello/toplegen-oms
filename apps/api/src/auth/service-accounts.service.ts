import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import type { RequestAuthContext } from '../common/request-context.service';
import type { CreateApiTokenRequest } from './api-token.types';
import { AuthService } from './auth.service';
import { normalizeAuthIdentifier } from './auth-identity-boundary';
import { DEFAULT_ROLE_CATALOG, SERVICE_AGENT_ROLE } from './auth.seed';
import type { AuthUser, PermissionCode } from './auth.types';
import type {
  CreateServiceAccountRequest,
  ServiceAccountSummary,
} from './service-accounts.types';

const LOGIN_PATTERN = /^[a-z0-9][a-z0-9._-]{2,63}$/;

export function serviceAgentPermissions(): PermissionCode[] {
  const role = DEFAULT_ROLE_CATALOG.find((r) => r.code === SERVICE_AGENT_ROLE);
  return [...(role?.permissions ?? [])];
}

/** Accounts of principalType=service: no password, no invitation, no sign-in. */
@Injectable()
export class ServiceAccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: AuthUser): Promise<{ items: ServiceAccountSummary[] }> {
    this.requireDatabase();
    const rows = await this.prisma.authUser.findMany({
      where: { tenantId: actor.tenantId, principalType: 'service' },
      orderBy: { login: 'asc' },
    });
    const items = await Promise.all(
      rows.map(async (row) => ({
        ...this.summary(row),
        tokens: (await this.auth.listApiTokens(this.owner(row))).items,
      })),
    );
    return { items };
  }

  async create(
    actor: AuthUser,
    input: CreateServiceAccountRequest,
  ): Promise<ServiceAccountSummary> {
    this.requireDatabase();
    const displayName = input?.displayName?.trim();
    const login = await normalizeAuthIdentifier(this.prisma, input?.login ?? '');
    if (!login || !LOGIN_PATTERN.test(login) || !displayName) {
      throw new BadRequestException({
        message:
          'A login of 3-64 latin letters, digits, dots, dashes or underscores and a display name are required',
        code: 'SERVICE_ACCOUNT_INVALID',
      });
    }
    const row = await this.auth.createServicePrincipalRecord({
      id: randomUUID(),
      tenantId: actor.tenantId,
      login,
      displayName,
      permissions: serviceAgentPermissions(),
    });
    await this.audit.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'auth.service_account_created',
      entityType: 'auth_user',
      entityId: row.id,
      entityLabel: row.login,
      detail: { roles: [SERVICE_AGENT_ROLE] },
    });
    return { ...this.summary(row), tokens: [] };
  }

  async setActive(actor: AuthUser, id: string, isActive: unknown) {
    this.requireDatabase();
    if (typeof isActive !== 'boolean') {
      throw new BadRequestException('isActive must be true or false');
    }
    const row = await this.requireAccount(actor, id);
    const updated = await this.prisma.authUser.update({
      where: { id: row.id },
      data: {
        isActive,
        disabledAt: isActive ? null : new Date(),
        authorizationEpoch: { increment: 1 },
      },
    });
    await this.audit.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: isActive
        ? 'auth.service_account_activated'
        : 'auth.service_account_deactivated',
      entityType: 'auth_user',
      entityId: row.id,
      entityLabel: row.login,
    });
    return this.summary(updated);
  }

  async issueToken(actor: AuthUser, id: string, input: CreateApiTokenRequest, sessionAuth: RequestAuthContext | undefined) {
    this.requireDatabase();
    const row = await this.requireAccount(actor, id);
    if (!row.isActive) {
      throw new BadRequestException('Service account is deactivated');
    }
    return this.auth.createApiToken(this.owner(row), input, actor, sessionAuth);
  }

  async rotateToken(actor: AuthUser, id: string, tokenId: string, sessionAuth: RequestAuthContext | undefined) {
    this.requireDatabase();
    const row = await this.requireAccount(actor, id);
    return this.auth.rotateApiToken(this.owner(row), tokenId, actor, sessionAuth);
  }

  async revokeToken(actor: AuthUser, id: string, tokenId: string) {
    this.requireDatabase();
    const row = await this.requireAccount(actor, id);
    return this.auth.revokeApiToken(this.owner(row), tokenId, actor);
  }

  private requireDatabase(): void {
    if (!this.prisma.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for service accounts',
      );
    }
  }

  private async requireAccount(actor: AuthUser, id: string) {
    const row = await this.prisma.authUser.findFirst({
      where: { id, tenantId: actor.tenantId, principalType: 'service' },
    });
    if (!row) throw new NotFoundException('Service account not found');
    return row;
  }

  private owner(row: {
    id: string;
    tenantId: string;
    login: string;
    displayName: string;
  }): AuthUser {
    return {
      id: row.id,
      tenantId: row.tenantId,
      login: row.login,
      displayName: row.displayName,
      roles: [SERVICE_AGENT_ROLE],
      permissions: serviceAgentPermissions(),
      principalType: 'service',
    };
  }

  private summary(row: {
    id: string;
    login: string;
    displayName: string;
    isActive: boolean;
    createdAt: Date;
  }): ServiceAccountSummary {
    return {
      id: row.id,
      login: row.login,
      displayName: row.displayName,
      isActive: row.isActive,
      roles: [SERVICE_AGENT_ROLE],
      permissions: serviceAgentPermissions(),
      createdAt: row.createdAt.toISOString(),
      tokens: [],
    };
  }
}

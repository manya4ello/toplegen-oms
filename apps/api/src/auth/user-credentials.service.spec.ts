import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { UserCredentialsService } from './user-credentials.service';
import type { AuthUser } from './auth.types';

const actorId = 'a1000000-0000-4000-8000-000000000001';
const ownerId = '20000000-0000-4000-8000-000000000002';
const tokenId = '30000000-0000-4000-8000-000000000003';
const tenantId = 'synthetic-credentials';
const now = new Date('2026-11-07T12:00:00Z');
const actor: AuthUser = { id: actorId, tenantId, login: 'admin', displayName: 'Admin', principalType: 'human', roles: [], permissions: ['users.manage'] };

function fixture() {
  const rows = [
    { ...actor, isActive: true, permissionsJson: ['users.manage'], portalCompanyId: null, portalRole: null },
    { ...actor, id: ownerId, login: 'owner', isActive: true, permissionsJson: [], portalCompanyId: null, portalRole: null },
  ];
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: actorId }]),
    authUser: { findFirst: jest.fn(async ({ where }) => rows.find(row => row.id === where.id && row.tenantId === where.tenantId) ?? null) },
    apiToken: {
      findMany: jest.fn().mockResolvedValue([{ id: tokenId, name: 'Integration', prefix: 'tpl_pat_display', createdAt: now, lastUsedAt: null, expiresAt: now, revokedAt: null, tokenHash: 'hidden-pat-hash' }]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    mcpOAuthGrant: {
      findMany: jest.fn().mockResolvedValue([{ id: tokenId, client: { clientName: 'Unverified client', clientId: 'hidden-client-id' }, scope: 'toplegen', refreshPolicy: 'rotating_v2', createdAt: now, lastUsedAt: now, refreshExpiresAt: now, accessTokenHash: 'hidden-access-hash', refreshTokenHash: 'hidden-refresh-hash', tokenHistory: ['hidden-history'] }]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const db = { connectionEnabled: true, $transaction: jest.fn(async work => work(tx)) };
  const audit = { recordEventDurably: jest.fn().mockResolvedValue({}), invalidateCache: jest.fn() };
  const auth = { identityActorFromRecord: jest.fn(row => ({ ...actor, ...row, permissions: row.permissionsJson })) };
  const profile = { assertTenantAllowed: jest.fn() };
  const context = { run: jest.fn((_tenantId, work) => work()) };
  const service = new UserCredentialsService(db as never, auth as never, audit as never, context as never, profile as never);
  return { service, db, tx, rows, audit, profile };
}

describe('employee credential administration', () => {
  it('lists only safe summaries for the requested owner in the current company', async () => {
    const { service, tx } = fixture();
    const result = await service.list(ownerId, actor);
    expect(result).toEqual({ userId: ownerId,
      personalTokens: [{ id: tokenId, name: 'Integration', prefix: 'tpl_pat_display', createdAt: now.toISOString(), lastUsedAt: null, expiresAt: now.toISOString(), revokedAt: null }],
      mcpConnections: [{ id: tokenId, clientName: 'Unverified client', scope: 'toplegen', refreshPolicy: 'rotating_v2', createdAt: now.toISOString(), lastUsedAt: now.toISOString(), expiresAt: now.toISOString() }],
    });
    expect(JSON.stringify(result)).not.toMatch(/hidden|Hash|tokenHistory|clientId|session/);
    expect(tx.apiToken.findMany.mock.calls[0][0].where).toEqual({ tenantId, userId: ownerId });
    expect(tx.mcpOAuthGrant.findMany.mock.calls[0][0].where).toMatchObject({ tenantId, userId: ownerId, revokedAt: null, refreshExpiresAt: { gt: expect.any(Date) } });
  });

  it.each(['personal-tokens', 'mcp-connections'] as const)('durably revokes one %s credential and records the real admin and owner', async kind => {
    const { service, tx, audit, rows } = fixture();
    rows[0].login = 'current-admin-login';
    await expect(service.revoke(ownerId, kind, tokenId, actor)).resolves.toEqual({ ok: true });
    const write = kind === 'personal-tokens' ? tx.apiToken.updateMany : tx.mcpOAuthGrant.updateMany;
    const untouched = kind === 'personal-tokens' ? tx.mcpOAuthGrant.updateMany : tx.apiToken.updateMany;
    expect(write).toHaveBeenCalledWith({ where: { id: tokenId, tenantId, userId: ownerId, revokedAt: null }, data: { revokedAt: expect.any(Date) } });
    expect(untouched).not.toHaveBeenCalled();
    expect(audit.recordEventDurably).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: actorId, actorLogin: 'current-admin-login', entityId: tokenId, detail: { ownerUserId: ownerId } }), expect.any(String), tx);
    expect(audit.invalidateCache).toHaveBeenCalledTimes(1);
  });

  it.each(['personal-tokens', 'mcp-connections'] as const)('does not audit or succeed for missing, revoked or wrong-owner %s credentials', async kind => {
    const { service, tx, audit } = fixture();
    tx.apiToken.updateMany.mockResolvedValue({ count: 0 });
    tx.mcpOAuthGrant.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.revoke(ownerId, kind, tokenId, actor)).rejects.toBeInstanceOf(NotFoundException);
    expect(audit.recordEventDurably).not.toHaveBeenCalled();
  });

  it.each([
    { permissions: [] }, { principalType: 'service' }, { principalType: 'ai' }, { portalCompanyId: 'portal-company' }, { portalRole: 'customer' },
  ])('refuses ineligible request actor %j before reading credentials', async overrides => {
    const { service, db } = fixture();
    await expect(service.list(ownerId, { ...actor, ...overrides } as AuthUser)).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    { isActive: false }, { principalType: 'service' }, { principalType: 'ai' }, { permissionsJson: [] }, { portalCompanyId: 'portal-company' },
  ])('rechecks current actor authority under locks after admission: %j', async overrides => {
    const { service, tx, rows } = fixture();
    Object.assign(rows[0], overrides);
    await expect(service.revoke(ownerId, 'personal-tokens', tokenId, actor)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.apiToken.updateMany).not.toHaveBeenCalled();
  });

  it.each([{ principalType: 'service' }, { principalType: 'ai' }, { portalCompanyId: 'portal-company' }, { tenantId: 'other-company' }])('refuses a non-employee owner %j', async overrides => {
    const { service, tx, rows } = fixture();
    Object.assign(rows[1], overrides);
    await expect(service.list(ownerId, actor)).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.apiToken.findMany).not.toHaveBeenCalled();
  });

  it('refuses self, including UUID casing, so bearer auth cannot bypass the personal token route', async () => {
    const { service, db } = fixture();
    await expect(service.list(actorId, actor)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.revoke(actorId.toUpperCase(), 'personal-tokens', tokenId, actor)).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('fails closed without a database and rejects malformed UUID scope', async () => {
    const { service, db } = fixture();
    await expect(service.list('invalid', actor)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.revoke(ownerId, 'personal-tokens', 'invalid', actor)).rejects.toBeInstanceOf(BadRequestException);
    db.connectionEnabled = false;
    await expect(service.list(ownerId, actor)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('propagates durable audit failure instead of reporting a successful revoke', async () => {
    const { service, audit } = fixture();
    audit.recordEventDurably.mockRejectedValue(new Error('synthetic audit failure'));
    await expect(service.revoke(ownerId, 'personal-tokens', tokenId, actor)).rejects.toThrow('synthetic audit failure');
    expect(audit.invalidateCache).not.toHaveBeenCalled();
  });
});

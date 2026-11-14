import { assertRetentionRunFence, type RetentionRunFence } from './retention-run-fence';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { lockAuthUserActorFence } from '../auth/auth-user-fence';
import { lockPortalUserFence } from '../portal/portal-user-fence';
import { RETENTION_POLICY_VERSION } from './retention-category-policy';

const DAY = 86400000;
/** Closed list: neither table names nor SQL predicates come from the caller. */
const TABLES = {
  reset: 'password_reset_tokens', auth_invite: 'auth_users', portal_invite: 'portal_user_tenants',
  oauth_code: 'mcp_oauth_authorization_codes', api_token: 'api_tokens', portal_token: 'portal_api_tokens',
  oauth_grant: 'mcp_oauth_grants', email_oauth: 'email_oauth_authorizations', telegram: 'portal_telegram_challenges',
} as const;
export type CredentialSource = keyof typeof TABLES;
export const CREDENTIAL_SOURCES = Object.keys(TABLES) as CredentialSource[];
type Row = Record<string, unknown> & { id: string };
export interface CredentialCandidate {
  source: CredentialSource; id: string; categoryId: 'one_time_credentials' | 'telegram_candidates' | 'credential_history';
  fingerprint: string; eligible: boolean; reason: string; deadline: string | null;
}
function date(value: unknown): number | null {
  if (typeof value !== 'string' && !(value instanceof Date)) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}
function first(...values: unknown[]): number | null {
  const times = values.map(date).filter((v): v is number => v !== null);
  return times.length ? Math.min(...times) : null;
}
function fingerprint(row: Row): string {
  return createHash('sha256').update(JSON.stringify(row, Object.keys(row).sort())).digest('hex');
}

/** Internal adapter. No route, timer or activation is added by this unit. */
@Injectable()
export class RetentionCredentialsService {
  constructor(private readonly prisma: PrismaService) {}

  private validate(tenantId: string, source: CredentialSource) {
    if (!tenantId?.trim() || !Object.prototype.hasOwnProperty.call(TABLES, source)) throw new BadRequestException('Invalid credential retention scope');
  }

  private scope(source: CredentialSource, tenantId: string): Prisma.Sql {
    if (source === 'reset') return Prisma.sql`(
      (r."userType" = 'auth_user' AND EXISTS (SELECT 1 FROM auth_users u WHERE u.id::text = r."userId" AND u."tenantId" = ${tenantId})) OR
      (r."userType" = 'portal_user' AND EXISTS (SELECT 1 FROM portal_user_tenants m WHERE m."portalUserId"::text = r."userId" AND m."tenantId"::text = ${tenantId})))`;
    return Prisma.sql`r."tenantId"::text = ${tenantId}`;
  }

  private async rows(db: Prisma.TransactionClient, tenantId: string, source: CredentialSource, after: string | null, take: number, id?: string): Promise<Row[]> {
    const table = Prisma.raw(TABLES[source]);
    const extra = source === 'reset'
      ? Prisma.sql`, CASE WHEN r."userType" = 'portal_user' THEN EXISTS (SELECT 1 FROM portal_user_tenants m WHERE m."portalUserId"::text = r."userId" AND m."tenantId"::text <> ${tenantId}) ELSE false END AS "sharedIdentity"`
      : source === 'oauth_grant'
        ? Prisma.sql`, (SELECT max(h."expiresAt") FROM mcp_oauth_token_history h WHERE h."grantId" = r.id) AS "historyExpiresAt"`
        : Prisma.empty;
    // JSON stays internal. Reports carry only stable identifiers, digest and reason.
    const result = await db.$queryRaw<Array<{ row: Row }>>(Prisma.sql`
      SELECT to_jsonb(s) AS row FROM (SELECT r.* ${extra} FROM ${table} r
      WHERE ${this.scope(source, tenantId)}
        ${id ? Prisma.sql`AND r.id::text = ${id}` : Prisma.empty}
        ${after ? Prisma.sql`AND r.id > ${after}::uuid` : Prisma.empty}
      ORDER BY r.id LIMIT ${take}) s`);
    return result.map(item => item.row);
  }

  private assess(source: CredentialSource, row: Row, now: Date): CredentialCandidate {
    const history = ['api_token', 'portal_token', 'oauth_grant', 'email_oauth'].includes(source);
    const categoryId = source === 'telegram' ? 'telegram_candidates' : history ? 'credential_history' : 'one_time_credentials';
    const result: CredentialCandidate = { source, id: row.id, categoryId, fingerprint: fingerprint(row), eligible: false, reason: 'active', deadline: null };
    const marker = source === 'reset' ? row.token : source === 'oauth_code' ? row.codeHash : source === 'oauth_grant' ? row.refreshTokenHash : source === 'email_oauth' ? row.stateHash : row.tokenHash;
    if (source === 'email_oauth' && row.stateHash === createHash('sha256').update(`retired:${row.id}`).digest('hex')) return { ...result, reason: 'already_minimized' };
    if (typeof marker === 'string' && marker.startsWith('retired:')) return { ...result, reason: 'already_minimized' };
    let terminal: number | null = null;
    const time = now.getTime();
    if (source === 'reset') {
      if (row.sharedIdentity) return { ...result, reason: 'shared_identity' };
      if (row.recoveryGrantHash && (!row.recoveryExpiresAt || (date(row.recoveryExpiresAt) ?? Infinity) > time)) return { ...result, reason: 'recovery_window' };
      terminal = first(row.usedAt, row.expiresAt);
    } else if (source === 'auth_invite' || source === 'portal_invite') {
      if (!row.inviteToken || String(row.inviteToken).startsWith('retired:')) return { ...result, reason: 'already_minimized' };
      terminal = date(row.inviteExpiresAt);
    } else if (source === 'oauth_code') {
      terminal = first(row.consumedAt, row.expiresAt);
    } else if (source === 'telegram') {
      if (row.payloadClearedAt) return { ...result, reason: 'already_minimized' };
      if (!['pending', 'candidate', 'confirmed', 'revoked'].includes(String(row.state))) return { ...result, reason: 'unknown_state' };
      if (['confirmed', 'revoked'].includes(String(row.state)) && !row.terminalAt) return { ...result, reason: 'unknown_terminal_date' };
      terminal = first(row.terminalAt, row.expiresAt);
    } else if (source === 'oauth_grant') {
      const access = date(row.accessExpiresAt), refresh = date(row.refreshExpiresAt);
      if (access === null || refresh === null || !['rotating_v2', 'legacy_stable_v1'].includes(String(row.refreshPolicy))) return { ...result, reason: 'unknown_grant_window' };
      // A revocation does not shorten dependent access/reuse protection.
      terminal = Math.max(access, refresh, date(row.historyExpiresAt) ?? 0, date(row.revokedAt) ?? 0);
    } else if (source === 'email_oauth') {
      if (!['COMPLETED', 'DENIED', 'FAILED', 'EXPIRED'].includes(String(row.status))) return { ...result, reason: 'active_or_unknown_authorization' };
      if ((date(row.leaseExpiresAt) ?? 0) > time) return { ...result, reason: 'active_lease' };
      const completed = date(row.completedAt), expires = date(row.expiresAt);
      terminal = completed === null || expires === null ? null : Math.max(completed, expires);
    } else {
      const expires = date(row.expiresAt);
      terminal = expires === null ? null : Math.max(expires, date(row.revokedAt) ?? 0);
    }
    if (terminal === null) return { ...result, reason: 'unknown_terminal_date' };
    const deadline = terminal + (history ? 90 : 1) * DAY;
    return { ...result, deadline: new Date(deadline).toISOString(), eligible: deadline <= time, reason: deadline <= time ? 'eligible' : 'retention_window' };
  }

  private async held(db: Prisma.TransactionClient, tenantId: string, candidate: CredentialCandidate, row: Row): Promise<boolean> {
    const principal = candidate.source === 'reset' ? row.userType === 'portal_user' ? 'portal_user' : 'auth_user'
      : candidate.source === 'portal_invite' || candidate.source === 'portal_token' || candidate.source === 'telegram' ? 'portal_user' : 'auth_user';
    const principalId = candidate.source === 'auth_invite' ? row.id : row.portalUserId ?? row.userId ?? row.actorUserId;
    // Use SQL explicitly: global identities must not have memberships hidden by the Prisma tenant guard.
    const found = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM retention_holds WHERE "tenantId" = ${tenantId} AND "releasedAt" IS NULL
      AND ("categoryId" IS NULL OR ("categoryId" = ${candidate.categoryId} AND (
        "subjectType" IS NULL OR ("subjectType" = ${candidate.source} AND "subjectId" = ${candidate.id}) OR
        ("subjectType" = ${principal} AND "subjectId" = ${String(principalId ?? '')})))) LIMIT 1`);
    return found.length !== 0;
  }

  async preview(tenantId: string, source: CredentialSource, after: string | null = null, limit = 50, now = new Date()) {
    this.validate(tenantId, source);
    if (!Number.isFinite(now.getTime()) || !Number.isInteger(limit) || limit < 1 || limit > 100 || (after && !/^[a-f0-9-]{36}$/i.test(after))) throw new BadRequestException('Invalid credential page');
    const rows = await this.rows(this.prisma, tenantId, source, after, limit + 1);
    const items: CredentialCandidate[] = [];
    for (const row of rows.slice(0, limit)) {
      const candidate = this.assess(source, row, now);
      items.push(await this.held(this.prisma, tenantId, candidate, row) ? { ...candidate, eligible: false, reason: 'hold' } : candidate);
    }
    return { items, nextCursor: rows.length > limit ? items[items.length - 1]!.id : null,
      // Installation-level staff have no tenant ownership and are never swept by a tenant policy.
      exclusions: source === 'reset' ? ['internal_staff_requires_installation_policy'] : [] };
  }

  /** Caller supplies the reviewed policy revision. Every check is repeated under native writer fences. */
  async cleanup(tenantId: string, expected: CredentialCandidate, policyRevision: number, now = new Date(), fence?: RetentionRunFence): Promise<{ status: string; id: string }> {
    this.validate(tenantId, expected.source);
    if (!Number.isFinite(now.getTime())) throw new BadRequestException('Invalid cleanup time');
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`retention-policy:${tenantId}`}, 0))`;
      await assertRetentionRunFence(tx, tenantId, fence, true);
      const state = await tx.retentionExecutionState.findUnique({ where: { tenantId } });
      if (!state || state.mode !== 'active' || state.policyVersion !== RETENTION_POLICY_VERSION || state.revision !== policyRevision || !state.approvedRunId) throw new ConflictException('Credential cleanup is not activated for this revision');
      const initial = (await this.rows(tx, tenantId, expected.source, null, 1, expected.id))[0];
      if (!initial) return { status: 'missing', id: expected.id };
      const source = expected.source;
      if (source === 'telegram') await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`portal-telegram:${tenantId}`}, 0))`;
      if (source === 'portal_invite' || source === 'portal_token' || source === 'telegram' || (source === 'reset' && initial.userType === 'portal_user')) {
        if (!await lockPortalUserFence(tx, String(initial.portalUserId ?? initial.userId))) return { status: 'identity_changed', id: expected.id };
      } else if (source !== 'oauth_grant') {
        const userId = source === 'auth_invite' ? initial.id : initial.userId ?? initial.actorUserId;
        if (!userId || !await lockAuthUserActorFence(tx, tenantId, String(userId))) return { status: 'identity_changed', id: expected.id };
      }
      await tx.$queryRaw(Prisma.sql`SELECT id FROM ${Prisma.raw(TABLES[source])} WHERE id = ${expected.id}::uuid FOR UPDATE`);
      const row = (await this.rows(tx, tenantId, source, null, 1, expected.id))[0];
      if (!row) return { status: 'missing', id: expected.id };
      const current = this.assess(source, row, now);
      if (current.fingerprint !== expected.fingerprint) return { status: 'source_changed', id: expected.id };
      if (!current.eligible) return { status: current.reason, id: expected.id };
      if (await this.held(tx, tenantId, current, row)) return { status: 'hold', id: expected.id };
      if (source === 'telegram') {
        await tx.$executeRaw`UPDATE portal_telegram_challenges SET "chatId" = NULL, "userId" = NULL,
          "displayName" = NULL, username = NULL, "nonceHash" = ${`retired:${row.id}`},
          "payloadClearedAt" = ${now} WHERE id = ${row.id}::uuid`;
      } else if (source === 'auth_invite' || source === 'portal_invite') {
        // Keep an inert pending marker: clearing AuthUser.inviteToken would enable reset for an unaccepted invitation.
        await tx.$executeRaw(Prisma.sql`UPDATE ${Prisma.raw(TABLES[source])} SET "inviteToken" = ${`retired:${row.id}`} WHERE id = ${row.id}::uuid`);
      } else if (source === 'reset') {
        await tx.$executeRaw`UPDATE password_reset_tokens SET token = ${`retired:${row.id}`}, "recoveryGrantHash" = NULL,
          "recoveryAuthorizationEpoch" = NULL, "recoveryTenantId" = NULL WHERE id = ${row.id}::uuid`;
      } else if (source === 'oauth_code') {
        await tx.$executeRaw`UPDATE mcp_oauth_authorization_codes SET "codeHash" = ${`retired:${row.id}`},
          "redirectUri" = '', "codeChallenge" = '', resource = '', scope = '' WHERE id = ${row.id}::uuid`;
      } else if (source === 'api_token' || source === 'portal_token') {
        await tx.$executeRaw(Prisma.sql`UPDATE ${Prisma.raw(TABLES[source])} SET "tokenHash" = ${`retired:${row.id}`}, name = '', prefix = '' WHERE id = ${row.id}::uuid`);
      } else if (source === 'oauth_grant') {
        // Spent hashes survive the entire family. Only an ended family can lose its lookup secrets.
        await tx.$executeRaw`DELETE FROM mcp_oauth_token_history WHERE "grantId" = ${row.id}::uuid`;
        await tx.$executeRaw`UPDATE mcp_oauth_grants SET "accessTokenHash" = ${`retired:${row.id}`},
          "refreshTokenHash" = ${`retired:${row.id}`}, "tokenPrefix" = '', resource = '', scope = '' WHERE id = ${row.id}::uuid`;
      } else if (source === 'email_oauth') {
        await tx.$executeRaw`UPDATE email_oauth_authorizations SET "stateHash" = ${createHash('sha256').update(`retired:${row.id}`).digest('hex')}, "sessionIdHash" = ${'0'.repeat(64)},
          "requestedMailboxAddress" = NULL, "correlationHash" = NULL, "pkceEnvelope" = NULL, "pkceKeyId" = NULL,
          "nonceHash" = NULL, "leaseToken" = NULL, "leaseExpiresAt" = NULL, "providerSubject" = NULL, "providerTenantId" = NULL,
          "providerMailboxId" = NULL WHERE id = ${row.id}::uuid`;
      }
      return { status: 'cleaned', id: expected.id };
    });
  }
}

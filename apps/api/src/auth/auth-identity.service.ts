import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma, type AuthIdentityOperation, type AuthUser as IdentityUser } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { AuditService } from '../users/audit.service';
import { AuthService } from './auth.service';
import type { AuthUser } from './auth.types';
import { isHumanPrincipal } from './auth.types';
import { normalizeAuthIdentifier, rethrowIdentityConflict, withAuthIdentityLocks } from './auth-identity-boundary';
import { submitIdentityEmail } from './identity-email';
import { revokeUserApiCredentials } from './revoke-user-api-credentials';

type Kind = 'login_change' | 'email_request' | 'email_cancel';
type Change = { expectedVersion: number; reason: 'correction' | 'employee_request' | 'security'; confirmed: true; value?: string };
type Mail = { to: string; subject: string; html: string };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const clearPending = { pendingEmail: null, pendingEmailTokenHash: null, pendingEmailExpiresAt: null, pendingEmailRequestId: null };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class AuthIdentityService {
  constructor(private readonly db: PrismaService, private readonly auth: AuthService,
    private readonly audit: AuditService, private readonly context: TenantContextService,
    private readonly profile: DeploymentProfileService) {}

  private available() { if (!this.db.connectionEnabled) throw new ServiceUnavailableException('Database required for identity changes'); }
  private scope(actor: AuthUser, targetId: string) {
    this.available();
    if (!isHumanPrincipal(actor.principalType) || !actor.permissions.includes('users.manage')) throw new ForbiddenException('Identity administration unavailable');
    if (!actor.tenantId || !uuid.test(actor.id) || !uuid.test(targetId)) throw new BadRequestException('Invalid identity scope');
    this.profile.assertTenantAllowed(actor.tenantId);
    return actor.tenantId;
  }
  private async authorized(tx: Prisma.TransactionClient, tenantId: string, actorId: string, targetId: string) {
    const actor = await tx.authUser.findFirst({ where: { id: actorId, tenantId } });
    const target = actorId === targetId ? actor : await tx.authUser.findFirst({ where: { id: targetId, tenantId } });
    if (!actor?.isActive || actor.principalType !== 'human' || !this.auth.identityActorFromRecord(actor).permissions.includes('users.manage')) throw new ForbiddenException('Identity administration unavailable');
    if (!target || target.principalType !== 'human') throw new NotFoundException('Employee not found');
    return { actor, target };
  }
  private parse(body: unknown, kind: Kind): Change {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Invalid identity change');
    const b = body as Record<string, unknown>;
    if (Object.keys(b).some(k => !['expectedVersion', 'reason', 'confirmed', 'value'].includes(k)) ||
      !Number.isSafeInteger(b.expectedVersion) || Number(b.expectedVersion) < 0 || b.confirmed !== true ||
      !['correction', 'employee_request', 'security'].includes(String(b.reason))) throw new BadRequestException('Version, reason and explicit confirmation required');
    if (kind === 'email_cancel' ? b.value !== undefined : typeof b.value !== 'string' || !b.value.trim() || b.value.length > 254 || /[\x00-\x1f\x7f]/.test(b.value)) throw new BadRequestException('Invalid identifier');
    if (kind === 'email_request' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.value).trim())) throw new BadRequestException('Invalid email');
    return b as Change;
  }
  private key(value: string | undefined) {
    if (!value || value.length > 160 || /[\x00-\x20\x7f]/.test(value)) throw new BadRequestException('Idempotency-Key required');
    return digest(value);
  }
  private summary(op: AuthIdentityOperation) {
    return { operationId: op.id, kind: op.kind, status: op.status, resultVersion: op.resultVersion,
      deliveryStatus: op.deliveryStatus === 'submitting' ? 'unknown' : op.deliveryStatus };
  }
  async status(targetId: string, actor: AuthUser, key?: string, kind?: string) {
    const tenantId = this.scope(actor, targetId);
    if (kind !== undefined && !['login_change', 'email_request', 'email_cancel'].includes(kind)) throw new BadRequestException('Invalid operation kind');
    if (key !== undefined && kind === undefined) throw new BadRequestException('Operation kind required with Idempotency-Key');
    const keyHash = key === undefined ? undefined : this.key(key);
    return withAuthIdentityLocks(this.db, tenantId, actor.id, targetId, null, async tx => {
      const { target } = await this.authorized(tx, tenantId, actor.id, targetId);
      const op = keyHash && kind ? await tx.authIdentityOperation.findFirst({ where: { tenantId, actorUserId: actor.id, targetUserId: targetId, kind, keyHash } }) : null;
      return { userId: target.id, login: target.login, email: target.email, identityVersion: target.identityVersion, isActive: target.isActive,
        pending: target.pendingEmail ? { email: target.pendingEmail, requestId: target.pendingEmailRequestId, expiresAt: target.pendingEmailExpiresAt?.toISOString(), expired: !target.pendingEmailExpiresAt || target.pendingEmailExpiresAt.getTime() <= Date.now() } : null,
        operation: op ? this.summary(op) : null,
        requestState: op?.kind === 'email_request' ? op.status === 'confirmed' ? 'confirmed' : target.pendingEmailRequestId !== op.id ? 'superseded' : !target.pendingEmailExpiresAt || target.pendingEmailExpiresAt.getTime() <= Date.now() ? 'expired' : 'pending' : undefined,
        outcome: keyHash ? op ? 'observed' : 'not_observed' : undefined };
    });
  }
  async change(targetId: string, kind: Kind, body: unknown, key: string | undefined, actor: AuthUser) {
    const tenantId = this.scope(actor, targetId), input = this.parse(body, kind), keyHash = this.key(key);
    const value = input.value === undefined ? null : await normalizeAuthIdentifier(this.db, input.value);
    const requestHash = digest(JSON.stringify({ kind, expectedVersion: input.expectedVersion, reason: input.reason, value }));
    const operationId = randomUUID(), token = kind === 'email_request' ? randomBytes(32).toString('hex') : null;
    let mails: Mail[] = [], firstCommit = false;
    const operation = await withAuthIdentityLocks(this.db, tenantId, actor.id, targetId, value, async tx => {
      const { target } = await this.authorized(tx, tenantId, actor.id, targetId);
      const old = await tx.authIdentityOperation.findFirst({ where: { tenantId, actorUserId: actor.id, targetUserId: targetId, kind, keyHash } });
      if (old) { if (old.requestHash !== requestHash) throw new ConflictException('Idempotency key body mismatch'); return old; }
      if (!target.isActive || target.inviteToken && !target.lastLoginAt) throw new ConflictException('Active accepted employee required');
      if (target.identityVersion !== input.expectedVersion) throw new ConflictException('Identity changed; refresh before confirming');
      const data: Prisma.AuthUserUpdateManyMutationInput = kind === 'login_change'
        ? { ...clearPending, login: value!, authorizationEpoch: { increment: 1 } }
        : kind === 'email_cancel' ? clearPending
        : { pendingEmail: value!, pendingEmailTokenHash: digest(token!), pendingEmailExpiresAt: new Date(Date.now() + 3600_000), pendingEmailRequestId: operationId };
      if (kind === 'email_request' && target.email && await normalizeAuthIdentifier(tx, target.email) === value) throw new BadRequestException('Email is already current');
      const changed = await tx.authUser.updateMany({ where: { id: targetId, tenantId, identityVersion: input.expectedVersion }, data });
      if (changed.count !== 1) throw new ConflictException('Identity changed');
      if (kind === 'login_change') await this.revokeReset(tx, tenantId, targetId);
      const current = await tx.authUser.findFirstOrThrow({ where: { id: targetId, tenantId } });
      const created = await tx.authIdentityOperation.create({ data: { id: operationId, tenantId, actorUserId: actor.id, targetUserId: targetId, kind, keyHash, requestHash,
        status: kind === 'email_request' ? 'pending' : 'committed', resultVersion: current.identityVersion } });
      await this.record(tx, tenantId, actor.id, targetId, created, input.reason);
      if (target.email) mails.push({ to: target.email, subject: 'Toplegen account security notice', html: '<p>An administrator requested an account identifier change. Contact your administrator if this was unexpected.</p>' });
      if (kind === 'email_request') {
        const base = new URL(process.env.APP_URL ?? 'https://app.toplegen.com');
        base.pathname = '/confirm-email'; base.search = ''; base.hash = `token=${token}`;
        mails.push({ to: value!, subject: 'Confirm your Toplegen email', html: `<p>Confirm this email address for your account. Your password and existing login are unchanged.</p><p><a href="${base.toString().replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">Review and confirm email</a></p><p>This link expires in one hour.</p>` });
      }
      firstCommit = true;
      return created;
    }, async tx => {
      await this.authorized(tx, tenantId, actor.id, targetId);
      const old = await tx.authIdentityOperation.findFirst({ where: { tenantId, actorUserId: actor.id, targetUserId: targetId, kind, keyHash } });
      if (!old) return null;
      if (old.requestHash !== requestHash) throw new ConflictException('Idempotency key body mismatch');
      return { result: old };
    }).catch(rethrowIdentityConflict);
    if (firstCommit) { await this.afterCommit(tenantId, targetId); await this.deliver(operation, mails); }
    const fresh = await this.db.authIdentityOperation.findFirstOrThrow({ where: { id: operation.id, tenantId } });
    return this.summary(fresh);
  }
  private async revokeReset(tx: Prisma.TransactionClient, tenantId: string, userId: string) {
    await tx.passwordResetToken.updateMany({ where: { userType: 'auth_user', userId, OR: [{ recoveryTenantId: tenantId }, { recoveryTenantId: null }] }, data: { usedAt: new Date(), recoveryConsumedAt: new Date() } });
    // A changed login or email revokes personal API tokens and AI connections too (#34).
    await revokeUserApiCredentials(tx, tenantId, userId);
  }
  private async record(tx: Prisma.TransactionClient, tenantId: string, actorId: string, targetId: string, op: AuthIdentityOperation, reason: string) {
    await this.context.run(tenantId, () => this.audit.recordEventDurably({ actorUserId: actorId, actorLogin: '[identity administration]', action: `auth.identity.${op.kind}`,
      entityType: 'auth_user', entityId: targetId, entityLabel: '[employee identity]', detail: { operationId: op.id, reason, resultVersion: op.resultVersion } }, op.id, tx));
  }
  private async afterCommit(tenantId: string, targetId: string) {
    this.audit.invalidateCache();
    await this.auth.refreshIdentityCache(tenantId, targetId);
  }
  private async deliver(op: AuthIdentityOperation, mails: Mail[]) {
    if (!mails.length) { await this.db.authIdentityOperation.updateMany({ where: { id: op.id, tenantId: op.tenantId, deliveryStatus: 'not_started' }, data: { deliveryStatus: 'suppressed' } }); return; }
    // Durable claim BEFORE provider work: a crash/transaction failure can never authorize resend.
    const claimed = await this.db.authIdentityOperation.updateMany({ where: { id: op.id, tenantId: op.tenantId, deliveryStatus: 'not_started' }, data: { deliveryStatus: 'submitting' } });
    if (claimed.count !== 1) return;
    try {
      await withAuthIdentityLocks(this.db, op.tenantId, op.actorUserId, op.targetUserId, null, async tx => {
        const { target } = await this.authorized(tx, op.tenantId, op.actorUserId, op.targetUserId);
        if (!target.isActive || target.identityVersion !== op.resultVersion || op.kind === 'email_request' && (target.pendingEmailRequestId !== op.id || !target.pendingEmailExpiresAt || target.pendingEmailExpiresAt.getTime() <= Date.now())) {
          await tx.authIdentityOperation.update({ where: { id: op.id }, data: { deliveryStatus: 'suppressed' } }); return;
        }
        const outcomes = [];
        for (const mail of mails) outcomes.push(await submitIdentityEmail(mail.to, mail.subject, mail.html));
        const deliveryStatus = outcomes.every(v => v === 'accepted') ? 'accepted' : outcomes.includes('unknown') ? 'unknown' : outcomes.every(v => v === 'rejected') ? 'rejected' : 'partial';
        await tx.authIdentityOperation.update({ where: { id: op.id }, data: { deliveryStatus } });
      });
    } catch { /* durable submitting is exposed as unknown; never retry a provider call */ }
  }

  async confirm(body: unknown) {
    this.available();
    const input = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
    const token = input?.token;
    if (input?.confirmed !== true || Object.keys(input).some(key => !['token', 'confirmed'].includes(key))) throw new BadRequestException('Explicit confirmation required');
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new BadRequestException('Invalid or expired confirmation');
    const hash = digest(token);
    const [previous] = await this.db.$queryRaw<AuthIdentityOperation[]>(Prisma.sql`SELECT * FROM auth_identity_operations WHERE kind = 'email_confirm' AND "keyHash" = ${hash} LIMIT 1`);
    if (previous) { this.profile.assertTenantAllowed(previous.tenantId); return { status: 'confirmed' }; }
    const [located] = await this.db.$queryRaw<IdentityUser[]>(Prisma.sql`SELECT * FROM auth_users WHERE "pendingEmailTokenHash" = ${hash} LIMIT 1`);
    if (!located?.pendingEmailRequestId) {
      // The first confirmation may commit between the receipt and pending reads.
      const [committed] = await this.db.$queryRaw<AuthIdentityOperation[]>(Prisma.sql`SELECT * FROM auth_identity_operations WHERE kind = 'email_confirm' AND "keyHash" = ${hash} LIMIT 1`);
      if (committed) { this.profile.assertTenantAllowed(committed.tenantId); return { status: 'confirmed' }; }
      throw new BadRequestException('Invalid or expired confirmation');
    }
    this.profile.assertTenantAllowed(located.tenantId);
    return this.context.run(located.tenantId, async () => {
      const request = await this.db.authIdentityOperation.findFirst({ where: { id: located.pendingEmailRequestId!, tenantId: located.tenantId, targetUserId: located.id, kind: 'email_request' } });
      if (!request) throw new BadRequestException('Invalid or expired confirmation');
      let mails: Mail[] = [], firstCommit = false;
      const operation = await withAuthIdentityLocks(this.db, located.tenantId, request.actorUserId, located.id, null, async tx => {
        const { target } = await this.authorized(tx, located.tenantId, request.actorUserId, located.id);
        const old = await tx.authIdentityOperation.findFirst({ where: { tenantId: located.tenantId, targetUserId: located.id, kind: 'email_confirm', keyHash: hash } });
        if (old) return old;
        if (!target.isActive || target.pendingEmailTokenHash !== hash || target.pendingEmailRequestId !== request.id || !target.pendingEmail || !target.pendingEmailExpiresAt || target.pendingEmailExpiresAt.getTime() <= Date.now() || target.identityVersion !== request.resultVersion) throw new BadRequestException('Invalid or expired confirmation');
        const email = target.pendingEmail;
        const changed = await tx.authUser.updateMany({ where: { id: target.id, tenantId: target.tenantId, identityVersion: request.resultVersion!, pendingEmailTokenHash: hash }, data: { ...clearPending, email, authorizationEpoch: { increment: 1 } } });
        if (changed.count !== 1) throw new ConflictException('Identity changed');
        await this.revokeReset(tx, target.tenantId, target.id);
        const current = await tx.authUser.findFirstOrThrow({ where: { id: target.id, tenantId: target.tenantId } });
        await tx.authIdentityOperation.update({ where: { id: request.id }, data: { status: 'confirmed' } });
        const created = await tx.authIdentityOperation.create({ data: { tenantId: target.tenantId, targetUserId: target.id, actorUserId: request.actorUserId,
          kind: 'email_confirm', keyHash: hash, requestHash: hash, status: 'committed', resultVersion: current.identityVersion } });
        await this.record(tx, target.tenantId, target.id, target.id, created, 'possession_confirmed');
        mails = [...new Set([target.email, email].filter((v): v is string => !!v))].map(to => ({ to, subject: 'Toplegen email changed', html: '<p>Your account email was changed after confirmation. Your independent login remains unchanged. Existing browser sessions and password-reset links have been revoked.</p>' }));
        firstCommit = true;
        return created;
      });
      if (firstCommit) { await this.afterCommit(located.tenantId, located.id); await this.deliver(operation, mails); }
      return { status: 'confirmed' };
    });
  }
}

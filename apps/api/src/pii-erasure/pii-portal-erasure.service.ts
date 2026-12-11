import { PiiErasureJournalService } from './pii-erasure-journal.service';
import { fieldInstruction, type ErasureInstruction } from './pii-journal-instructions';
import { PRIVATE_REPLAY_REDACTED } from '../common/idempotency-retention';
import { isMinimized, retainedSelection, assertRetainedConfirmation } from './pii-retained-receipt';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuthService } from '../auth/auth.service';
import type { AuthUser } from '../auth/auth.types';
import { isHumanPrincipal } from '../auth/auth.types';
import { lockAuthUserActorFence } from '../auth/auth-user-fence';
import { lockPortalUserFence } from '../portal/portal-user-fence';
import { CompaniesService } from '../companies/companies.service';
import { AuditService } from '../users/audit.service';
import { identityDigest, PORTAL_OPERATION_KIND, parsePortalSelection, UUID, type PortalErasureTarget } from './pii-residual-erasure.types';

type Db = Prisma.TransactionClient;
const POLICY = 'confirmed-portal-subject/v1';
const json = (v: unknown) => v as Prisma.InputJsonValue;

@Injectable()
export class PiiPortalErasureService {
  constructor(private readonly prisma: PrismaService, private readonly context: TenantContextService,
    private readonly requests: RequestContextService, private readonly auth: AuthService, private readonly audit: AuditService, @Optional() private readonly journal?: PiiErasureJournalService) {}

  private id(id: string) { if (!UUID.test(id)) throw new BadRequestException('Invalid record ID'); }
  private async actor(db: Db, actor: AuthUser) {
    const session = this.requests.get()?.auth;
    if (session?.source !== 'session' || session.actorUserId !== actor.id || !isHumanPrincipal(actor.principalType)
      || !actor.tenantId || this.context.getTenantId() !== actor.tenantId) throw new ForbiddenException('Human compliance session required');
    if (!await lockAuthUserActorFence(db, actor.tenantId, actor.id)) throw new ForbiddenException('Operator unavailable');
    const saved = await db.authUser.findFirstOrThrow({ where: { id: actor.id, tenantId: actor.tenantId } });
    if (!saved.isActive || saved.principalType !== 'human' || saved.authorizationEpoch !== session.authorizationEpoch) throw new ForbiddenException('Session security state changed');
    const current = this.auth.identityActorFromRecord(saved);
    if (!current.permissions.includes('compliance.manage') || !current.permissions.includes('companies.read') || !current.permissions.includes('companies.write')) throw new ForbiddenException('Compliance and company read/write permissions required');
    return current;
  }
  private async job(db: Db, id: string, actor: AuthUser) {
    this.id(id);
    const row = await db.dataErasureJob.findFirst({ where: { id, tenantId: actor.tenantId } });
    if (!row) throw new NotFoundException('Erasure job not found');
    if (row.status === 'in_progress') throw new ConflictException('Legacy erasure is running');
    return { id: row.id, targetUserId: row.targetUserId, targetEmail: row.targetEmail };
  }
  private async load(db: Db, actor: AuthUser, target: Pick<PortalErasureTarget, 'portalUserId' | 'membershipId'>) {
    if (!await lockPortalUserFence(db, target.portalUserId)) throw new NotFoundException('Portal membership not found');
    const member = await db.portalUserTenant.findFirst({ where: { id: target.membershipId, portalUserId: target.portalUserId, tenantId: actor.tenantId } });
    if (!member) throw new NotFoundException('Portal membership not found');
    if (member.companyId) {
      const company = await db.crmCompany.findFirst({ where: { id: member.companyId, tenantId: actor.tenantId } });
      if (!company || !CompaniesService.isVisibleTo(company, actor)) throw new NotFoundException('Portal membership not found');
    } else if (!CompaniesService.isVisibleTo({ managerUserId: null }, actor)) {
      throw new ForbiddenException('Company-wide access required for unlinked membership');
    }
    return member;
  }
  private async snapshot(db: Db, actor: AuthUser, target: Pick<PortalErasureTarget, 'portalUserId' | 'membershipId'>) {
    const member = await this.load(db, actor, target);
    const user = await db.portalUser.findUniqueOrThrow({ where: { id: target.portalUserId } });
    // Global identity decision must see ALL memberships, including suspended ones.
    // Only IDs enter the digest; foreign identity/tenant details never enter a DTO.
    const memberships = await db.$queryRaw<Array<{ id: string }>>`SELECT id FROM portal_user_tenants WHERE "portalUserId" = ${target.portalUserId}::uuid ORDER BY id`;
    const exclusive = memberships.length === 1 && memberships[0]?.id === member.id;
    const where = { tenantId: actor.tenantId, portalUserId: target.portalUserId };
    const tokens = await db.portalApiToken.findMany({ where, orderBy: { id: 'asc' } });
    const caches = await db.portalApiIdempotencyKey.findMany({ where, orderBy: { id: 'asc' } });
    const challenges = await db.portalTelegramChallenge.findMany({ where, orderBy: { id: 'asc' } });
    const resets = await db.passwordResetToken.findMany({ where: { userId: target.portalUserId, userType: 'portal_user',
      ...(exclusive ? {} : { recoveryTenantId: actor.tenantId }) }, orderBy: { id: 'asc' } });
    return { member, user, exclusive, digest: identityDigest({ member, user, memberships, tokens, caches, challenges, resets }) };
  }
  private result(target: Pick<PortalErasureTarget, 'portalUserId' | 'membershipId'>, exclusive: boolean, outcome: string) {
    return { portalUserId: target.portalUserId, membershipId: target.membershipId, outcome,
      effects: { scope: exclusive ? 'exclusive-identity' : 'selected-membership', suspendMembership: true,
        clearInvitation: true, clearTelegram: true, revokeTenantTokens: true, clearTenantResponseCaches: true, clearTenantChallenges: true,
        revokeResets: exclusive ? 'all-portal-user' : 'selected-tenant', anonymizeGlobalIdentity: exclusive, revokePassword: exclusive, advanceEpoch: exclusive },
      ...(exclusive ? {} : { reason: 'shared_global_identity_preserved' }) };
  }
  async options(jobId: string, q: string, actor: AuthUser) {
    return this.prisma.$transaction(async db => {
      const current = await this.actor(db, actor);
      const job = await this.job(db, jobId, current);
      if (!job.targetEmail) return { items: [] };
      const member = await db.portalUserTenant.findFirst({
        where: { tenantId: current.tenantId, portalUser: { email: job.targetEmail } },
        select: { id: true, portalUserId: true, companyId: true, companyName: true, portalUser: { select: { name: true, email: true } } },
      });
      if (!member) return { items: [] };
      const company = member.companyId ? await db.crmCompany.findFirst({
        where: { id: member.companyId, tenantId: current.tenantId }, select: { managerUserId: true, displayName: true },
      }) : null;
      if ((member.companyId && !company) || !CompaniesService.isVisibleTo(company ?? { managerUserId: null }, current)) return { items: [] };
      const label = [member.portalUser.name, company?.displayName || member.companyName].filter(Boolean).join(' · ');
      const terms = [label, member.portalUser.email].join(' ').toLowerCase();
      return { items: terms.includes(q.trim().toLowerCase()) ? [{
        value: member.portalUserId, key: member.id, label: label || member.portalUser.email, secondary: [member.portalUser.email, member.id].join(' · '),
      }] : [] };
    });
  }

  async review(jobId: string, input: unknown, actor: AuthUser) {
    const body = input as { kind?: string; portalUserId?: string; membershipId?: string } | null;
    if (!body || body.kind !== PORTAL_OPERATION_KIND || typeof body.portalUserId !== 'string' || !UUID.test(body.portalUserId)
      || typeof body.membershipId !== 'string' || !UUID.test(body.membershipId)
      || Object.keys(body).some(k => !['kind', 'portalUserId', 'membershipId'].includes(k))) throw new BadRequestException('Invalid portal review');
    const target = { portalUserId: body.portalUserId, membershipId: body.membershipId };
    return this.prisma.$transaction(async db => {
      const current = await this.actor(db, actor); await this.job(db, jobId, current);
      const source = await this.snapshot(db, current, target);
      return { kind: PORTAL_OPERATION_KIND, sourceDigest: source.digest, ...this.result(target, source.exclusive, 'reviewed') };
    });
  }
  async preview(jobId: string, input: unknown, actor: AuthUser) {
    const selection = parsePortalSelection(input), keyHash = identityDigest(selection.idempotencyKey);
    const requestDigest = identityDigest({ jobId, selection, policy: POLICY });
    return this.prisma.$transaction(async db => {
      const current = await this.actor(db, actor), job = await this.job(db, jobId, current);
      const existing = await db.piiResidualOperation.findFirst({ where: { tenantId: actor.tenantId, actorUserId: actor.id, keyHash } });
      if (existing) {
        if (existing.requestDigest !== requestDigest) throw new ConflictException('Idempotency key is bound to another selection');
        for (const target of selection.targets) await this.load(db, current, target);
        return this.dto(existing);
      }
      const sources: Record<string, string> = { job: identityDigest(job) }, results = [];
      for (const target of selection.targets) {
        const source = await this.snapshot(db, current, target);
        if (source.digest !== target.sourceDigest) throw new ConflictException('Portal source changed; review again');
        sources[target.membershipId] = source.digest;
        results.push(this.result(target, source.exclusive, 'selected'));
      }
      const previewDigest = identityDigest({ requestDigest, sources, results });
      return this.dto(await db.piiResidualOperation.create({ data: { tenantId: actor.tenantId, actorUserId: actor.id, jobId, keyHash, requestDigest, previewDigest,
        policyVersion: POLICY, selectionJson: json(selection), sourcesJson: json(sources), resultJson: json(results), expiresAt: new Date(Date.now() + 30 * 60_000) } }));
    }, { timeout: 30_000 });
  }
  private async operation(db: Db, jobId: string, id: string, actor: AuthUser) {
    this.id(jobId); this.id(id);
    const row = await db.piiResidualOperation.findFirst({ where: { id, jobId, tenantId: actor.tenantId, actorUserId: actor.id } });
    if (!row || row.policyVersion !== POLICY) throw new NotFoundException('Portal operation not found');
    return row;
  }
  async get(jobId: string, operationId: string, actor: AuthUser) {
    return this.prisma.$transaction(async db => {
      const current = await this.actor(db, actor), row = await this.operation(db, jobId, operationId, current);
      await this.job(db, jobId, current);
      for (const target of retainedSelection(row.selectionJson, parsePortalSelection).targets) await this.load(db, current, target);
      return this.dto(row);
    });
  }
  async confirm(jobId: string, operationId: string, input: unknown, actor: AuthUser) {
    const body = input as { previewDigest?: unknown } | null;
    if (!body || typeof body.previewDigest !== 'string' || Object.keys(body).length !== 1) throw new BadRequestException('Exact preview required');
    const retained = await this.operation(this.prisma, jobId, operationId, actor);
    if (isMinimized(retained.selectionJson)) { assertRetainedConfirmation(retained, body.previewDigest); return this.get(jobId, operationId, actor); }
    const completed = await this.prisma.$transaction(async db => {
      const current = await this.actor(db, actor);
      const initial = await this.operation(db, jobId, operationId, current), selection = retainedSelection(initial.selectionJson, parsePortalSelection);
      for (const target of selection.targets) await this.load(db, current, target);
      await db.$queryRaw`SELECT id FROM pii_residual_operations WHERE id = ${operationId}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
      await db.$queryRaw`SELECT id FROM data_erasure_jobs WHERE id = ${jobId}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
      const row = await this.operation(db, jobId, operationId, current), job = await this.job(db, jobId, current);
      if (row.previewDigest !== body.previewDigest || row.requestDigest !== identityDigest({ jobId, selection, policy: POLICY })
        || identityDigest(row.selectionJson) !== identityDigest(selection)) throw new ConflictException('Preview does not match');
      if (row.state === 'completed_with_exceptions') return row;
      if (row.state !== 'preview' || row.expiresAt.getTime() <= Date.now()) throw new ConflictException('Preview expired or unavailable');
      const sources = row.sourcesJson as Record<string, string>;
      if (sources.job !== identityDigest(job) || row.previewDigest !== identityDigest({ requestDigest: row.requestDigest, sources, results: row.resultJson })) throw new ConflictException('Preview source changed');
      const loaded = [];
      for (const target of selection.targets) {
        const source = await this.snapshot(db, current, target);
        if (source.digest !== sources[target.membershipId] || source.digest !== target.sourceDigest) throw new ConflictException('Portal source changed; review again');
        loaded.push({ target, source });
      }
      const instructions: ErasureInstruction[] = loaded.map(({ target, source }) => ({ kind: 'portal', id: target.portalUserId, membership: target.membershipId, global: source.exclusive }));
      const journalId = await this.journal?.begin(db, current.tenantId, jobId, operationId, instructions);
      const results = [];
      for (const { target, source } of loaded) {
        const where = { tenantId: current.tenantId, portalUserId: target.portalUserId };
        await db.portalUserTenant.update({ where: { id: target.membershipId }, data: { status: 'suspended', inviteToken: null, inviteExpiresAt: null,
          telegramChatId: null, telegramBindingId: null, telegramBindingGeneration: null, telegramVerifiedAt: null } });
        if (source.exclusive) await db.portalUser.update({ where: { id: target.portalUserId }, data: { email: `erased-${target.portalUserId}@invalid.example`, name: '[Erased]', passwordHash: null, authorizationEpoch: { increment: 1 } } });
        await db.portalApiToken.updateMany({ where, data: { revokedAt: new Date(), name: '[Erased]' } });
        await db.portalApiIdempotencyKey.updateMany({ where, data: { responseJson: PRIVATE_REPLAY_REDACTED } });
        await db.passwordResetToken.deleteMany({ where: { userId: target.portalUserId, userType: 'portal_user', ...(source.exclusive ? {} : { recoveryTenantId: current.tenantId }) } });
        await db.portalTelegramChallenge.updateMany({ where, data: { state: 'revoked', terminalAt: new Date(), chatId: null, userId: null, displayName: null, username: null } });
        await db.piiAnonymizationLog.create({ data: { tenantId: current.tenantId, erasureJobId: jobId, entityTable: 'portal_user_tenants', entityId: target.membershipId,
          fieldsErased: ['access', 'invite', 'telegram', 'tokens', 'responseCaches', 'challenges', ...(source.exclusive ? ['globalIdentity'] : [])] } });
        results.push(this.result(target, source.exclusive, 'erased'));
      }
      await this.audit.recordEventDurably({ actorUserId: current.id, actorLogin: null, action: 'pii_erasure.portal_confirmed', entityType: 'PiiResidualOperation', entityId: operationId,
        detail: { jobId, policyVersion: POLICY, results } }, randomUUID(), db);
      const completed = await db.piiResidualOperation.update({ where: { id: operationId }, data: { state: 'completed_with_exceptions', resultJson: json(results) } });
      await this.journal?.committed(db, journalId ?? null);
      return completed;
    }, { timeout: 30_000 });
    this.audit.invalidateCache();
    await this.journal?.publish(actor.tenantId, operationId);
    return this.dto(completed);
  }
  private dto(row: { id: string; jobId: string; state: string; previewDigest: string; expiresAt: Date; resultJson: unknown }) {
    return { kind: PORTAL_OPERATION_KIND, operationId: row.id, jobId: row.jobId, state: row.state === 'preview' && isMinimized((row as { selectionJson?: unknown }).selectionJson) ? 'expired' : row.state, previewDigest: row.previewDigest,
      expiresAt: row.expiresAt.toISOString(), results: row.resultJson, payloadMinimized: isMinimized((row as { selectionJson?: unknown }).selectionJson), policyVersion: POLICY, completeErasure: false,
      limitations: ['Only explicitly asserted portal membership IDs are covered.', 'Shared global identity and other memberships are preserved.', 'Company relations and business evidence are preserved.'] };
  }
}

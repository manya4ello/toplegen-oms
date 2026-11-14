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
import { lockCompanyContacts } from '../companies/contact-erasure-lock';
import { CompaniesService } from '../companies/companies.service';
import { AuditService } from '../users/audit.service';
import { IDENTITY_FIELDS, IDENTITY_OPERATION_KIND, parseIdentitySelection, redactResidualValue, identityDigest, UUID,
  type IdentityTarget, type IdentitySelection } from './pii-residual-erasure.types';

type Db = Prisma.TransactionClient;
const POLICY = 'confirmed-staff-contact/v1';
const json = (value: unknown) => value as Prisma.InputJsonValue;
const replacementLogin = (id: string) => `erased-${id}`;

@Injectable()
export class PiiIdentityErasureService {
  constructor(private readonly prisma: PrismaService, private readonly context: TenantContextService,
    private readonly requests: RequestContextService, private readonly auth: AuthService, private readonly audit: AuditService, @Optional() private readonly journal?: PiiErasureJournalService) {}

  private id(id: string) { if (!UUID.test(id)) throw new BadRequestException('Invalid record ID'); }
  private async actor(db: Db, actor: AuthUser, targets: IdentityTarget[] = []) {
    const session = this.requests.get()?.auth;
    if (session?.source !== 'session' || session.actorUserId !== actor.id || !isHumanPrincipal(actor.principalType)
      || !actor.tenantId || this.context.getTenantId() !== actor.tenantId) throw new ForbiddenException('Human compliance session required');
    // Same row fence as native token, identity, reset and profile writers. Sort the
    // operator and subject locks together, including self-erasure and mixed batches.
    for (const id of [...new Set([actor.id, ...targets.filter(t => t.family === 'auth_users').map(t => t.id)])].sort()) {
      if (!await lockAuthUserActorFence(db, actor.tenantId, id)) throw new NotFoundException('Staff account not found');
    }
    const saved = await db.authUser.findFirstOrThrow({ where: { id: actor.id, tenantId: actor.tenantId } });
    if (!saved.isActive || saved.principalType !== 'human' || saved.authorizationEpoch !== session.authorizationEpoch) throw new ForbiddenException('Session security state changed');
    const current = this.auth.identityActorFromRecord(saved);
    if (!current.permissions.includes('compliance.manage')) throw new ForbiddenException('Compliance permission required');
    return current;
  }

  private async job(db: Db, jobId: string, actor: AuthUser) {
    this.id(jobId);
    const job = await db.dataErasureJob.findFirst({ where: { id: jobId, tenantId: actor.tenantId } });
    if (!job) throw new NotFoundException('Erasure job not found');
    if (job.status === 'in_progress') throw new ConflictException('Legacy erasure is running');
    // Explicit assertion binds the selected stable ID to this exact job; it does
    // not infer identity from an email which a completed legacy job may change.
    return { id: job.id, targetUserId: job.targetUserId, targetEmail: job.targetEmail };
  }

  private async load(db: Db, actor: AuthUser, target: IdentityTarget) {
    if (target.family === 'auth_users') {
      if (!actor.permissions.includes('users.read') || !actor.permissions.includes('users.manage')) throw new ForbiddenException('Staff read and manage permissions required');
      const row = await db.authUser.findFirst({ where: { id: target.id, tenantId: actor.tenantId } });
      if (!row || row.principalType !== 'human') throw new NotFoundException('Staff account not found');
      return row;
    }
    if (!actor.permissions.includes('companies.read') || !actor.permissions.includes('companies.write')) throw new ForbiddenException('Company read and write permissions required');
    const first = await db.crmContact.findFirst({ where: { id: target.id, company: { tenantId: actor.tenantId } }, select: { companyId: true } });
    if (!first) throw new NotFoundException('Contact not found');
    await lockCompanyContacts(db, actor.tenantId, first.companyId);
    const row = await db.crmContact.findFirst({ where: { id: target.id, companyId: first.companyId, company: { tenantId: actor.tenantId } }, include: { company: true } });
    if (!row || !CompaniesService.isVisibleTo(row.company, actor)) throw new NotFoundException('Contact not found');
    return row;
  }

  private async credentials(db: Db, tenantId: string, userId: string) {
    const where = { tenantId, userId }, orderBy = { id: 'asc' as const };
    return {
      tokens: await db.apiToken.findMany({ where, orderBy }),
      codes: await db.mcpOAuthAuthorizationCode.findMany({ where, orderBy }),
      grants: await db.mcpOAuthGrant.findMany({ where, orderBy }),
      resets: await db.passwordResetToken.findMany({ where: { userId, userType: 'auth_user', OR: [{ recoveryTenantId: tenantId }, { recoveryTenantId: null }] }, orderBy }),
    };
  }

  private async cache(db: Db, actor: AuthUser, userId: string, id: string) {
    const row = await db.apiIdempotencyKey.findFirst({ where: { id, tenantId: actor.tenantId, userId } });
    if (!row) throw new NotFoundException('Private replay cache not found');
    // Only a completed current-company workspace response is a supported private
    // cache. Order/quote/finance and unknown mutation receipts stay protected.
    const body = row.responseJson as { company?: { id?: unknown } } | null;
    const companyId = body?.company?.id;
    let reason: string | null = 'business_or_unknown_receipt_preserved';
    if (row.statusCode === 200 && !row.leaseUntil && typeof companyId === 'string' && UUID.test(companyId)
      && ((row.method === 'POST' && row.path === '/api/v1/companies') || (row.method === 'PATCH' && row.path === `/api/v1/companies/${companyId}`))) {
      const company = await db.crmCompany.findFirst({ where: { id: companyId, tenantId: actor.tenantId } });
      if (!actor.permissions.includes('companies.read') || !actor.permissions.includes('companies.write') || !company || !CompaniesService.isVisibleTo(company, actor)) throw new NotFoundException('Private replay cache not found');
      reason = null;
    }
    return { row, reason, digest: identityDigest({ row, reason }) };
  }

  private async snapshot(db: Db, actor: AuthUser, target: IdentityTarget) {
    const row = await this.load(db, actor, target);
    const credentials = target.effect === 'identity-erasure' ? await this.credentials(db, actor.tenantId, target.id) : null;
    const caches = [];
    for (const selection of target.privateCaches ?? []) {
      const cache = await this.cache(db, actor, target.id, selection.id);
      if (cache.digest !== selection.sourceDigest) throw new ConflictException('Private cache changed; review again');
      caches.push(cache);
    }
    const sourceDigest = identityDigest({ row, credentials });
    if (target.effect === 'identity-erasure' && target.sourceDigest !== sourceDigest) throw new ConflictException('Identity changed; review again');
    return { row, credentials, caches, digest: identityDigest({ sourceDigest, caches: caches.map(c => c.digest) }) };
  }

  private effects(target: IdentityTarget, caches: Array<{ row: { id: string }; reason: string | null }>) {
    return target.effect === 'field-redaction' ? { fields: target.fields.map(f => f.field) } : {
      replacementLogin: replacementLogin(target.id), fields: ['login', 'email', 'displayName', 'avatarUrl', 'pendingEmail'],
      disableAccount: true, revokeSessions: true, revokePassword: true, revokeInvites: true,
      revokePat: true, revokeOAuth: true, revokeAuthUserResets: true,
      privateCaches: caches.map(c => ({ id: c.row.id, outcome: c.reason ? 'preserved' : 'erase', ...(c.reason ? { reason: c.reason } : {}) })),
    };
  }

  async review(jobId: string, input: unknown, actor: AuthUser) {
    const body = input as { kind?: string; family?: string; id?: string } | null;
    if (!body || body.kind !== IDENTITY_OPERATION_KIND || !['auth_users', 'crm_contacts'].includes(body.family ?? '')
      || typeof body.id !== 'string' || !UUID.test(body.id) || Object.keys(body).some(k => !['kind', 'family', 'id'].includes(k))) throw new BadRequestException('Invalid identity review');
    const target: IdentityTarget = { family: body.family as IdentityTarget['family'], id: body.id, effect: 'field-redaction', fields: [], subjectConfirmed: true, notEvidence: true };
    return this.prisma.$transaction(async db => {
      const current = await this.actor(db, actor, [target]); await this.job(db, jobId, current);
      const row = await this.load(db, current, target);
      const credentials = target.family === 'auth_users' ? await this.credentials(db, current.tenantId, target.id) : null;
      const caches = [];
      if (target.family === 'auth_users') for (const c of await db.apiIdempotencyKey.findMany({ where: { tenantId: current.tenantId, userId: target.id }, select: { id: true }, orderBy: { id: 'asc' } })) {
        const cache = await this.cache(db, current, target.id, c.id);
        caches.push({ id: c.id, sourceDigest: cache.digest, reason: cache.reason });
      }
      return { kind: IDENTITY_OPERATION_KIND, family: target.family, id: target.id, reason: null,
        sourceDigest: identityDigest({ row, credentials }), privateCaches: caches,
        fields: IDENTITY_FIELDS[target.family].map(field => { const value = (row as unknown as Record<string, string | null>)[field];
          return { field, value, sourceDigest: identityDigest(value) }; }) };
    });
  }

  async preview(jobId: string, input: unknown, actor: AuthUser) {
    const selection = parseIdentitySelection(input), keyHash = identityDigest(selection.idempotencyKey);
    const requestDigest = identityDigest({ jobId, selection, policy: POLICY });
    return this.prisma.$transaction(async db => {
      const current = await this.actor(db, actor, selection.targets), job = await this.job(db, jobId, current);
      const existing = await db.piiResidualOperation.findFirst({ where: { tenantId: actor.tenantId, actorUserId: actor.id, keyHash } });
      if (existing) {
        if (existing.requestDigest !== requestDigest) throw new ConflictException('Idempotency key is bound to another selection');
        await this.authorizeTargets(db, current, selection); return this.dto(existing);
      }
      const sources: Record<string, string> = { job: identityDigest(job) }, results = [], changes = [];
      for (const target of selection.targets) {
        const source = await this.snapshot(db, current, target);
        sources[`${target.family}:${target.id}`] = source.digest;
        const effects = this.effects(target, source.caches);
        results.push({ family: target.family, id: target.id, effect: target.effect, effects, outcome: 'selected' });
        if (target.effect === 'field-redaction') changes.push({ family: target.family, id: target.id, fields: target.fields.map(f => ({ field: f.field,
          maskedValue: redactResidualValue((source.row as unknown as Record<string, string | null>)[f.field]!, f, true) })) });
      }
      const previewDigest = identityDigest({ requestDigest, sources, results });
      const row = await db.piiResidualOperation.create({ data: { tenantId: actor.tenantId, actorUserId: actor.id, jobId, keyHash, requestDigest, previewDigest,
        policyVersion: POLICY, selectionJson: json(selection), sourcesJson: json(sources), resultJson: json(results), expiresAt: new Date(Date.now() + 30 * 60_000) } });
      return { ...this.dto(row), changes };
    }, { timeout: 30_000 });
  }

  private async authorizeTargets(db: Db, actor: AuthUser, selection: IdentitySelection) {
    for (const target of selection.targets) await this.load(db, actor, target);
  }

  async get(jobId: string, operationId: string, actor: AuthUser) {
    this.id(jobId); this.id(operationId);
    return this.prisma.$transaction(async db => {
      const current = await this.actor(db, actor);
      const row = await this.operation(db, jobId, operationId, current);
      await this.job(db, jobId, current); await this.authorizeTargets(db, current, retainedSelection(row.selectionJson, parseIdentitySelection));
      return this.dto(row);
    });
  }

  private async operation(db: Db, jobId: string, id: string, actor: AuthUser) {
    const row = await db.piiResidualOperation.findFirst({ where: { id, jobId, tenantId: actor.tenantId, actorUserId: actor.id } });
    if (!row || row.policyVersion !== POLICY) throw new NotFoundException('Identity operation not found');
    return row;
  }

  async confirm(jobId: string, operationId: string, input: unknown, actor: AuthUser) {
    this.id(jobId); this.id(operationId);
    const body = input as { previewDigest?: unknown } | null;
    if (!body || typeof body.previewDigest !== 'string' || Object.keys(body).length !== 1) throw new BadRequestException('Exact preview required');
    const initial = await this.operation(this.prisma, jobId, operationId, actor);
    if (isMinimized(initial.selectionJson)) { assertRetainedConfirmation(initial, body.previewDigest); return this.get(jobId, operationId, actor); }
    const selection = retainedSelection(initial.selectionJson, parseIdentitySelection);
    const completed = await this.prisma.$transaction(async db => {
      const current = await this.actor(db, actor, selection.targets);
      await db.$queryRaw`SELECT id FROM pii_residual_operations WHERE id = ${operationId}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
      await db.$queryRaw`SELECT id FROM data_erasure_jobs WHERE id = ${jobId}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
      const row = await this.operation(db, jobId, operationId, current);
      if (row.previewDigest !== body.previewDigest || row.requestDigest !== identityDigest({ jobId, selection, policy: POLICY })
        || identityDigest(row.selectionJson) !== identityDigest(selection)) throw new ConflictException('Preview does not match');
      const job = await this.job(db, jobId, current);
      await this.authorizeTargets(db, current, selection);
      if (row.state === 'completed_with_exceptions') return row;
      if (row.state !== 'preview' || row.expiresAt.getTime() <= Date.now()) throw new ConflictException('Preview expired or unavailable');
      const sources = row.sourcesJson as Record<string, string>;
      if (sources.job !== identityDigest(job) || row.previewDigest !== identityDigest({ requestDigest: row.requestDigest, sources, results: row.resultJson })) throw new ConflictException('Preview source changed');
      const loaded = [];
      for (const target of selection.targets) {
        const source = await this.snapshot(db, current, target);
        if (source.digest !== sources[`${target.family}:${target.id}`]) throw new ConflictException('Selected source changed');
        loaded.push({ target, source });
      }
      const transport = this.journal?.transport();
      const instructions: ErasureInstruction[] = transport ? loaded.flatMap(({ target, source }): ErasureInstruction[] => target.effect === 'identity-erasure'
        ? [{ kind: 'staff', id: target.id, caches: source.caches.filter(c => !c.reason).map(c => c.row.id) }]
        : target.fields.map(f => fieldInstruction(transport, target.family, target.id, (source.row as unknown as Record<string, string | null>)[f.field]!, f, true))) : [];
      const journalId = await this.journal?.begin(db, current.tenantId, jobId, operationId, instructions);
      const results = [];
      for (const { target, source } of loaded) {
        let fields: string[];
        if (target.effect === 'field-redaction') {
          const data: Record<string, string | null> = {};
          for (const f of target.fields) data[f.field] = redactResidualValue((source.row as unknown as Record<string, string | null>)[f.field]!, f, true);
          if (target.family === 'auth_users') await db.authUser.update({ where: { id: target.id }, data });
          else await db.crmContact.update({ where: { id: target.id }, data });
          fields = Object.keys(data);
        } else {
          await db.authUser.update({ where: { id: target.id }, data: { login: replacementLogin(target.id), email: null, displayName: '[Erased]', avatarUrl: null,
            isActive: false, passwordHash: null, authorizationEpoch: { increment: 1 }, identityVersion: { increment: 1 },
            inviteToken: null, inviteExpiresAt: null, pendingEmail: null, pendingEmailTokenHash: null, pendingEmailExpiresAt: null, pendingEmailRequestId: null } });
          const where = { tenantId: current.tenantId, userId: target.id };
          await db.apiToken.updateMany({ where, data: { revokedAt: new Date(), name: '[Erased]' } });
          await db.mcpOAuthAuthorizationCode.deleteMany({ where });
          await db.mcpOAuthGrant.updateMany({ where, data: { revokedAt: new Date() } });
          await db.passwordResetToken.deleteMany({ where: { userId: target.id, userType: 'auth_user', OR: [{ recoveryTenantId: current.tenantId }, { recoveryTenantId: null }] } });
          for (const cache of source.caches) if (!cache.reason) await db.apiIdempotencyKey.updateMany({ where: { ...where, id: cache.row.id }, data: { responseJson: PRIVATE_REPLAY_REDACTED } });
          fields = ['login', 'email', 'displayName', 'avatarUrl', 'pendingEmail', 'credentials'];
        }
        await db.piiAnonymizationLog.create({ data: { tenantId: current.tenantId, erasureJobId: jobId, entityTable: target.family, entityId: target.id, fieldsErased: fields } });
        results.push({ family: target.family, id: target.id, effect: target.effect, effects: this.effects(target, source.caches), outcome: 'erased' });
      }
      await this.audit.recordEventDurably({ actorUserId: actor.id, actorLogin: null, action: 'pii_erasure.identity_confirmed', entityType: 'PiiResidualOperation', entityId: operationId,
        detail: { jobId, policyVersion: POLICY, results } }, randomUUID(), db);
      const completed = await db.piiResidualOperation.update({ where: { id: operationId }, data: { state: 'completed_with_exceptions', resultJson: json(results) } });
      await this.journal?.committed(db, journalId ?? null);
      return completed;
    }, { timeout: 30_000 });
    this.audit.invalidateCache();
    // Also publish on lost-response replay. Native refresh takes the same fence
    // and reads after commit, never republishes the preview snapshot.
    for (const target of selection.targets) if (target.family === 'auth_users') await this.auth.refreshIdentityCache(actor.tenantId, target.id);
    await this.journal?.publish(actor.tenantId, operationId);
    return this.dto(completed);
  }

  private dto(row: { id: string; jobId: string; state: string; previewDigest: string; expiresAt: Date; resultJson: unknown }) {
    return { kind: IDENTITY_OPERATION_KIND, operationId: row.id, jobId: row.jobId, state: row.state === 'preview' && isMinimized((row as { selectionJson?: unknown }).selectionJson) ? 'expired' : row.state, previewDigest: row.previewDigest,
      expiresAt: row.expiresAt.toISOString(), results: row.resultJson, payloadMinimized: isMinimized((row as { selectionJson?: unknown }).selectionJson), policyVersion: POLICY, completeErasure: false,
      limitations: ['Only explicitly asserted staff/contact IDs and selected effects are covered.', 'Business, financial, issued, legal and audit evidence is preserved.'] };
  }
}

import { PiiErasureJournalService } from './pii-erasure-journal.service';
import { fieldInstruction, type ErasureInstruction } from './pii-journal-instructions';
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
import { lockMessengerRoute } from '../messenger/messenger-erasure-fence';
import { MessengerService } from '../messenger/messenger.service';
import { CompaniesService } from '../companies/companies.service';
import { AuditService } from '../users/audit.service';
import { identityDigest, MESSENGER_OPERATION_KIND, parseMessengerSelection, UUID, residualDigest, redactResidualValue, type MessengerErasureTarget } from './pii-residual-erasure.types';

type Db = Prisma.TransactionClient;
const POLICY = 'confirmed-messenger-subject/v1';
const json = (v: unknown) => v as Prisma.InputJsonValue;

@Injectable()
export class PiiMessengerErasureService {
  constructor(private readonly prisma: PrismaService, private readonly context: TenantContextService,
    private readonly requests: RequestContextService, private readonly auth: AuthService, private readonly audit: AuditService, private readonly messenger: MessengerService, @Optional() private readonly journal?: PiiErasureJournalService) {}

  private id(id: string) { if (!UUID.test(id)) throw new BadRequestException('Invalid record ID'); }
  private async actor(db: Db, actor: AuthUser) {
    const session = this.requests.get()?.auth;
    if (session?.source !== 'session' || session.actorUserId !== actor.id || !isHumanPrincipal(actor.principalType)
      || !actor.tenantId || this.context.getTenantId() !== actor.tenantId) throw new ForbiddenException('Human compliance session required');
    if (!await lockAuthUserActorFence(db, actor.tenantId, actor.id)) throw new ForbiddenException('Operator unavailable');
    const saved = await db.authUser.findFirstOrThrow({ where: { id: actor.id, tenantId: actor.tenantId } });
    if (!saved.isActive || saved.principalType !== 'human' || saved.authorizationEpoch !== session.authorizationEpoch) throw new ForbiddenException('Session security state changed');
    const current = this.auth.identityActorFromRecord(saved);
    if (!current.permissions.includes('compliance.manage')) throw new ForbiddenException('Compliance permission required');
    return current;
  }
  private async job(db: Db, id: string, actor: AuthUser) {
    this.id(id);
    const row = await db.dataErasureJob.findFirst({ where: { id, tenantId: actor.tenantId } });
    if (!row) throw new NotFoundException('Erasure job not found');
    if (row.status === 'in_progress') throw new ConflictException('Legacy erasure is running');
    return { id: row.id, targetUserId: row.targetUserId, targetEmail: row.targetEmail };
  }
  private async load(db: Db, actor: AuthUser, target: Pick<MessengerErasureTarget, 'family' | 'id'>) {
    if (target.family === 'messenger_user_links') {
      if (!actor.permissions.includes('settings.read') || !actor.permissions.includes('settings.manage')) throw new ForbiddenException('Messenger settings access required');
      const initial = await db.messengerUserLink.findFirst({ where: { id: target.id, tenantId: actor.tenantId } });
      if (!initial) throw new NotFoundException('Messenger link not found');
      if (initial.systemUserId) await lockAuthUserActorFence(db, actor.tenantId, initial.systemUserId);
      await lockMessengerRoute(db, actor.tenantId, initial.platform, initial.platformUserId);
      await db.$queryRaw`SELECT id FROM messenger_user_links WHERE id = ${target.id}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
      const row = await db.messengerUserLink.findFirstOrThrow({ where: { id: target.id, tenantId: actor.tenantId } });
      if (row.systemUserId !== initial.systemUserId || row.platformUserId !== initial.platformUserId || row.platform !== initial.platform) throw new ConflictException('Messenger link changed');
      return { row, reason: null, digest: identityDigest(row) };
    }
    if (!actor.permissions.includes('companies.read') || !actor.permissions.includes('companies.write')) throw new ForbiddenException('Company read/write access required');
    await db.$queryRaw`SELECT id FROM crm_company_channels WHERE id = ${target.id}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
    const row = await db.crmCompanyChannel.findFirst({ where: { id: target.id, tenantId: actor.tenantId }, include: { company: true, quotationDeliveries: { select: { id: true }, orderBy: { id: 'asc' } } } });
    if (!row || !CompaniesService.isVisibleTo(row.company, actor)) throw new NotFoundException('Company channel not found');
    const shipmentEvidence = await db.logShipmentNotificationDelivery.findMany({ where: { tenantId: actor.tenantId, channelId: target.id }, select: { id: true }, orderBy: { id: 'asc' } });
    const nonEmailEvidence = await db.logShipmentNonEmailDelivery.findMany({ where: { tenantId: actor.tenantId, channelId: target.id }, select: { id: true }, orderBy: { id: 'asc' } });
    const reason = row.quotationDeliveries.length || shipmentEvidence.length || nonEmailEvidence.length ? 'protected_reference' : null;
    return { row, reason, digest: identityDigest({ row, shipmentEvidence, nonEmailEvidence }) };
  }
  private result(target: MessengerErasureTarget, reason: string | null, outcome: string) {
    return { family: target.family, id: target.id, effect: target.effect, fields: target.fields.map(f => f.field), outcome: reason ? 'preserved' : outcome,
      ...(reason ? { reason } : {}), effects: reason ? [] : target.effect === 'field-redaction' ? ['selected_label'] : ['deactivate', 'routing_tombstone', 'clear_personal_label'] };
  }
  async review(jobId: string, input: unknown, actor: AuthUser) {
    const body = input as { kind?: string; family?: string; id?: string } | null;
    if (!body || body.kind !== MESSENGER_OPERATION_KIND || (body.family !== 'messenger_user_links' && body.family !== 'crm_company_channels')
      || typeof body.id !== 'string' || !UUID.test(body.id) || Object.keys(body).some(k => !['kind', 'family', 'id'].includes(k))) throw new BadRequestException('Invalid messenger review');
    const target = { family: body.family, id: body.id } as MessengerErasureTarget;
    return this.prisma.$transaction(async db => {
      const current = await this.actor(db, actor); await this.job(db, jobId, current);
      const source = await this.load(db, current, target);
      return { kind: MESSENGER_OPERATION_KIND, family: target.family, id: target.id, sourceDigest: source.digest, reason: source.reason,
        ...(target.family === 'crm_company_channels' ? { fields: [{ field: 'label', value: 'label' in source.row ? source.row.label : null, sourceDigest: residualDigest('label' in source.row ? source.row.label : null) }] } : {}) };
    });
  }
  async preview(jobId: string, input: unknown, actor: AuthUser) {
    const selection = parseMessengerSelection(input), keyHash = identityDigest(selection.idempotencyKey);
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
        const source = await this.load(db, current, target);
        if (source.digest !== target.sourceDigest) throw new ConflictException('Messenger source changed; review again');
        if (target.effect === 'field-redaction' && !source.reason) redactResidualValue('label' in source.row ? source.row.label : null, target.fields[0]!, true);
        sources[`${target.family}:${target.id}`] = source.digest;
        results.push(this.result(target, source.reason, 'selected'));
      }
      const previewDigest = identityDigest({ requestDigest, sources, results });
      return this.dto(await db.piiResidualOperation.create({ data: { tenantId: actor.tenantId, actorUserId: actor.id, jobId, keyHash, requestDigest, previewDigest,
        policyVersion: POLICY, selectionJson: json(selection), sourcesJson: json(sources), resultJson: json(results), expiresAt: new Date(Date.now() + 30 * 60_000) } }));
    }, { timeout: 30_000 });
  }
  private async operation(db: Db, jobId: string, id: string, actor: AuthUser) {
    this.id(jobId); this.id(id);
    const row = await db.piiResidualOperation.findFirst({ where: { id, jobId, tenantId: actor.tenantId, actorUserId: actor.id } });
    if (!row || row.policyVersion !== POLICY) throw new NotFoundException('Messenger operation not found');
    return row;
  }
  async get(jobId: string, operationId: string, actor: AuthUser) {
    return this.prisma.$transaction(async db => {
      const current = await this.actor(db, actor), row = await this.operation(db, jobId, operationId, current);
      await this.job(db, jobId, current);
      for (const target of retainedSelection(row.selectionJson, parseMessengerSelection).targets) await this.load(db, current, target);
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
      const initial = await this.operation(db, jobId, operationId, current), selection = retainedSelection(initial.selectionJson, parseMessengerSelection);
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
        const source = await this.load(db, current, target);
        if (source.digest !== sources[`${target.family}:${target.id}`] || source.digest !== target.sourceDigest) throw new ConflictException('Messenger source changed; review again');
        loaded.push({ target, source });
      }
      const transport = this.journal?.transport();
      const instructions: ErasureInstruction[] = transport ? loaded.filter(x => !x.source.reason).flatMap(({ target, source }): ErasureInstruction[] => target.effect === 'identity-erasure'
        ? [{ kind: 'messenger', table: target.family, id: target.id }]
        : target.fields.map(f => fieldInstruction(transport, target.family, target.id, 'label' in source.row ? source.row.label : null, f, true))) : [];
      const journalId = await this.journal?.begin(db, current.tenantId, jobId, operationId, instructions);
      const results = [];
      for (const { target, source } of loaded) {
        if (!source.reason) {
          if (target.family === 'messenger_user_links') {
            const row = source.row as { platform: string; platformUserId: string };
            const marker = await lockMessengerRoute(db, current.tenantId, row.platform, row.platformUserId);
            await db.messengerUserLink.update({ where: { id: target.id }, data: { isActive: false, platformUserId: `erased:${target.id}`, displayName: null, systemUserId: null } });
            await db.piiAnonymizationLog.create({ data: { tenantId: current.tenantId, erasureJobId: jobId, entityTable: target.family, entityId: target.id, fieldsErased: ['platformUserId', 'displayName', 'systemUserId', marker] } });
          } else {
            const label = 'label' in source.row ? source.row.label : null;
            const data = target.effect === 'identity-erasure' ? { isActive: false, externalId: `erased:${target.id}`, label: null } : { label: redactResidualValue(label, target.fields[0]!, true) };
            await db.crmCompanyChannel.update({ where: { id: target.id }, data });
            await db.piiAnonymizationLog.create({ data: { tenantId: current.tenantId, erasureJobId: jobId, entityTable: target.family, entityId: target.id, fieldsErased: target.effect === 'identity-erasure' ? ['externalId', 'label', 'isActive'] : ['label'] } });
          }
        }
        results.push(this.result(target, source.reason, 'erased'));
      }
      await this.audit.recordEventDurably({ actorUserId: current.id, actorLogin: null, action: 'pii_erasure.messenger_confirmed', entityType: 'PiiResidualOperation', entityId: operationId,
        detail: { jobId, policyVersion: POLICY, results } }, randomUUID(), db);
      const completed = await db.piiResidualOperation.update({ where: { id: operationId }, data: { state: 'completed_with_exceptions', resultJson: json(results) } });
      await this.journal?.committed(db, journalId ?? null);
      return completed;
    }, { timeout: 30_000 });
    this.audit.invalidateCache();
    this.messenger.invalidateUserLinks(actor.tenantId, retainedSelection(completed.selectionJson, parseMessengerSelection).targets.filter(t => t.family === 'messenger_user_links').map(t => t.id));
    await this.journal?.publish(actor.tenantId, operationId);
    return this.dto(completed);
  }
  private dto(row: { id: string; jobId: string; state: string; previewDigest: string; expiresAt: Date; resultJson: unknown }) {
    return { kind: MESSENGER_OPERATION_KIND, operationId: row.id, jobId: row.jobId, state: row.state === 'preview' && isMinimized((row as { selectionJson?: unknown }).selectionJson) ? 'expired' : row.state, previewDigest: row.previewDigest,
      expiresAt: row.expiresAt.toISOString(), results: row.resultJson, payloadMinimized: isMinimized((row as { selectionJson?: unknown }).selectionJson), policyVersion: POLICY, completeErasure: false,
      limitations: ['Only explicitly asserted personal link/channel IDs are covered.', 'Delivery evidence and bot configuration are preserved.', 'Already submitted provider messages cannot be recalled.'] };
  }
}

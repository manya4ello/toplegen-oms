import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { BalancesService } from '../balances/balances.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { ClaimsService } from '../claims/claims.service';
import { TrialsService } from '../trials/trials.service';
import type { AuthUser } from '../auth/auth.types';
import { isHumanPrincipal } from '../auth/auth.types';
import { RETENTION_POLICY_VERSION, retentionDeadline } from './retention-category-policy';

export const REVIEW_SOURCES = ['auth_user', 'portal_membership', 'crm_contact', 'sales_intake_threads', 'sales_intake_messages', 'crm_activity_attachments', 'attachments', 'wiki_documents'] as const;
export type ReviewSource = typeof REVIEW_SOURCES[number];
type Row = Record<string, unknown> & { id: string; companyId?: string | null; isActive?: boolean; disabledAt?: string | null };
type Evidence = { sourceFingerprint: string; eventAt: Date; obligationsEndedAt: Date; reason: string; reviewedAt: Date; reviewedBy: string; revision: number; historyJson: Prisma.JsonValue };
export interface ReviewEvidenceInput {
  policyVersion: string; source: ReviewSource; subjectId: string; fingerprint: string; revision: number;
  eventAt: string; obligationsEndedAt: string; reason: string; obligationsConfirmed: boolean;
}
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const fingerprint = (row: Row) => createHash('sha256').update(JSON.stringify(row)).digest('hex');

/** Read-only candidates. Review readiness is never permission for scheduled deletion. */
@Injectable()
export class RetentionReviewCandidatesService {
  constructor(private readonly db: PrismaService, private readonly context: TenantContextService,
    private readonly balances: BalancesService, private readonly orders: SalesOrdersService,
    private readonly rfqs: RfqsService, private readonly claims: ClaimsService, private readonly trials: TrialsService) {}

  private scope(tenant: string, source: string, after: string | null, limit: number) {
    if (!tenant?.trim()) throw new ForbiddenException('Current tenant required');
    if (!REVIEW_SOURCES.includes(source as ReviewSource) || (after && !uuid.test(after)) || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new BadRequestException('Invalid review page');
  }
  private async rows(db: Prisma.TransactionClient, tenant: string, source: ReviewSource, after: string | null, limit: number, id?: string): Promise<Row[]> {
    let from: Prisma.Sql, scope: Prisma.Sql, extra = Prisma.empty;
    switch (source) {
      case 'auth_user': from = Prisma.sql`auth_users r`; scope = Prisma.sql`r."tenantId" = ${tenant} AND r."principalType" = 'human'`; break;
      case 'portal_membership': from = Prisma.sql`portal_user_tenants r`; scope = Prisma.sql`r."tenantId"::text = ${tenant}`; break;
      case 'crm_contact': from = Prisma.sql`crm_contacts r JOIN crm_companies p ON p.id = r."companyId"`; scope = Prisma.sql`p."tenantId" = ${tenant}`; break;
      case 'sales_intake_messages': from = Prisma.sql`sales_intake_messages r JOIN sales_intake_threads p ON p.id = r."threadId"`; scope = Prisma.sql`p."tenantId" = ${tenant}`; extra = Prisma.sql`|| jsonb_build_object('companyId', p."companyId", 'parentUpdatedAt', p."updatedAt")`; break;
      case 'crm_activity_attachments': from = Prisma.sql`crm_activity_attachments r JOIN crm_activities p ON p.id = r."activityId"`; scope = Prisma.sql`p."tenantId" = ${tenant}`; extra = Prisma.sql`|| jsonb_build_object('companyId', p."companyId")`; break;
      default: from = Prisma.sql`${Prisma.raw(source)} r`; scope = Prisma.sql`r."tenantId" = ${tenant}`;
    }
    const result = await db.$queryRaw<Array<{ row: Row }>>(Prisma.sql`SELECT to_jsonb(r) ${extra} AS row FROM ${from} WHERE ${scope}
      ${after ? Prisma.sql`AND r.id > ${after}::uuid` : Prisma.empty} ${id ? Prisma.sql`AND r.id = ${id}::uuid` : Prisma.empty} ORDER BY r.id LIMIT ${limit}`);
    return result.map(item => item.row);
  }
  private async evidence(db: Prisma.TransactionClient, tenant: string, source: ReviewSource, id: string) {
    return (await db.$queryRaw<Evidence[]>`SELECT * FROM retention_review_evidence WHERE "tenantId" = ${tenant} AND source = ${source} AND "subjectId" = ${id}::uuid`)[0];
  }
  private async obligations(tenant: string, companyId: string): Promise<string | null> {
    return this.context.run(tenant, async () => {
      // Services own status semantics and read current operational state. IDs are always tenant-scoped.
      const [balance, orders, rfqs, claimIds, trialIds] = await Promise.all([
        this.balances.getCompanyBalances(companyId), this.orders.listSalesOrders(undefined, undefined, companyId),
        this.rfqs.listRfqs(undefined, undefined, companyId),
        this.db.claim.findMany({ where: { tenantId: tenant, clientCompanyId: companyId }, select: { id: true } }),
        this.db.trialCase.findMany({ where: { tenantId: tenant, clientCompanyId: companyId }, select: { id: true } }),
      ]);
      if (balance.entries.some(entry => entry.status !== 'settled' || (entry.openAmount !== undefined && (!Number.isFinite(Number(entry.openAmount)) || Number(entry.openAmount) !== 0)) || entry.discrepancies?.some(d => d.status !== 'resolved'))) return 'debt_or_financial_dispute';
      if (orders.some(order => !['closed', 'cancelled'].includes(order.status))) return 'active_order';
      if (rfqs.some(rfq => !['closed', 'cancelled', 'lost', 'converted'].includes(rfq.status))) return 'active_rfq';
      for (const { id } of claimIds) if (!['resolved', 'rejected'].includes((await this.claims.getClaimWorkspace(id)).claim.status)) return 'open_claim';
      for (const { id } of trialIds) if (!['returned', 'converted'].includes((await this.trials.getTrialCaseWorkspace(id)).trialCase.status)) return 'open_trial';
      return null;
    });
  }
  private async assess(tenant: string, source: ReviewSource, row: Row, now: Date) {
    const evidence = await this.evidence(this.db, tenant, source, row.id);
    const categoryId = (source === 'auth_user' || source === 'portal_membership') ? 'disabled_users' : 'inactive_business_material';
    const nativeDisable = typeof row.disabledAt === 'string' ? row.disabledAt : null;
    const eventAt = evidence?.eventAt?.toISOString() ?? nativeDisable;
    const endedAt = evidence?.obligationsEndedAt?.toISOString() ?? null;
    const base = { source, id: row.id, categoryId, policyVersion: RETENTION_POLICY_VERSION, fingerprint: fingerprint(row),
      eligible: false as const, reviewReady: false, eventAt, obligationsEndedAt: endedAt, deadline: null as string | null,
      evidenceRevision: evidence?.revision ?? 0, reviewedBy: evidence?.reviewedBy ?? null, reviewedAt: evidence?.reviewedAt?.toISOString() ?? null,
      selection: { ...(source === 'portal_membership' ? { membershipId: row.id } : {}), kind: source === 'portal_membership' ? 'portal_subject/v1' : source === 'auth_user' || source === 'crm_contact' ? 'staff_contact/v1' : ['attachments', 'crm_activity_attachments', 'wiki_documents'].includes(source) ? 'local_files/v2' : 'current_text/v1',
        family: source === 'portal_membership' ? 'portal_user_tenants' : source === 'auth_user' ? 'auth_users' : source === 'crm_contact' ? 'crm_contacts' : source, id: source === 'portal_membership' ? String(row.portalUserId) : row.id } };
    const result = (reason: string, reviewReady = false) => ({ ...base, reason, reviewReady });
    if (await this.db.retentionHold.count({ where: { tenantId: tenant, releasedAt: null, OR: [{ categoryId: null }, { categoryId, subjectType: null }, { categoryId, subjectType: source, subjectId: row.id }] } })) return result('hold');
    if (source === 'portal_membership' && !['suspended', 'revoked'].includes(String(row.status))) return result('active_subject');
    if ((source === 'auth_user' || source === 'crm_contact') && row.isActive !== false) return result('active_subject');
    if (!evidence || !eventAt || !endedAt) return result('reviewed_dates_required');
    if (evidence.sourceFingerprint !== base.fingerprint) return result('source_changed');
    // The operator explicitly attests warranty, external disputes and relationship closure;
    // missing models or dates are never inferred from updatedAt or inactivity.
    if (source !== 'auth_user' && !row.companyId) return result('unknown_company_obligations');
    if (row.companyId) {
      try { const reason = await this.obligations(tenant, row.companyId); if (reason) return result(reason); }
      catch { return result('obligations_check_failed'); }
    }
    let lastBusinessEvent = 0;
    if (row.companyId) {
      const [activity] = await this.db.$queryRaw<Array<{ lastEvent: Date | null; lastChange: Date | null }>>(Prisma.sql`SELECT max(event) AS "lastEvent", max(changed) AS "lastChange" FROM (
        SELECT date AS event, "createdAt" AS changed FROM crm_activities WHERE "tenantId" = ${tenant} AND "companyId" = ${row.companyId}::uuid
        UNION ALL SELECT m."receivedAt", m."persistedAt" FROM sales_intake_messages m JOIN sales_intake_threads t ON t.id=m."threadId" WHERE t."tenantId"=${tenant} AND t."companyId"=${row.companyId}::uuid
        UNION ALL SELECT "receivedAt", "updatedAt" FROM sales_rfqs WHERE "tenantId"=${tenant} AND "requesterCompanyId"=${row.companyId}::uuid
        UNION ALL SELECT "confirmedAt", "updatedAt" FROM sales_orders WHERE "tenantId"=${tenant} AND "companyId"=${row.companyId}::uuid
        UNION ALL SELECT "resolvedAt", "updatedAt" FROM claims WHERE "tenantId"=${tenant} AND "clientCompanyId"=${row.companyId}::uuid
        UNION ALL SELECT "issuedAt", "updatedAt" FROM trial_cases WHERE "tenantId"=${tenant} AND "clientCompanyId"=${row.companyId}::uuid
      ) events`);
      // Change times invalidate a prior attestation, but never stand in for an event date.
      if (activity?.lastChange && activity.lastChange > evidence.reviewedAt) return result('source_changed');
      lastBusinessEvent = activity?.lastEvent?.getTime() ?? 0;
    }
    const event = new Date(Math.max(new Date(eventAt).getTime(), new Date(endedAt).getTime(), nativeDisable ? new Date(nativeDisable).getTime() : 0, lastBusinessEvent));
    const deadline = retentionDeadline(event, (source === 'auth_user' || source === 'portal_membership') ? { unit: 'days', value: 90 } : { unit: 'calendar_months', value: 24 });
    if (!deadline) return result('reviewed_dates_required');
    base.deadline = deadline.toISOString();
    return result(deadline > now ? 'retention_window' : 'operator_review_due', deadline <= now);
  }
  async preview(tenant: string, source: ReviewSource, after: string | null = null, limit = 50, now = new Date()) {
    this.scope(tenant, source, after, limit);
    if (!Number.isFinite(now.getTime())) throw new BadRequestException('Invalid review time');
    const rows = await this.rows(this.db, tenant, source, after, limit + 1);
    const items = [];
    for (const row of rows.slice(0, limit)) items.push(await this.assess(tenant, source, row, now));
    return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null, exceptions: ['Review only: exact field/file selection and native BUG-158 confirmation remain mandatory.'] };
  }
  async recordEvidence(actor: AuthUser, input: ReviewEvidenceInput) {
    this.scope(actor?.tenantId ?? '', input?.source, null, 1);
    if (!actor.id || !isHumanPrincipal(actor.principalType)) throw new ForbiddenException('Human review required');
    if (input.policyVersion !== RETENTION_POLICY_VERSION) throw new ConflictException('Retention policy version changed');
    if (!uuid.test(input.subjectId) || !/^[a-f0-9]{64}$/.test(input.fingerprint) || !Number.isInteger(input.revision) || input.revision < 0 || input.obligationsConfirmed !== true || typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 500) throw new BadRequestException('Explicit subject, obligations confirmation and reason required');
    const event = new Date(input.eventAt), ended = new Date(input.obligationsEndedAt), now = new Date();
    if (![event, ended].every(date => Number.isFinite(date.getTime()) && date <= now)) throw new BadRequestException('Reviewed dates must be valid and not in future');
    const tenant = actor.tenantId!;
    await this.db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`retention-policy:${tenant}`}, 0))`;
      const row = (await this.rows(tx, tenant, input.source, null, 1, input.subjectId))[0];
      if (!row) throw new NotFoundException('Subject not found');
      if (fingerprint(row) !== input.fingerprint) throw new ConflictException('Subject changed; reload review');
      if (input.source === 'portal_membership' && !['suspended', 'revoked'].includes(String(row.status))) throw new ConflictException('Active membership cannot be reviewed as inactive');
      if ((input.source === 'auth_user' || input.source === 'crm_contact') && row.isActive !== false) throw new ConflictException('Active subject cannot be reviewed as inactive');
      const previous = await this.evidence(tx, tenant, input.source, input.subjectId);
      if ((previous?.revision ?? 0) !== input.revision) throw new ConflictException('Evidence changed; reload review');
      const entry = { actorId: actor.id, at: now.toISOString(), eventAt: event.toISOString(), obligationsEndedAt: ended.toISOString(), reason: input.reason.trim(), sourceFingerprint: input.fingerprint };
      const history = [...(Array.isArray(previous?.historyJson) ? previous.historyJson : []), entry];
      await tx.$executeRaw`INSERT INTO retention_review_evidence (id,"tenantId",source,"subjectId","sourceFingerprint","eventAt","obligationsEndedAt",reason,"reviewedBy","reviewedAt",revision,"historyJson")
        VALUES (${randomUUID()}::uuid,${tenant},${input.source},${input.subjectId}::uuid,${input.fingerprint},${event},${ended},${input.reason.trim()},${actor.id}::uuid,${now},${input.revision + 1},${JSON.stringify(history)}::jsonb)
        ON CONFLICT ("tenantId",source,"subjectId") DO UPDATE SET "sourceFingerprint"=EXCLUDED."sourceFingerprint","eventAt"=EXCLUDED."eventAt","obligationsEndedAt"=EXCLUDED."obligationsEndedAt",reason=EXCLUDED.reason,"reviewedBy"=EXCLUDED."reviewedBy","reviewedAt"=EXCLUDED."reviewedAt",revision=EXCLUDED.revision,"historyJson"=EXCLUDED."historyJson"`;
      await tx.retentionExecutionState.upsert({ where: { tenantId: tenant }, create: { tenantId: tenant, policyVersion: RETENTION_POLICY_VERSION, revision: 1 }, update: { revision: { increment: 1 }, mode: 'paused', approvedRunId: null, activatedAt: null, activatedBy: null } });
    });
    return { ok: true, revision: input.revision + 1 };
  }
}

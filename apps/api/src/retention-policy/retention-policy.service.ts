import { RetentionSweepService } from './retention-sweep.service';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import type { AuthUser } from '../auth/auth.types';
import { isHumanPrincipal } from '../auth/auth.types';
import type { ActivateRetentionPolicyDto, CreateRetentionHoldDto, RetentionPolicyDto, UpsertRetentionPolicyDto } from './retention-policy.types';
import { RETENTION_CATEGORIES, RETENTION_POLICY_VERSION, RETENTION_REPORT_MAX_AGE_MS } from './retention-category-policy';

const DEFAULTS: Omit<RetentionPolicyDto, 'id' | 'tenantId' | 'isActive' | 'createdAt' | 'updatedAt'>[] = [
  { entityType: 'auth_user',          retentionDays: 365 * 3, retentionTrigger: 'last_login',    legalBasis: 'gdpr_contract',            notes: 'Unapproved example: user account — 3 years after last login; period and legal basis require review' },
  { entityType: 'crm_contact',        retentionDays: 365 * 5, retentionTrigger: 'created_at',    legalBasis: 'gdpr_legitimate_interest', notes: 'Unapproved example: business contact — 5 years after creation; period and legal basis require review' },
  { entityType: 'sales_order',        retentionDays: 365 * 7, retentionTrigger: 'order_closed',  legalBasis: 'il_financial',             notes: 'Unapproved example: financial record — 7 years after order closes; period and legal basis require review' },
  { entityType: 'sales_quotation',    retentionDays: 365 * 3, retentionTrigger: 'document_sent', legalBasis: 'gdpr_contract',            notes: 'Unapproved example: quotation — 3 years after sending; period and legal basis require review' },
  { entityType: 'audit_event',        retentionDays: 365 * 2, retentionTrigger: 'created_at',    legalBasis: 'il_security_log',          notes: 'Unapproved example: audit event — 2 years after creation; period and legal basis require review' },
  { entityType: 'generated_document', retentionDays: 365 * 7, retentionTrigger: 'document_sent', legalBasis: 'il_financial',             notes: 'Unapproved example: trade document — 7 years after sending; period and legal basis require review' },
  { entityType: 'inbox_message',      retentionDays: 365 * 2, retentionTrigger: 'created_at',    legalBasis: 'gdpr_legitimate_interest', notes: 'Unapproved example: business communication — 2 years after creation; period and legal basis require review' },
];

const EPOCH_ISO = new Date(0).toISOString();

function toDto(record: {
  id: string;
  tenantId: string;
  entityType: string;
  retentionDays: number;
  retentionTrigger: string;
  legalBasis: string;
  notes: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): RetentionPolicyDto {
  return {
    id: record.id,
    tenantId: record.tenantId,
    entityType: record.entityType,
    retentionDays: record.retentionDays,
    retentionTrigger: record.retentionTrigger as RetentionPolicyDto['retentionTrigger'],
    legalBasis: record.legalBasis as RetentionPolicyDto['legalBasis'],
    notes: record.notes ?? undefined,
    isActive: record.isActive,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

@Injectable()
export class RetentionPolicyService {
  constructor(private readonly prisma: PrismaService, private readonly sweep: RetentionSweepService) {}

  private actor(user: AuthUser): string {
    if (!user?.tenantId?.trim() || !user.id?.trim()) throw new ForbiddenException('Current tenant and actor required');
    return user.tenantId;
  }

  private version(version: unknown): void {
    if (version !== RETENTION_POLICY_VERSION) throw new ConflictException('Retention policy version changed');
  }

  private text(value: unknown, name: string, max = 128): string {
    if (typeof value !== 'string' || !value.trim() || value.length > max) throw new BadRequestException(`Invalid ${name}`);
    return value.trim();
  }

  private page(after?: string, limit?: string) {
    const take = limit === undefined ? 50 : Number(limit);
    if (!Number.isInteger(take) || take < 1 || take > 100) throw new BadRequestException('Limit must be 1..100');
    if (after && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(after)) throw new BadRequestException('Invalid cursor');
    return { take, after };
  }

  private async locked<T>(tenantId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`retention-policy:${tenantId}`}, 0))`;
      return work(tx);
    });
  }

  private state(tx: Prisma.TransactionClient, tenantId: string) {
    return tx.retentionExecutionState.upsert({
      where: { tenantId }, update: {},
      create: { tenantId, policyVersion: RETENTION_POLICY_VERSION },
    });
  }

  getCatalog() {
    return {
      policyVersion: RETENTION_POLICY_VERSION,
      categories: RETENTION_CATEGORIES,
      globalExclusions: ['active_deal', 'debt', 'warranty', 'dispute', 'investigation', 'hold', 'unknown_date_or_state'],
      operationalPolicyOnly: true,
    };
  }

  async getExecutionState(user: AuthUser) {
    const tenantId = this.actor(user);
    const state = await this.prisma.retentionExecutionState.findUnique({ where: { tenantId } });
    const readiness = await this.sweep.readiness(tenantId);
    return {
      policyVersion: RETENTION_POLICY_VERSION,
      mode: state?.policyVersion === RETENTION_POLICY_VERSION ? state.mode : 'preview_only',
      revision: state?.revision ?? 0,
      approvedRunId: state?.approvedRunId ?? null,
      executionReady: readiness.ready,
      reasonCodes: readiness.reasonCodes,
      unavailableReason: readiness.reasonCodes[0] ?? null,
    };
  }

  async preview(user: AuthUser, policyVersion: string, reportId?: string) {
    const tenantId = this.actor(user);
    this.version(policyVersion);
    const report = await this.sweep.preview(tenantId, user.id, reportId);
    if (!report) throw new ConflictException('Retention preview unavailable');
    return report;
  }

  async listReports(user: AuthUser, after?: string, limit?: string) {
    const tenantId = this.actor(user);
    const page = this.page(after, limit);
    const rows = await this.prisma.retentionRun.findMany({
      where: { tenantId, ...(page.after ? { id: { gt: page.after } } : {}) }, orderBy: { id: 'asc' }, take: page.take + 1,
    });
    const lastItem = rows[page.take - 1];
    return { items: rows.slice(0, page.take), nextCursor: rows.length > page.take && lastItem ? lastItem.id : null };
  }

  async getReport(user: AuthUser, id: string) {
    const tenantId = this.actor(user);
    this.page(this.text(id, 'reportId'));
    const report = await this.prisma.retentionRun.findFirst({ where: { tenantId, id } });
    if (!report) throw new NotFoundException('Retention report not found');
    return report;
  }

  async listHolds(user: AuthUser, after?: string, limit?: string) {
    const tenantId = this.actor(user);
    const page = this.page(after, limit);
    const rows = await this.prisma.retentionHold.findMany({
      where: { tenantId, releasedAt: null, ...(page.after ? { id: { gt: page.after } } : {}) }, orderBy: { id: 'asc' }, take: page.take + 1,
    });
    const now = Date.now();
    const lastItem = rows[page.take - 1];
    return { items: rows.slice(0, page.take).map(row => ({ ...row, reviewOverdue: row.reviewAt.getTime() <= now })), nextCursor: rows.length > page.take && lastItem ? lastItem.id : null };
  }

  async createHold(user: AuthUser, body: CreateRetentionHoldDto) {
    const tenantId = this.actor(user);
    this.version(body?.policyVersion);
    const categoryId = body.categoryId === undefined ? null : this.text(body.categoryId, 'categoryId');
    if (categoryId && !RETENTION_CATEGORIES.some(category => category.id === categoryId)) throw new BadRequestException('Unknown category');
    const subjectType = body.subjectType === undefined ? null : this.text(body.subjectType, 'subjectType');
    const subjectId = body.subjectId === undefined ? null : this.text(body.subjectId, 'subjectId');
    if (!!subjectType !== !!subjectId || (subjectId && !categoryId)) throw new BadRequestException('Subject hold requires category, subjectType and subjectId');
    const reason = this.text(body.reason, 'reason', 500);
    const reviewAt = new Date(body.reviewAt);
    return this.locked(tenantId, async tx => {
      const now = new Date();
      if (!Number.isFinite(reviewAt.getTime()) || reviewAt <= now || reviewAt.getTime() > now.getTime() + 90 * 86400000) throw new BadRequestException('Review date must be within the next 90 days');
      await this.state(tx, tenantId);
      const hold = await tx.retentionHold.create({ data: { tenantId, categoryId, subjectType, subjectId, reason, ownerUserId: user.id, assignedAt: now, reviewAt } });
      await this.invalidateApproval(tx, tenantId);
      return hold;
    });
  }

  private invalidateApproval(tx: Prisma.TransactionClient, tenantId: string) {
    return tx.retentionExecutionState.update({ where: { tenantId }, data: {
      revision: { increment: 1 }, mode: 'paused', approvedRunId: null, activatedBy: null, activatedAt: null,
    } });
  }

  async releaseHold(user: AuthUser, id: string, policyVersion: string, reason: string) {
    const tenantId = this.actor(user);
    this.version(policyVersion);
    this.page(this.text(id, 'holdId'));
    const releaseReason = this.text(reason, 'release reason', 500);
    return this.locked(tenantId, async tx => {
      const hold = await tx.retentionHold.findFirst({ where: { tenantId, id } });
      if (!hold) throw new NotFoundException('Retention hold not found');
      if (hold.releasedAt) return hold;
      await this.state(tx, tenantId);
      const released = await tx.retentionHold.update({ where: { id, tenantId }, data: { releasedAt: new Date(), releasedBy: user.id, releaseReason } });
      await this.invalidateApproval(tx, tenantId);
      return released;
    });
  }

  /** Shared with category adapters: overdue holds stay effective until explicitly released. */
  async hasHold(tenantId: string, categoryId: string, subjectType: string, subjectId: string, db: Prisma.TransactionClient = this.prisma): Promise<boolean> {
    if (!tenantId?.trim()) throw new ForbiddenException('Current tenant required');
    return (await db.retentionHold.count({ where: {
      tenantId, releasedAt: null,
      OR: [ { categoryId: null }, { categoryId, subjectType: null, subjectId: null }, { categoryId, subjectType, subjectId } ],
    } })) > 0;
  }

  async activate(user: AuthUser, body: ActivateRetentionPolicyDto) {
    const tenantId = this.actor(user);
    this.version(body?.policyVersion);
    if (body.ownerConfirmed !== true || !isHumanPrincipal(user.principalType)) throw new ForbiddenException('Human owner confirmation of the candidate report required');
    this.page(this.text(body.reportId, 'reportId'));
    return this.locked(tenantId, async tx => {
      const state = await this.state(tx, tenantId);
      const report = await tx.retentionRun.findFirst({ where: { tenantId, id: body.reportId, kind: 'preview' } });
      if (!report) throw new NotFoundException('Retention report not found');
      const now = new Date();
      if (report.policyVersion !== RETENTION_POLICY_VERSION || state.policyVersion !== RETENTION_POLICY_VERSION || report.policyRevision !== state.revision || report.expiresAt <= now || report.createdAt > now || now.getTime() - report.createdAt.getTime() >= RETENTION_REPORT_MAX_AGE_MS) throw new ConflictException('Candidate report is stale; create and review a new preview');
      if (report.status !== 'complete') throw new ConflictException('Incomplete candidate report cannot activate cleanup');
      const readiness = await this.sweep.readiness(tenantId);
      const summary = report.summaryJson as { executionReady?: boolean; schemaVersion?: number };
      if (!readiness.ready || summary.schemaVersion !== 2 || summary.executionReady !== true) throw new ConflictException('Retention execution prerequisites are not configured');
      return tx.retentionExecutionState.update({ where: { tenantId }, data: {
        mode: 'active', approvedRunId: report.id, activatedBy: user.id, activatedAt: now, nextSweepAt: null,
      } });
    });
  }

  async pause(user: AuthUser, policyVersion: string) {
    const tenantId = this.actor(user);
    this.version(policyVersion);
    return this.locked(tenantId, async tx => {
      await this.state(tx, tenantId);
      return this.invalidateApproval(tx, tenantId);
    });
  }

  async list(tenantId: string): Promise<RetentionPolicyDto[]> {
    const records = await this.prisma.retentionPolicy.findMany({
      where: { tenantId },
      orderBy: { entityType: 'asc' },
    });
    return records.map(toDto);
  }

  async upsert(tenantId: string, dto: UpsertRetentionPolicyDto): Promise<RetentionPolicyDto> {
    const record = await this.prisma.retentionPolicy.upsert({
      where: {
        tenantId_entityType: {
          tenantId,
          entityType: dto.entityType,
        },
      },
      update: {
        retentionDays: dto.retentionDays,
        retentionTrigger: dto.retentionTrigger,
        legalBasis: dto.legalBasis,
        notes: dto.notes ?? null,
      },
      create: {
        tenantId,
        entityType: dto.entityType,
        retentionDays: dto.retentionDays,
        retentionTrigger: dto.retentionTrigger,
        legalBasis: dto.legalBasis,
        notes: dto.notes ?? null,
      },
    });
    return toDto(record);
  }

  getDefaultSchedule(): RetentionPolicyDto[] {
    return DEFAULTS.map((d) => ({
      id: `default-${d.entityType}`,
      tenantId: 'default',
      entityType: d.entityType,
      retentionDays: d.retentionDays,
      retentionTrigger: d.retentionTrigger,
      legalBasis: d.legalBasis,
      notes: d.notes,
      isActive: true,
      createdAt: EPOCH_ISO,
      updatedAt: EPOCH_ISO,
    }));
  }
}

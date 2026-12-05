import { noIdempotencyEffect } from '../common/idempotency-retention';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { AuditService } from '../users/audit.service';
import { AlertsService } from '../alerts/alerts.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import { InventoryService } from '../inventory/inventory.service';
import { claimReceiptOptions, postClaimInventoryReturn, validateReceiptLines, type ClaimReturnCommand } from './claim-inventory-return';
import {
  cloneDefaultClaims,
  DEFAULT_CLAIMS,
  type ClaimRecord,
} from './claims.seed';
import type {
  ClaimDetail,
  ClaimItemRecord,
  ClaimStatus,
  ClaimListItem,
  ClaimsWorkspace,
  ClaimWorkspace,
  CloseClaimRequest,
  CreateClaimRequest,
  ReceiveClaimRequest,
  ReviewClaimRequest,
  ResolveClaimRequest,
} from './claims.types';

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  open: ['under_review', 'rejected'],
  under_review: ['accepted', 'rejected'],
  accepted: ['resolved'],
  rejected: ['resolved'],
  resolved: [],
};

@Injectable()
export class ClaimsService implements OnModuleInit {
  // Per-tenant in-memory store (BUG-135 Phase B): one bucket per tenantId so a
  // tenant's claim lookups (getRecord) only ever see its own records — fixing
  // the cross-tenant read leak that the single shared array allowed.
  // Stores the load PROMISE (not the array) so concurrent cold loads for the
  // same tenant share one load instead of a later load overwriting a bucket a
  // just-created claim was already unshifted into.
  private claimsByTenant = new Map<string, Promise<ClaimRecord[]>>();
  private creationByTenant = new Map<string, Promise<void>>();
  private transitionByClaim = new Map<string, Promise<void>>();

  constructor(
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    private readonly alertsService: AlertsService,
    private readonly inventoryService: InventoryService,
    private readonly tenantContext: TenantContextService,
    private readonly handoffsService: HandoffsService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    await this.seedIfNeeded();
    // Buckets load lazily per tenant via getClaims(); the startup overdue sweep
    // runs for the startup-context ('default') tenant, as before.
    await this.raiseOverdueAlerts();
  }

  /**
   * The current tenant's claim bucket, loaded from the DB on first access. Every
   * read AND write goes through this, so all access is scoped to the requesting
   * tenant and never sees/mutates another tenant's claim (BUG-135 Phase B).
   */
  private getClaims(): Promise<ClaimRecord[]> {
    const tid = this.tenantContext.getTenantId();
    return this.claimsByTenant.get(tid) ?? this.loadBucket(tid);
  }

  /**
   * Loads (or reloads) a tenant's bucket and caches the load PROMISE — set
   * synchronously before any await so concurrent cold callers share one load,
   * and dropped on failure so a rejected load is never left cached (the next
   * call retries). Used by both getClaims() and clearSeedData().
   */
  private loadBucket(tid: string): Promise<ClaimRecord[]> {
    const bucket = (this.prismaService.connectionEnabled
      ? this.loadFromPrisma()
      : Promise.resolve(cloneDefaultClaims())
    ).catch((err) => {
      this.claimsByTenant.delete(tid);
      throw err;
    });
    this.claimsByTenant.set(tid, bucket);
    return bucket;
  }

  async getClaimsWorkspace(query?: string): Promise<ClaimsWorkspace> {
    const items = await this.listClaims(query);

    return {
      summary: {
        open: items.filter((i) => i.status === 'open').length,
        underReview: items.filter((i) => i.status === 'under_review').length,
        overdue: items.filter((i) => i.isOverdue).length,
        total: items.length,
      },
      items,
    };
  }

  async getClaimWorkspace(claimId: string): Promise<ClaimWorkspace> {
    const record = await this.getRecord(claimId);

    return {
      claim: record.claim,
      items: record.items,
      timeline: record.timeline,
    };
  }

  async listClaims(query?: string): Promise<ClaimListItem[]> {
    const claims = await this.getClaims();
    const normalizedQuery = query?.trim().toLowerCase();

    return claims
      .filter(({ claim, items }) => {
        if (!normalizedQuery) {
          return true;
        }

        return [
          claim.claimNo,
          claim.clientCompanyName,
          claim.linkedOrderNo ?? '',
          claim.linkedShipmentNo ?? '',
          claim.responsibleUser,
          ...items.map((i) => i.productName),
        ]
          .join(' ')
          .toLowerCase()
          .includes(normalizedQuery);
      })
      .map(({ claim, items }) => this.toListItem(claim, items));
  }

  async createClaim(
    input: CreateClaimRequest,
    actor: AuthUser,
  ): Promise<ClaimWorkspace> {
    const tenantId = this.tenantContext.getTenantId();
    const previous = this.creationByTenant.get(tenantId) ?? Promise.resolve();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => pending);
    this.creationByTenant.set(tenantId, tail);
    await previous;
    try {
      return await this.createClaimSerial(input, actor);
    } finally {
      release();
      if (this.creationByTenant.get(tenantId) === tail) this.creationByTenant.delete(tenantId);
    }
  }

  private async createClaimSerial(
    input: CreateClaimRequest,
    actor: AuthUser,
  ): Promise<ClaimWorkspace> {
    if (this.prismaService.connectionEnabled &&
      (typeof input.clientCompanyId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.clientCompanyId))) {
      throw new BadRequestException({
        code: 'CLAIM_COMPANY_REQUIRED',
        message: 'Select an existing company before creating a claim',
      });
    }
    const claims = await this.getClaims();
    const claimId = randomUUID();
    // Max-based per-tenant numbering (BUG-138) — array-length reused numbers
    // after deletes/restart and raced under concurrency.
    const claimPrefix = `CLM-${new Date().getFullYear()}-`;
    let maxClaim = 0;
    for (const c of claims) {
      if (!c.claim.claimNo.startsWith(claimPrefix)) continue;
      const n = parseInt(c.claim.claimNo.slice(claimPrefix.length), 10);
      if (Number.isFinite(n) && n > maxClaim) maxClaim = n;
    }
    const claimNo = `${claimPrefix}${String(maxClaim + 1).padStart(4, '0')}`;
    const now = new Date().toISOString();

    const items: ClaimItemRecord[] = input.items.map((item, idx) => ({
      id: randomUUID(),
      lineNo: idx + 1,
      productId: item.productId ?? null,
      productName: item.productName,
      quantity: item.quantity,
      uomCode: item.uomCode,
      unitPrice: item.unitPrice ?? null,
      currencyCode: item.currencyCode ?? null,
      notes: item.notes ?? null,
    }));

    const claim: ClaimDetail = {
      id: claimId,
      claimNo,
      status: 'open',
      claimType: input.claimType,
      causeType: input.causeType,
      clientCompanyId: input.clientCompanyId ?? null,
      clientCompanyName: input.clientCompanyName,
      responsibleUser: input.responsibleUser,
      linkedOrderId: input.linkedOrderId ?? null,
      linkedOrderNo: input.linkedOrderNo ?? null,
      linkedShipmentId: input.linkedShipmentId ?? null,
      linkedShipmentNo: input.linkedShipmentNo ?? null,
      claimAmount: input.claimAmount ?? null,
      currencyCode: input.currencyCode ?? null,
      dueAt: input.dueAt ?? null,
      compensationNote: null,
      replacementShipmentId: null,
      replacementShipmentNo: null,
      resolutionType: null,
      resolutionNote: null,
      resolvedAt: null,
      notes: input.notes ?? null,
      createdAt: now,
      updatedAt: now,
      isOverdue: false,
      nextAction: 'Claim opened. Move to review to begin assessment.',
    };

    const record: ClaimRecord = {
      claim,
      items,
      timeline: [
        {
          at: now,
          label: `Claim ${claimNo} opened. ${items.length} item(s) from ${input.clientCompanyName}.`,
          actor: actor.displayName,
        },
      ],
    };

    const createdVersion = await this.persistClaim(record);
    if (createdVersion) record.claim.updatedAt = createdVersion.toISOString();
    claims.unshift(record);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'claim.created',
      entityType: 'claim',
      entityId: claimId,
      entityLabel: claimNo,
      detail: {
        claimType: input.claimType,
        causeType: input.causeType,
        clientCompanyName: input.clientCompanyName,
        itemsCount: items.length,
      },
    });

    void this.handoffsService.createHandoff({
      entityType: 'claim',
      entityId: claimId,
      entityLabel: claimNo,
      fromUserId: actor.id,
      fromUserName: actor.displayName,
      toUserName: input.responsibleUser,
    });

    return this.getClaimWorkspace(claimId);
  }

  async reviewClaim(
    claimId: string,
    input: ReviewClaimRequest,
    actor: AuthUser,
  ): Promise<ClaimWorkspace> {
    return this.transitionClaim({
      claimId, actor, target: 'under_review', expectedUpdatedAt: input.expectedUpdatedAt,
      auditAction: 'claim.moved_to_review', auditDetail: { note: input.note ?? null },
      apply: (record, now) => {
        record.claim.nextAction = 'Under review. Accept or reject the claim with resolution details.';
        record.timeline.unshift({
          at: now,
          label: `Claim moved to under_review.${input.note ? ` Note: ${input.note}` : ''}`,
          actor: actor.displayName,
        });
      },
    });
  }

  async resolveClaim(
    claimId: string,
    input: ResolveClaimRequest,
    actor: AuthUser,
  ): Promise<ClaimWorkspace> {
    const requested = input.postInventoryReturn === true;
    if (requested && input.decision === 'accepted') this.requireWarehousePermission(actor);
    return this.transitionClaim({
      claimId, actor, target: input.decision, expectedUpdatedAt: input.expectedUpdatedAt,
      auditAction: `claim.${input.decision}`,
      auditDetail: {
        resolutionType: input.resolutionType ?? null,
        resolutionNote: input.resolutionNote ?? null,
      },
      inventoryReturn: { requested, eligible: input.decision === 'accepted' },
      apply: (record, now) => {
        record.claim.resolutionType = input.resolutionType ?? null;
        record.claim.resolutionNote = input.resolutionNote ?? null;
        record.claim.compensationNote = input.compensationNote ?? null;
        record.claim.nextAction = this.nextActionForDecision(input.decision, input.resolutionType);
        record.timeline.unshift({
          at: now,
          label: `Claim ${input.decision}. Resolution: ${input.resolutionType ?? 'none'}.${input.resolutionNote ? ` Note: ${input.resolutionNote}` : ''}`,
          actor: actor.displayName,
        });
      },
    });
  }

  private requireWarehousePermission(actor: AuthUser): void {
    if (!actor.permissions.includes('inventory.write')) {
      throw new ForbiddenException({ code: 'MISSING_PERMISSION', missingPermissions: ['inventory.write'],
        message: 'Recording a physical return requires inventory.write' });
    }
  }

  async getReceiptOptions(claimId: string) {
    const record = await this.getRecord(claimId);
    if (record.claim.claimType !== 'from_customer' || !this.prismaService.connectionEnabled) {
      throw new ConflictException('Receipt options require a customer claim and durable warehouse records');
    }
    return claimReceiptOptions(record, this.tenantContext.getTenantId(), this.prismaService);
  }

  async receiveReturn(claimId: string, input: ReceiveClaimRequest, actor: AuthUser): Promise<ClaimWorkspace> {
    this.requireWarehousePermission(actor);
    if (typeof input?.expectedUpdatedAt !== 'string' || !input.expectedUpdatedAt) {
      throw new BadRequestException('A physical return requires the current claim version');
    }
    const lines = validateReceiptLines(input.lines);
    if (!this.prismaService.connectionEnabled) {
      throw new ConflictException('A physical receipt requires durable warehouse and shipment records');
    }
    return this.transitionClaim({
      claimId, actor, expectedUpdatedAt: input.expectedUpdatedAt,
      auditAction: 'claim.return_received', auditDetail: {},
      inventoryReturn: { requested: true, eligible: true, lines },
      apply: (record, at) => {
        if (record.claim.claimType !== 'from_customer') throw new BadRequestException('Select a customer claim');
        record.timeline.unshift({ at, actor: actor.displayName, label: 'Customer return receipt requested' });
      },
    });
  }

  async closeClaim(
    claimId: string,
    input: CloseClaimRequest,
    actor: AuthUser,
  ): Promise<ClaimWorkspace> {
    return this.transitionClaim({
      claimId, actor, target: 'resolved', expectedUpdatedAt: input.expectedUpdatedAt,
      auditAction: 'claim.resolved',
      auditDetail: { replacementShipmentNo: input.replacementShipmentNo ?? null },
      apply: (record, now) => {
        record.claim.replacementShipmentId = input.replacementShipmentId ?? null;
        record.claim.replacementShipmentNo = input.replacementShipmentNo ?? null;
        record.claim.resolutionNote = input.resolutionNote ?? record.claim.resolutionNote;
        record.claim.resolvedAt = now;
        record.claim.nextAction = 'Claim resolved and closed.';
        record.timeline.unshift({
          at: now,
          label: `Claim resolved and closed.${input.replacementShipmentNo ? ` Replacement shipment: ${input.replacementShipmentNo}.` : ''}`,
          actor: actor.displayName,
        });
      },
    });
  }

  private async withClaimTransitionLock<T>(claimId: string, fn: () => Promise<T>): Promise<T> {
    const key = `${this.tenantContext.getTenantId()}:${claimId}`;
    const previous = this.transitionByClaim.get(key) ?? Promise.resolve();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => pending);
    this.transitionByClaim.set(key, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.transitionByClaim.get(key) === tail) this.transitionByClaim.delete(key);
    }
  }

  private async transitionClaim(input: {
    claimId: string;
    actor: AuthUser;
    target?: ClaimStatus;
    expectedUpdatedAt?: string;
    auditAction: string;
    auditDetail: Record<string, unknown>;
    inventoryReturn?: ClaimReturnCommand;
    apply: (record: ClaimRecord, now: string) => void;
  }): Promise<ClaimWorkspace> {
    return this.withClaimTransitionLock(input.claimId, async () => {
      const claims = await this.getClaims();
      const index = claims.findIndex((entry) => entry.claim.id === input.claimId);
      const cached = claims[index];
      if (!cached) throw noIdempotencyEffect(new NotFoundException('Claim not found'));
      const tenantId = this.tenantContext.getTenantId();

      const transition = async (
        current: ClaimRecord,
        status: string,
        version: string,
        tx?: Prisma.TransactionClient,
      ) => {
        if (input.target) this.assertTransition(status, input.target);
        if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== version) {
          throw noIdempotencyEffect(new ConflictException({ code: 'STALE_CLAIM_VERSION', message: 'Claim changed. Reload before retrying.' }));
        }
        const next = structuredClone(current);
        const nextAt = new Date(Math.max(Date.now(), Date.parse(version) + 1)).toISOString();
        if (input.target) next.claim.status = input.target;
        next.claim.updatedAt = nextAt;
        input.apply(next, nextAt);
        next.claim.isOverdue = this.isOverdue(next.claim);
        if (input.inventoryReturn) {
          const event = next.timeline[0];
          if (!event || event.at !== nextAt) throw new Error('Claim transition has no current timeline event');
          const receipt = await postClaimInventoryReturn(next, input.inventoryReturn, this.inventoryService,
            tenantId, input.actor.displayName, tx);
          event.inventoryReturn = receipt;
          if (input.inventoryReturn.lines && receipt.posted) event.label = 'Customer return received';
        }
        return next;
      };

      const auditDetail = (draft: ClaimRecord) => {
        const receipt = draft.timeline[0]?.inventoryReturn;
        return receipt ? { ...input.auditDetail, inventoryReturnRequested: receipt.requested,
          inventoryReturnPosted: receipt.posted, inventoryReturn: receipt } : input.auditDetail;
      };

      let next: ClaimRecord;
      if (this.prismaService.connectionEnabled) {
        const result = await this.prismaService.$transaction(async (tx) => {
          // All status callers, including legacy inventory-return calls, take this
          // tenant row lock before checking state or producing a stock effect.
          const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT id FROM claims WHERE id = ${input.claimId}::uuid
              AND "tenantId" = ${tenantId} FOR UPDATE
          `);
          if (locked.length !== 1) throw noIdempotencyEffect(new NotFoundException('Claim not found'));
          const row = await tx.claim.findFirst({
            where: { id: input.claimId, tenantId },
            select: { status: true, updatedAt: true, timelineJson: true, resolutionNote: true, resolvedAt: true },
          });
          if (!row) throw noIdempotencyEffect(new NotFoundException('Claim not found'));
          const current = structuredClone(cached);
          current.claim.status = row.status as ClaimStatus;
          current.claim.updatedAt = row.updatedAt.toISOString();
          current.claim.resolutionNote = row.resolutionNote;
          current.claim.resolvedAt = row.resolvedAt?.toISOString() ?? null;
          current.timeline = structuredClone(row.timelineJson as ClaimRecord['timeline']);
          const draft = await transition(
            current, row.status, row.updatedAt.toISOString(), tx,
          );
          const changed = await tx.claim.updateMany({
            where: { id: input.claimId, tenantId, status: row.status, updatedAt: row.updatedAt },
            data: {
              status: draft.claim.status,
              resolutionNote: draft.claim.resolutionNote,
              resolvedAt: draft.claim.resolvedAt ? new Date(draft.claim.resolvedAt) : null,
              timelineJson: draft.timeline as Prisma.InputJsonValue,
              updatedAt: new Date(draft.claim.updatedAt),
            },
          });
          if (changed.count !== 1) {
            throw new ConflictException({ code: 'STALE_CLAIM_VERSION', message: 'Claim changed. Reload before retrying.' });
          }
          const auditEvent = await this.auditService.recordEventDurably({
            actorUserId: input.actor.id,
            actorLogin: input.actor.login,
            action: input.auditAction,
            entityType: 'claim',
            entityId: input.claimId,
            entityLabel: draft.claim.claimNo,
            detail: auditDetail(draft),
          }, randomUUID(), tx);
          return { draft, auditEvent };
        }, { timeout: 30_000 });
        next = result.draft;
        this.auditService.rememberEvent(result.auditEvent);
        if (next.timeline[0]?.inventoryReturn?.posted) this.inventoryService.invalidateCache();
      } else {
        next = await transition(
          cached, cached.claim.status, cached.claim.updatedAt,
        );
        await this.auditService.recordEvent({
          actorUserId: input.actor.id,
          actorLogin: input.actor.login,
          action: input.auditAction,
          entityType: 'claim',
          entityId: input.claimId,
          entityLabel: next.claim.claimNo,
          detail: auditDetail(next),
        });
      }
      claims[index] = next;
      return { claim: next.claim, items: next.items, timeline: next.timeline };
    });
  }

  private toListItem(claim: ClaimDetail, items: ClaimItemRecord[]): ClaimListItem {
    return {
      id: claim.id,
      claimNo: claim.claimNo,
      status: claim.status,
      claimType: claim.claimType,
      causeType: claim.causeType,
      clientCompanyName: claim.clientCompanyName,
      responsibleUser: claim.responsibleUser,
      linkedOrderNo: claim.linkedOrderNo,
      claimAmount: claim.claimAmount,
      currencyCode: claim.currencyCode,
      dueAt: claim.dueAt,
      createdAt: claim.createdAt,
      isOverdue: claim.isOverdue,
      itemsCount: items.length,
    };
  }

  private assertTransition(currentStatus: string, targetStatus: string): void {
    const allowed = ALLOWED_TRANSITIONS[currentStatus] ?? [];

    if (!allowed.includes(targetStatus)) {
      throw noIdempotencyEffect(new BadRequestException(
        `Transition from '${currentStatus}' to '${targetStatus}' is not allowed`,
      ));
    }
  }

  private nextActionForDecision(
    decision: string,
    resolutionType?: string,
  ): string {
    if (decision === 'rejected') {
      return 'Claim rejected. Close the claim and notify counterparty.';
    }

    switch (resolutionType) {
      case 'credit_note':
        return 'Claim accepted. Issue credit note and close claim.';
      case 'replacement':
        return 'Claim accepted. Arrange replacement shipment and close claim.';
      case 'full_refund':
        return 'Claim accepted. Process full refund and close claim.';
      case 'partial_credit':
        return 'Claim accepted. Apply partial credit to balance and close claim.';
      default:
        return 'Claim accepted. Determine resolution and close claim.';
    }
  }

  private isOverdue(claim: ClaimDetail): boolean {
    const active = claim.status === 'open' || claim.status === 'under_review';

    if (!active) {
      return false;
    }

    // Claim is overdue if it has been open/under_review for more than 14 days
    const fourteenDaysAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    return new Date(claim.createdAt) < fourteenDaysAgo;
  }

  private async getRecord(claimId: string): Promise<ClaimRecord> {
    const claims = await this.getClaims();
    const record = claims.find((r) => r.claim.id === claimId);

    if (!record) {
      throw new NotFoundException('Claim not found');
    }

    return record;
  }

  private async raiseOverdueAlerts(): Promise<void> {
    const claims = await this.getClaims();
    const overdueClaims = claims.filter(({ claim }) =>
      this.isOverdue(claim),
    );

    for (const { claim } of overdueClaims) {
      claim.isOverdue = true;
      await this.alertsService.createAlert({
        severity: 'attention',
        category: 'claim_overdue',
        title: `Claim overdue: ${claim.claimNo}`,
        detail: `Client: ${claim.clientCompanyName}. Claim has been open for more than 14 days without resolution.`,
        entityType: 'claim',
        entityId: claim.id,
        entityLabel: claim.claimNo,
      });
    }
  }

  async seedIfNeeded(force = false): Promise<void> {
    const existingCount = await this.prismaService.claim.count();

    if (
      existingCount > 0 ||
      process.env.DATABASE_BASELINE_SEED === 'false'
    ) {
      return;
    }

    for (const entry of DEFAULT_CLAIMS) {
      await this.prismaService.claim.create({
        data: {
          id: entry.claim.id,
          tenantId: this.tenantContext.getTenantId(),
          claimNo: entry.claim.claimNo,
          status: entry.claim.status,
          claimType: entry.claim.claimType,
          causeType: entry.claim.causeType,
          clientCompanyId: entry.claim.clientCompanyId ?? '',
          clientCompanyName: entry.claim.clientCompanyName,
          responsibleUser: entry.claim.responsibleUser,
          linkedOrderId: entry.claim.linkedOrderId,
          linkedOrderNo: entry.claim.linkedOrderNo,
          linkedShipmentId: entry.claim.linkedShipmentId,
          linkedShipmentNo: entry.claim.linkedShipmentNo,
          claimAmount: entry.claim.claimAmount,
          currencyCode: entry.claim.currencyCode,
          resolutionNote: entry.claim.resolutionNote,
          resolvedAt: entry.claim.resolvedAt
            ? new Date(entry.claim.resolvedAt)
            : null,
          notes: entry.claim.notes,
          timelineJson: entry.timeline as Prisma.InputJsonValue,
          items: {
            create: entry.items.map((item) => ({
              id: item.id,
              lineNo: item.lineNo,
              productId: item.productId,
              productName: item.productName,
              quantity: item.quantity,
              uomCode: item.uomCode,
              unitPrice: item.unitPrice ? parseFloat(item.unitPrice) : null,
              currencyCode: item.currencyCode,
              notes: item.notes,
            })),
          },
        },
      });
    }
  }

  async clearSeedData(): Promise<void> {
    const ids = DEFAULT_CLAIMS.map((e) => e.claim.id);
    await this.prismaService.claim.deleteMany({ where: { id: { in: ids } } });
    // Reload the current tenant's bucket from DB after the seed purge.
    // Reload the current tenant's bucket via the shared helper (catch-on-failure
    // so a rejected reload is not left cached) and AWAIT it so callers see a
    // fresh cache when clearSeedData resolves, matching the prior behavior.
    await this.loadBucket(this.tenantContext.getTenantId());
  }

  private async loadFromPrisma(): Promise<ClaimRecord[]> {
    const rows = await this.prismaService.claim.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      include: { items: { orderBy: { lineNo: 'asc' } } },
      orderBy: { createdAt: 'desc' },
    });

    return rows.map((row) => {
      const claim: ClaimDetail = {
        id: row.id,
        claimNo: row.claimNo,
        status: row.status as ClaimDetail['status'],
        claimType: row.claimType as ClaimDetail['claimType'],
        causeType: row.causeType as ClaimDetail['causeType'],
        clientCompanyId: row.clientCompanyId,
        clientCompanyName: row.clientCompanyName,
        responsibleUser: row.responsibleUser,
        linkedOrderId: row.linkedOrderId,
        linkedOrderNo: row.linkedOrderNo,
        linkedShipmentId: row.linkedShipmentId,
        linkedShipmentNo: row.linkedShipmentNo,
        claimAmount: row.claimAmount,
        currencyCode: row.currencyCode,
        dueAt: null,
        compensationNote: null,
        replacementShipmentId: null,
        replacementShipmentNo: null,
        resolutionType: null,
        resolutionNote: row.resolutionNote,
        resolvedAt: row.resolvedAt?.toISOString() ?? null,
        notes: row.notes,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        isOverdue: false,
        nextAction: '',
      };

      claim.isOverdue = this.isOverdue(claim);
      claim.nextAction = this.deriveNextAction(claim);

      const items: ClaimItemRecord[] = row.items.map((item) => ({
        id: item.id,
        lineNo: item.lineNo,
        productId: item.productId,
        productName: item.productName,
        quantity: Number(item.quantity),
        uomCode: item.uomCode,
        unitPrice: item.unitPrice?.toString() ?? null,
        currencyCode: item.currencyCode,
        notes: item.notes,
      }));

      return {
        claim,
        items,
        timeline:
          (row.timelineJson as Array<{
            at: string;
            label: string;
            actor: string;
          }>) ?? [],
      };
    });
  }

  private deriveNextAction(claim: ClaimDetail): string {
    if (claim.isOverdue) {
      return 'Claim is overdue. Escalate or resolve immediately.';
    }

    switch (claim.status) {
      case 'open':
        return 'Claim opened. Move to review to begin assessment.';
      case 'under_review':
        return 'Under review. Accept or reject the claim with resolution details.';
      case 'accepted':
        return claim.resolutionType
          ? this.nextActionForDecision('accepted', claim.resolutionType)
          : 'Claim accepted. Determine resolution and close claim.';
      case 'rejected':
        return 'Claim rejected. Close the claim and notify counterparty.';
      case 'resolved':
        return 'Claim resolved and closed.';
      default:
        return '';
    }
  }

  private async persistClaim(record: ClaimRecord): Promise<Date | undefined> {
    if (!this.prismaService.connectionEnabled) {
      return;
    }

    const tenantId = this.tenantContext.getTenantId();
    const existing = await this.prismaService.claim.findFirst({
      where: { id: record.claim.id, tenantId },
      select: { id: true },
    });
    if (existing) {
      // UPDATE path scoped by tenantId (BUG-131/U1): foreign-id write = 0 rows.
      const updated = await this.prismaService.claim.updateMany({
        where: { id: record.claim.id, tenantId },
        data: {
          status: record.claim.status,
          resolutionNote: record.claim.resolutionNote,
          resolvedAt: record.claim.resolvedAt
            ? new Date(record.claim.resolvedAt)
            : null,
          timelineJson: record.timeline as Prisma.InputJsonValue,
        },
      });
      if (updated.count !== 1) throw new NotFoundException('Claim not found');
      const saved = await this.prismaService.claim.findFirst({
        where: { id: record.claim.id, tenantId }, select: { updatedAt: true },
      });
      return saved?.updatedAt;
    } else {
      const saved = await this.prismaService.claim.create({
        data: {
          id: record.claim.id,
          tenantId,
          claimNo: record.claim.claimNo,
          status: record.claim.status,
          claimType: record.claim.claimType,
          causeType: record.claim.causeType,
          clientCompanyId: record.claim.clientCompanyId ?? '',
          clientCompanyName: record.claim.clientCompanyName,
          responsibleUser: record.claim.responsibleUser,
          linkedOrderId: record.claim.linkedOrderId,
          linkedOrderNo: record.claim.linkedOrderNo,
          linkedShipmentId: record.claim.linkedShipmentId,
          linkedShipmentNo: record.claim.linkedShipmentNo,
          claimAmount: record.claim.claimAmount,
          currencyCode: record.claim.currencyCode,
          resolutionNote: record.claim.resolutionNote,
          resolvedAt: record.claim.resolvedAt
            ? new Date(record.claim.resolvedAt)
            : null,
          notes: record.claim.notes,
          timelineJson: record.timeline as Prisma.InputJsonValue,
          items: {
            create: record.items.map((item) => ({
              id: item.id,
              lineNo: item.lineNo,
              productId: item.productId,
              productName: item.productName,
              quantity: item.quantity,
              uomCode: item.uomCode,
              unitPrice: item.unitPrice ? parseFloat(item.unitPrice) : null,
              currencyCode: item.currencyCode,
              notes: item.notes,
            })),
          },
        },
      });
      return saved.updatedAt;
    }
  }
}

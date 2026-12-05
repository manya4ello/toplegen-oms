import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleInit,
  Optional,
  forwardRef,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CompaniesService } from '../companies/companies.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { PrismaService } from '../database/prisma.service';
import { DocumentsService } from '../documents/documents.service';
import { AuditService } from '../users/audit.service';
import { AlertsService } from '../alerts/alerts.service';
import { TenantContextService } from '../common/tenant-context.service';
import { parseMoney } from '../common/money';
import {
  cloneDefaultBalanceEntries,
  DEFAULT_BALANCE_ENTRIES,
} from './balances.seed';
import {
  appendReconciliationEvent,
  buildCompanySnapshots,
  buildCompanyTimeline,
  buildDecisionSummary,
  buildRecommendedNextAction,
  isFullySettled,
  isValidPriority,
  parseReconciliationHistory,
  parseReconciliationState,
  parsePriority,
  parseResolutionOutcome,
  parseResolutionReason,
  priorityRank,
  readActionField,
  readStringField,
  resolveReconciliationState,
  sumEntries,
  toPrismaReconciliation,
} from './balances.helpers';
import type {
  BalanceEntryListItem,
  BalancesWorkspace,
  CompanyBalancesWorkspace,
  ConfirmBalanceMatchRequest,
  OpenBalanceDiscrepancyRequest,
  RescheduleBalanceEntryRequest,
  ResolveBalanceDiscrepancyRequest,
  SettleBalanceEntryRequest,
  UpdateBalanceFollowUpRequest,
  UpdateBalanceEntryStatusRequest,
} from './balances.types';
import { FinanceLedgerService } from './finance-ledger.service';
import { lockFinanceEntry } from './finance-entry-lock';

@Injectable()
export class BalancesService implements OnModuleInit {
  private balanceEntries = cloneDefaultBalanceEntries();
  private cachedTenantId: string | null = null;

  constructor(
    private readonly companiesService: CompaniesService,
    private readonly currenciesService: CurrenciesService,
    private readonly prismaService: PrismaService,
    private readonly documentsService: DocumentsService,
    private readonly auditService: AuditService,
    @Inject(forwardRef(() => AlertsService))
    private readonly alertsService: AlertsService,
    private readonly tenantContext: TenantContextService,
    @Optional()
    private readonly financeLedger?: FinanceLedgerService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    await this.seedIfNeeded();
    this.balanceEntries = await this.loadFromPrisma();
    await this.raiseOverduePaymentAlerts();
  }

  private async raiseOverduePaymentAlerts(): Promise<void> {
    const now = new Date();

    for (const entry of this.balanceEntries) {
      if (entry.status !== 'overdue') {
        continue;
      }

      const dueDate = new Date(entry.dueDate);
      if (dueDate >= now) {
        continue;
      }

      if (entry.kind === 'receivable') {
        await this.alertsService.createAlert({
          severity: 'attention',
          category: 'overdue_payment_in',
          title: `Просроченная дебиторка: ${entry.referenceNo}`,
          detail: `${entry.companyName} — ${entry.currencyCode} ${entry.amount}. Срок: ${entry.dueDate}.`,
          dueAt: entry.dueDate,
          entityType: 'balance_entry',
          entityId: entry.id,
          entityLabel: entry.referenceNo,
        });
      } else if (entry.kind === 'payable') {
        await this.alertsService.createAlert({
          severity: 'attention',
          category: 'overdue_payment_out',
          title: `Просроченная кредиторка: ${entry.referenceNo}`,
          detail: `${entry.companyName} — ${entry.currencyCode} ${entry.amount}. Срок: ${entry.dueDate}.`,
          dueAt: entry.dueDate,
          entityType: 'balance_entry',
          entityId: entry.id,
          entityLabel: entry.referenceNo,
        });
      }
    }
  }

  private async ensureCache(force = false): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const tid = this.tenantContext.getTenantId();
    if (force || tid !== this.cachedTenantId) {
      this.balanceEntries = await this.loadFromPrisma();
      this.cachedTenantId = tid;
    }
  }

  async getBalancesWorkspace(options: { limit: number; offset: number } = { limit: 100, offset: 0 }): Promise<BalancesWorkspace> {
    // Read fresh projections from external sales and procurement transactions.
    // Keep the tenant's snapshot local across FX and document awaits.
    const entries = this.prismaService.connectionEnabled
      ? await this.loadFromPrisma()
      : this.balanceEntries;
    const { limit, offset } = options;
    const arEntries = entries.filter((e) => e.kind === 'receivable');
    const apEntries = entries.filter((e) => e.kind === 'payable' && e.status !== 'cancelled');

    // BUG-154: convertToIls returns null when no rate is available — EXCLUDE
    // those from the ILS totals (never count them at rate≈1.0) and report how
    // many were skipped so the total isn't silently understated without notice.
    let unconvertibleCount = 0;
    let totalArIls = 0;
    for (const e of arEntries) {
      const ils = await this.currenciesService.convertToIls(parseFloat(e.amount) || 0, e.currencyCode);
      if (ils === null) unconvertibleCount += 1;
      else totalArIls += ils;
    }
    totalArIls = parseFloat(totalArIls.toFixed(2));
    let totalApIls = 0;
    for (const e of apEntries) {
      const ils = await this.currenciesService.convertToIls(parseFloat(e.amount) || 0, e.currencyCode);
      if (ils === null) unconvertibleCount += 1;
      else totalApIls += ils;
    }
    totalApIls = parseFloat(totalApIls.toFixed(2));

    return {
      summary: {
        receivables: sumEntries(entries, ['receivable']),
        payables: sumEntries(entries, ['payable']),
        advancesReceived: sumEntries(entries, ['advance_received']),
        advancesIssued: sumEntries(entries, ['advance_issued']),
        goodsObligations: sumEntries(entries, ['goods_obligation']),
        overdueCount: entries.filter(
          (entry) => entry.status === 'overdue',
        ).length,
        itemsWithFollowUp: entries.filter(
          (entry) => entry.nextFollowUpAt,
        ).length,
        criticalFollowUps: entries.filter(
          (entry) => entry.followUpPriority === 'critical',
        ).length,
        evidencePendingCount: entries.filter(
          (entry) => entry.reconciliationState === 'evidence_pending',
        ).length,
        readyForResolutionCount: await (async () => {
          let count = 0;
          for (const entry of entries) {
            if (entry.status !== 'cancelled' && isFullySettled(entry.amount)) {
              const docs = await this.documentsService.listEntityDocuments('balance_entry', entry.id);
              if (docs.length > 0) count++;
            }
          }
          return count;
        })(),
        candidateMatchCount: await (async () => {
          let count = 0;
          for (const entry of entries) {
            const view = await this.buildEntryView(entry);
            if (view.matchingCandidates.length > 0) count++;
          }
          return count;
        })(),
        totalArIls,
        totalApIls,
        netPositionIls: parseFloat((totalArIls - totalApIls).toFixed(2)),
        unconvertibleCount,
        arByCurrency: await this.buildCurrencyBreakdown(arEntries),
        apByCurrency: await this.buildCurrencyBreakdown(apEntries),
      },
      companySnapshots: buildCompanySnapshots(entries),
      receivables: await Promise.all(entries
        .filter((entry) => entry.kind === 'receivable')
        .slice(offset, offset + limit)
        .map((entry) => this.buildEntryView(entry))),
      payables: await Promise.all(entries
        .filter((entry) => entry.kind === 'payable')
        .slice(offset, offset + limit)
        .map((entry) => this.buildEntryView(entry))),
      advances: await Promise.all(entries
        .filter(
          (entry) =>
            entry.kind === 'advance_received' ||
            entry.kind === 'advance_issued',
        )
        .slice(offset, offset + limit)
        .map((entry) => this.buildEntryView(entry))),
      goodsObligations: await Promise.all(entries
        .filter((entry) => entry.kind === 'goods_obligation')
        .slice(offset, offset + limit)
        .map((entry) => this.buildEntryView(entry))),
      overdueItems: await Promise.all(entries
        .filter((entry) => entry.status === 'overdue')
        .slice(offset, offset + limit)
        .map((entry) => this.buildEntryView(entry))),
      followUpQueue: await Promise.all(entries
        .filter((entry) => entry.nextFollowUpAt)
        .sort((left, right) =>
          `${priorityRank(right.followUpPriority)}${right.nextFollowUpAt}`.localeCompare(
            `${priorityRank(left.followUpPriority)}${left.nextFollowUpAt}`,
          ),
        )
        .slice(offset, offset + limit)
        .map((entry) => this.buildEntryView(entry))),
    };
  }

  async getCompanyBalances(companyId: string): Promise<CompanyBalancesWorkspace> {
    const balanceEntries = this.prismaService.connectionEnabled
      ? await this.loadFromPrisma()
      : this.balanceEntries;
    const entries = balanceEntries.filter(
      (entry) => entry.companyId === companyId,
    );
    const company = await this.companiesService.getCompanyWorkspace(companyId);

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    return {
      company: {
        id: company.company.id,
        displayName: company.company.displayName,
        legalName: company.company.legalName,
        roles: company.company.roles,
      },
      summary: {
        receivables: sumEntries(entries, ['receivable']),
        payables: sumEntries(entries, ['payable']),
        advances: sumEntries(entries, [
          'advance_received',
          'advance_issued',
        ]),
        overdueCount: entries.filter((entry) => entry.status === 'overdue')
          .length,
      },
      entries: await Promise.all(entries.map((entry) => this.buildEntryView(entry))),
      timeline: buildCompanyTimeline(entries),
    };
  }

  async updateBalanceEntryStatus(
    entryId: string,
    input: UpdateBalanceEntryStatusRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<{ entry: BalanceEntryListItem }> {
    if (this.useFinanceLedger()) {
      await this.financeLedger!.updateStatus(entryId, input, actor, operationKey);
      return this.reloadEntry(entryId);
    }
    if (!['current', 'overdue', 'scheduled', 'settled'].includes(input.status)) {
      throw new BadRequestException('Invalid balance status');
    }
    const entry = this.getWritableEntry(entryId);
    const previousStatus = entry.status;

    entry.status = input.status;
    entry.note = input.note?.trim() || entry.note;
    appendReconciliationEvent(
      entry,
      actor,
      'status_updated',
      `Status changed from ${previousStatus} to ${entry.status}.`,
    );

    await this.persistEntry(entry);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'balance.status_updated',
      entityType: 'balance_entry',
      entityId: entry.id,
      entityLabel: entry.referenceNo,
      detail: {
        previousStatus,
        nextStatus: entry.status,
        companyId: entry.companyId,
        companyName: entry.companyName,
      },
    });

    return { entry: await this.buildEntryView(entry) };
  }

  async rescheduleBalanceEntry(
    entryId: string,
    input: RescheduleBalanceEntryRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<{ entry: BalanceEntryListItem }> {
    if (this.useFinanceLedger()) {
      await this.financeLedger!.reschedule(entryId, input, actor, operationKey);
      return this.reloadEntry(entryId);
    }
    const entry = this.getWritableEntry(entryId);
    const dueDate = input.dueDate.trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
      throw new BadRequestException('Due date must be in YYYY-MM-DD format');
    }

    const previousDueDate = entry.dueDate;

    entry.dueDate = dueDate;
    entry.status = 'scheduled';
    entry.note = input.note?.trim() || entry.note;
    appendReconciliationEvent(
      entry,
      actor,
      'rescheduled',
      `Due date moved from ${previousDueDate} to ${entry.dueDate}.`,
    );

    await this.persistEntry(entry);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'balance.rescheduled',
      entityType: 'balance_entry',
      entityId: entry.id,
      entityLabel: entry.referenceNo,
      detail: {
        previousDueDate,
        nextDueDate: entry.dueDate,
        companyId: entry.companyId,
      },
    });

    return { entry: await this.buildEntryView(entry) };
  }

  async settleBalanceEntry(
    entryId: string,
    input: SettleBalanceEntryRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<{ entry: BalanceEntryListItem }> {
    if (this.useFinanceLedger()) {
      await this.financeLedger!.settle(entryId, input, actor, operationKey);
      return this.reloadEntry(entryId);
    }
    const entry = this.getWritableEntry(entryId);
    const rawRemaining = input.remainingAmount?.trim() ?? '';

    if (!rawRemaining) {
      throw new BadRequestException('Remaining amount is required');
    }

    // BUG-155: validate the amount instead of storing the raw string. Previously
    // 'abc', negatives, and amounts ABOVE the current open balance all passed
    // (only non-empty was checked), corrupting AR/AP math.
    if (!/\d/.test(rawRemaining)) {
      throw new BadRequestException('Remaining amount must be a number');
    }
    const parsedRemaining = parseMoney(rawRemaining);
    if (!Number.isFinite(parsedRemaining) || parsedRemaining < 0) {
      throw new BadRequestException('Remaining amount must be a non-negative number');
    }
    const currentOpen = parseMoney(entry.amount);
    if (parsedRemaining > currentOpen + 1e-9) {
      throw new BadRequestException(
        `Remaining amount (${parsedRemaining.toFixed(2)}) cannot exceed the current open amount (${currentOpen.toFixed(2)})`,
      );
    }
    // Canonical 2-decimal string so downstream '0' vs '0.00' checks are consistent.
    const remainingAmount = parsedRemaining.toFixed(2);

    const previousAmount = entry.amount;
    const resolutionDocument = input.resolutionDocumentId
      ? (await this.documentsService
          .listEntityDocuments('balance_entry', entry.id))
          .find((item) => item.id === input.resolutionDocumentId)
      : null;

    if (input.resolutionDocumentId && !resolutionDocument) {
      throw new BadRequestException(
        'Resolution document must belong to this balance entry',
      );
    }

    entry.amount = remainingAmount;
    entry.status = parsedRemaining === 0 ? 'current' : 'scheduled';
    entry.note = input.note?.trim() || entry.note;
    entry.resolutionOutcome = input.outcome;
    entry.resolutionReason = input.reason;
    entry.resolutionDocumentId = resolutionDocument?.id ?? null;
    entry.resolutionDocumentNo = resolutionDocument?.documentNo ?? null;
    entry.reconciliationState = resolveReconciliationState(
      remainingAmount,
      resolutionDocument?.id ?? null,
    );
    appendReconciliationEvent(
      entry,
      actor,
      'settled',
      `Open amount moved from ${previousAmount} to ${entry.amount}; outcome ${input.outcome}.`,
    );

    await this.persistEntry(entry);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'balance.settled',
      entityType: 'balance_entry',
      entityId: entry.id,
      entityLabel: entry.referenceNo,
      detail: {
        previousAmount,
        remainingAmount: entry.amount,
        outcome: entry.resolutionOutcome,
        reason: entry.resolutionReason,
        resolutionDocumentId: entry.resolutionDocumentId,
        companyId: entry.companyId,
      },
    });

    return { entry: await this.buildEntryView(entry) };
  }

  async confirmBalanceMatch(
    entryId: string,
    input: ConfirmBalanceMatchRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<{ entry: BalanceEntryListItem }> {
    if (this.useFinanceLedger()) {
      await this.ensureCache(true);
    }
    const entry = this.getEntry(entryId);
    const candidate = (await this.buildMatchingCandidates(entry, [])).find(
      (item) => item.id === input.candidateDocumentId,
    );

    if (!candidate) {
      throw new BadRequestException(
        'Candidate document is not available for this balance entry',
      );
    }

    if (this.useFinanceLedger()) {
      await this.financeLedger!.confirmMatch(entryId, input, actor, operationKey);
      return this.reloadEntry(entryId);
    }

    const result = await this.settleBalanceEntry(
      entryId,
      {
        remainingAmount: input.remainingAmount,
        outcome: input.outcome,
        reason: input.reason,
        resolutionDocumentId: candidate.id,
        note: input.note,
      },
      actor,
    );

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'balance.match_confirmed',
      entityType: 'balance_entry',
      entityId: entry.id,
      entityLabel: entry.referenceNo,
      detail: {
        candidateDocumentId: candidate.id,
        candidateDocumentNo: candidate.documentNo,
        matchScore: candidate.matchScore,
        outcome: input.outcome,
        reason: input.reason,
      },
    });

    return result;
  }

  async updateBalanceFollowUp(
    entryId: string,
    input: UpdateBalanceFollowUpRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<{ entry: BalanceEntryListItem }> {
    if (this.useFinanceLedger()) {
      await this.financeLedger!.updateFollowUp(entryId, input, actor, operationKey);
      return this.reloadEntry(entryId);
    }
    const entry = this.getWritableEntry(entryId);
    const owner = input.owner.trim();
    const nextFollowUpAt = input.nextFollowUpAt.trim();

    if (!owner) {
      throw new BadRequestException('Follow-up owner is required');
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextFollowUpAt)) {
      throw new BadRequestException(
        'Next follow-up date must be in YYYY-MM-DD format',
      );
    }

    if (!isValidPriority(input.priority)) {
      throw new BadRequestException('Invalid follow-up priority');
    }

    entry.followUpOwner = owner;
    entry.followUpPriority = input.priority;
    entry.nextFollowUpAt = nextFollowUpAt;
    entry.note = input.note?.trim() || entry.note;
    entry.reconciliationState =
      entry.reconciliationState === 'resolved' ? 'resolved' : 'follow_up';
    appendReconciliationEvent(
      entry,
      actor,
      'status_updated',
      `Follow-up assigned to ${owner} with ${input.priority} priority for ${nextFollowUpAt}.`,
    );

    await this.persistEntry(entry);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'balance.follow_up_updated',
      entityType: 'balance_entry',
      entityId: entry.id,
      entityLabel: entry.referenceNo,
      detail: {
        followUpOwner: entry.followUpOwner,
        followUpPriority: entry.followUpPriority,
        nextFollowUpAt: entry.nextFollowUpAt,
        companyId: entry.companyId,
      },
    });

    return { entry: await this.buildEntryView(entry) };
  }

  async openBalanceDiscrepancy(
    entryId: string,
    input: OpenBalanceDiscrepancyRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<{ entry: BalanceEntryListItem }> {
    if (!this.useFinanceLedger()) {
      throw new BadRequestException(
        'Durable balance discrepancies require PostgreSQL',
      );
    }
    await this.financeLedger!.openDiscrepancy(
      entryId,
      input,
      actor,
      operationKey,
    );
    return this.reloadEntry(entryId);
  }

  async resolveBalanceDiscrepancy(
    entryId: string,
    discrepancyId: string,
    input: ResolveBalanceDiscrepancyRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<{ entry: BalanceEntryListItem }> {
    if (!this.useFinanceLedger()) {
      throw new BadRequestException(
        'Durable balance discrepancies require PostgreSQL',
      );
    }
    await this.financeLedger!.resolveDiscrepancy(
      entryId,
      discrepancyId,
      input,
      actor,
      operationKey,
    );
    return this.reloadEntry(entryId);
  }

  async validateSeedLinks(): Promise<void> {
    const companyIds = new Set(
      this.balanceEntries.map((entry) => entry.companyId),
    );
    for (const companyId of companyIds) {
      await this.companiesService.getCompanyWorkspace(companyId);
    }

    const dualRoleEntity = this.balanceEntries.filter(
      (entry) => entry.companyId === 'aa000003-0000-0000-0000-000000000001',
    );
    const hasReceivable = dualRoleEntity.some(
      (entry) => entry.kind === 'receivable',
    );
    const hasPayableLike = dualRoleEntity.some(
      (entry) =>
        entry.kind === 'advance_issued' || entry.kind === 'goods_obligation',
    );

    if (!hasReceivable || !hasPayableLike) {
      throw new Error(
        'Balance seed validation failed: dual-role company split is incomplete',
      );
    }
  }

  private async buildCurrencyBreakdown(entries: BalanceEntryListItem[]) {
    const byCurrency = new Map<string, number>();
    for (const entry of entries) {
      const amount = parseFloat(entry.amount) || 0;
      byCurrency.set(entry.currencyCode, (byCurrency.get(entry.currencyCode) ?? 0) + amount);
    }
    const results = [];
    for (const [currency, native] of byCurrency.entries()) {
      // BUG-154: no rate → show ils 0 next to the (non-zero) native amount
      // rather than a misleading 1:1 conversion.
      const ils = await this.currenciesService.convertToIls(native, currency);
      results.push({
        currency,
        native: parseFloat(native.toFixed(2)),
        ils: ils ?? 0,
      });
    }
    return results.sort((a, b) => b.ils - a.ils);
  }

  private getEntry(entryId: string): BalanceEntryListItem {
    const entry = this.balanceEntries.find((item) => item.id === entryId);

    if (!entry) {
      throw new NotFoundException('Balance entry not found');
    }

    return entry;
  }

  private getWritableEntry(entryId: string): BalanceEntryListItem {
    const entry = this.getEntry(entryId);
    if (entry.status === 'cancelled') {
      throw new ConflictException('A cancelled balance entry is read-only');
    }
    return entry;
  }

  private useFinanceLedger(): boolean {
    return this.prismaService.connectionEnabled && Boolean(this.financeLedger);
  }

  private async reloadEntry(
    entryId: string,
  ): Promise<{ entry: BalanceEntryListItem }> {
    await this.ensureCache(true);
    return { entry: await this.buildEntryView(this.getEntry(entryId)) };
  }

  private async persistEntry(entry: BalanceEntryListItem): Promise<void> {
    if (!this.prismaService.connectionEnabled) {
      return;
    }

    const tenantId = this.tenantContext.getTenantId();
    await this.prismaService.$transaction(async (tx) => {
      await lockFinanceEntry(tx, tenantId, entry.id);
      const result = await tx.finBalanceEntry.updateMany({
        where: { id: entry.id, tenantId, status: { not: 'cancelled' } },
        data: {
          amount: entry.amount,
          dueDate: entry.dueDate,
          status: entry.status,
          note: entry.note,
          followUpOwner: entry.followUpOwner,
          followUpPriority: entry.followUpPriority,
          nextFollowUpAt: entry.nextFollowUpAt,
          reconciliationState: entry.reconciliationState,
          resolutionOutcome: entry.resolutionOutcome,
          resolutionReason: entry.resolutionReason,
          resolutionDocumentId: entry.resolutionDocumentId,
          resolutionDocumentNo: entry.resolutionDocumentNo,
          reconciliationJson: toPrismaReconciliation(entry.reconciliationHistory),
        },
      });
      if (result.count === 0) throw new ConflictException('Balance entry is no longer writable');
    });
  }

  async seedIfNeeded(force = false): Promise<void> {
    const existingCount = await this.prismaService.finBalanceEntry.count();

    if (!force && process.env.DATABASE_BASELINE_SEED !== 'force' && (existingCount > 0 || process.env.DATABASE_BASELINE_SEED === 'false')) {
      return;
    }

    const tenantId = this.tenantContext.getTenantId();
    for (const entry of DEFAULT_BALANCE_ENTRIES) {
      const numericAmount = parseMoney(entry.amount);
      await this.prismaService.finBalanceEntry.upsert({
        where: { id: entry.id },
        update: {
          companyId: entry.companyId,
          companyName: entry.companyName,
          kind: entry.kind,
          referenceType: entry.referenceType,
          referenceNo: entry.referenceNo,
          currencyCode: entry.currencyCode,
          amount: entry.amount,
          originalAmount: numericAmount,
          openAmount: numericAmount,
          settledAmount: 0,
          dueDate: entry.dueDate,
          status: entry.status,
          note: entry.note,
          followUpOwner: entry.followUpOwner,
          followUpPriority: entry.followUpPriority,
          nextFollowUpAt: entry.nextFollowUpAt,
          reconciliationState: entry.reconciliationState,
          resolutionOutcome: entry.resolutionOutcome,
          resolutionReason: entry.resolutionReason,
          resolutionDocumentId: entry.resolutionDocumentId,
          resolutionDocumentNo: entry.resolutionDocumentNo,
          reconciliationJson: toPrismaReconciliation(
            entry.reconciliationHistory,
          ),
        },
        create: {
          id: entry.id,
          tenantId,
          companyId: entry.companyId,
          companyName: entry.companyName,
          kind: entry.kind,
          referenceType: entry.referenceType,
          referenceNo: entry.referenceNo,
          currencyCode: entry.currencyCode,
          amount: entry.amount,
          originalAmount: numericAmount,
          openAmount: numericAmount,
          settledAmount: 0,
          revision: 0,
          dueDate: entry.dueDate,
          status: entry.status,
          note: entry.note,
          followUpOwner: entry.followUpOwner,
          followUpPriority: entry.followUpPriority,
          nextFollowUpAt: entry.nextFollowUpAt,
          reconciliationState: entry.reconciliationState,
          resolutionOutcome: entry.resolutionOutcome,
          resolutionReason: entry.resolutionReason,
          resolutionDocumentId: entry.resolutionDocumentId,
          resolutionDocumentNo: entry.resolutionDocumentNo,
          reconciliationJson: toPrismaReconciliation(
            entry.reconciliationHistory,
          ),
        },
      });
    }
  }

  async clearSeedData(): Promise<void> {
    const ids = DEFAULT_BALANCE_ENTRIES.map((e) => e.id);
    await this.prismaService.finBalanceEntry.deleteMany({ where: { id: { in: ids } } });
    this.balanceEntries = await this.loadFromPrisma();
  }

  private async loadFromPrisma(): Promise<BalanceEntryListItem[]> {
    const entries = await this.prismaService.finBalanceEntry.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      orderBy: { dueDate: 'asc' },
      include: {
        events: { orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }] },
        discrepancies: { orderBy: [{ openedAt: 'desc' }, { createdAt: 'desc' }] },
      },
    });

    return entries.map((entry) => {
      const ledgerHistory = (entry.events ?? []).map((event) => ({
        id: event.id,
        at: event.occurredAt.toISOString(),
        actor: event.actorName,
        action: event.eventType as BalanceEntryListItem['reconciliationHistory'][number]['action'],
        summary:
          readStringField(
            event.detailJson &&
              typeof event.detailJson === 'object' &&
              !Array.isArray(event.detailJson)
              ? (event.detailJson as Record<string, unknown>)
              : {},
            'summary',
          ) ||
          `${event.eventType}: ${event.signedAmount.toFixed(2)} ${event.currencyCode}`,
        signedAmount: event.signedAmount.toFixed(2),
        openAmountAfter: event.openAmountAfter.toFixed(2),
        sourceType: event.sourceType,
        sourceId: event.sourceId,
        sourceNo: event.sourceNo,
        evidenceDocumentId: event.evidenceDocumentId,
        evidenceDocumentNo: event.evidenceDocumentNo,
      }));
      const reconciliationHistory =
        ledgerHistory.length > 0
          ? ledgerHistory
          : parseReconciliationHistory(entry.reconciliationJson);
      const latestEvent = reconciliationHistory[0];
      const openAmount = entry.openAmount?.toFixed(2) ?? entry.amount;

      return {
        id: entry.id,
        companyId: entry.companyId,
        companyName: entry.companyName,
        kind: entry.kind as BalanceEntryListItem['kind'],
        referenceType: entry.referenceType,
        referenceNo: entry.referenceNo,
        currencyCode: entry.currencyCode,
        amount: openAmount,
        originalAmount: entry.originalAmount?.toFixed(2) ?? entry.amount,
        openAmount,
        settledAmount: entry.settledAmount?.toFixed(2) ?? '0.00',
        revision: entry.revision ?? 0,
        sourceSalesOrderId: entry.sourceSalesOrderId ?? null,
        sourcePurchaseOrderId: entry.sourcePurchaseOrderId ?? null,
        dueDate: entry.dueDate,
        status: entry.status as BalanceEntryListItem['status'],
        note: entry.note,
        followUpOwner: entry.followUpOwner,
        followUpPriority: parsePriority(entry.followUpPriority),
        nextFollowUpAt: entry.nextFollowUpAt,
        reconciliationState: parseReconciliationState(
          entry.reconciliationState,
        ),
        resolutionOutcome: parseResolutionOutcome(entry.resolutionOutcome),
        resolutionReason: parseResolutionReason(entry.resolutionReason),
        resolutionDocumentId: entry.resolutionDocumentId,
        resolutionDocumentNo: entry.resolutionDocumentNo,
        resolutionDocuments: [],
        matchingCandidates: [],
        reconciliationFlags: [],
        recommendedNextAction: '',
        decisionSummary: '',
        lastActionAt: latestEvent?.at ?? null,
        lastActionBy: latestEvent?.actor ?? null,
        reconciliationHistory,
        discrepancies: (entry.discrepancies ?? []).map((discrepancy) => ({
          id: discrepancy.id,
          discrepancyType: discrepancy.discrepancyType,
          status: discrepancy.status as 'open' | 'resolved',
          description: discrepancy.description,
          owner: discrepancy.owner,
          resolution: discrepancy.resolution,
          evidenceDocumentId: discrepancy.evidenceDocumentId,
          evidenceDocumentNo: discrepancy.evidenceDocumentNo,
          openedByName: discrepancy.openedByName,
          openedAt: discrepancy.openedAt.toISOString(),
          resolvedByName: discrepancy.resolvedByName,
          resolvedAt: discrepancy.resolvedAt?.toISOString() ?? null,
          revision: discrepancy.revision,
        })),
      };
    });
  }
  private async buildEntryView(entry: BalanceEntryListItem): Promise<BalanceEntryListItem> {
    const resolutionDocuments = (await this.documentsService
      .listEntityDocuments('balance_entry', entry.id))
      .map((item) => ({
        id: item.id,
        documentNo: item.documentNo,
        title: item.title,
        status: item.status,
        updatedAt: item.updatedAt,
      }))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    if (entry.status === 'cancelled') {
      return {
        ...entry,
        resolutionDocuments,
        matchingCandidates: [],
        reconciliationFlags: [],
        recommendedNextAction: 'Keep the cancellation history for audit.',
        decisionSummary: 'The payable was cancelled with the purchase order.',
      };
    }
    const linkedResolutionDocument =
      resolutionDocuments.find(
        (item) => item.id === entry.resolutionDocumentId,
      ) ?? null;
    const matchingCandidates = await this.buildMatchingCandidates(
      entry,
      resolutionDocuments,
    );
    const reconciliationFlags: string[] = [];

    if (entry.status === 'overdue' && !entry.followUpOwner) {
      reconciliationFlags.push('overdue_without_owner');
    }

    if (!isFullySettled(entry.amount)) {
      reconciliationFlags.push('partial_balance_remaining');
    }

    if (
      entry.reconciliationState !== 'resolved' &&
      resolutionDocuments.length === 0
    ) {
      reconciliationFlags.push('evidence_missing');
    }

    if (
      linkedResolutionDocument &&
      linkedResolutionDocument.status === 'draft' &&
      entry.reconciliationState !== 'resolved'
    ) {
      reconciliationFlags.push('evidence_not_issued');
    }

    if (entry.reconciliationState === 'resolved' && linkedResolutionDocument) {
      reconciliationFlags.push('resolved_with_evidence');
    }

    if (
      !linkedResolutionDocument &&
      matchingCandidates.some((candidate) => candidate.matchScore >= 80)
    ) {
      reconciliationFlags.push('strong_document_candidate_available');
    }

    if (
      !linkedResolutionDocument &&
      matchingCandidates.length === 0 &&
      entry.referenceType !== 'legacy_open_balance'
    ) {
      reconciliationFlags.push('cross_document_match_missing');
    }

    return {
      ...entry,
      resolutionDocuments,
      matchingCandidates,
      reconciliationFlags,
      recommendedNextAction: buildRecommendedNextAction(
        entry,
        reconciliationFlags,
      ),
      decisionSummary: buildDecisionSummary(
        entry,
        linkedResolutionDocument,
        matchingCandidates,
      ),
    };
  }
  private async buildMatchingCandidates(
    entry: BalanceEntryListItem,
    resolutionDocuments: BalanceEntryListItem['resolutionDocuments'],
  ): Promise<BalanceEntryListItem['matchingCandidates']> {
    const linkedDocumentIds = new Set(
      resolutionDocuments.map((item) => item.id),
    );
    const referenceSuffix = entry.referenceNo.match(/(\d+)$/)?.[1] ?? '';

    return (await this.documentsService
      .listDocuments())
      .filter((document) => !linkedDocumentIds.has(document.id))
      .map((document) => {
        let matchScore = 0;
        let matchReason = '';

        if (document.entityType === entry.referenceType) {
          matchScore += 60;
          matchReason = `entity type matches ${entry.referenceType}`;
        }

        if (referenceSuffix && document.documentNo.includes(referenceSuffix)) {
          matchScore += 25;
          matchReason = matchReason
            ? `${matchReason}; reference suffix aligns`
            : 'reference suffix aligns';
        }

        if (
          [entry.companyName, entry.referenceNo].some((value) => {
            const term = value.trim().toLowerCase();
            return term.length > 0 && document.title.toLowerCase().includes(term);
          })
        ) {
          matchScore += 15;
          matchReason = matchReason
            ? `${matchReason}; title context aligns`
            : 'title context aligns';
        }

        return {
          id: document.id,
          documentNo: document.documentNo,
          title: document.title,
          status: document.status,
          entityType: document.entityType,
          entityId: document.entityId,
          matchScore,
          matchReason,
        };
      })
      .filter((document) => document.matchScore > 0)
      .sort((left, right) => right.matchScore - left.matchScore)
      .slice(0, 3);
  }
}

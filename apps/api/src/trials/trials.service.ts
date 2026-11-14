import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  forwardRef,
  Inject,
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
import { InventoryService } from '../inventory/inventory.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import {
  cloneDefaultTrialCases,
  DEFAULT_TRIAL_CASES,
  type TrialCaseRecord,
} from './trials.seed';
import type {
  CreateTrialCaseRequest,
  ResolveTrialOutcomeRequest,
  SubmitTrialReportRequest,
  TrialCaseDetail,
  TrialCaseListItem,
  TrialCasesWorkspace,
  TrialCaseWorkspace,
  TrialItemRecord,
} from './trials.types';

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  open: ['awaiting_report', 'returned'],
  awaiting_report: ['successful', 'unsuccessful', 'inconclusive', 'returned'],
  successful: ['converted'],
  unsuccessful: ['returned'],
  inconclusive: ['returned'],
  converted: [],
  returned: [],
};

@Injectable()
export class TrialsService implements OnModuleInit {
  private trialCases = cloneDefaultTrialCases();
  private cachedTenantId: string | null = null;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    private readonly alertsService: AlertsService,
    private readonly inventoryService: InventoryService,
    @Inject(forwardRef(() => SalesOrdersService))
    private readonly salesOrdersService: SalesOrdersService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    await this.seedIfNeeded();
    this.trialCases = await this.loadFromPrisma();
    await this.raiseOverdueAlerts();
  }

  private async ensureCache(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const tid = this.tenantContext.getTenantId();
    if (tid !== this.cachedTenantId) {
      this.trialCases = await this.loadFromPrisma();
      this.cachedTenantId = tid;
    }
  }

  async listTrialCases(query?: string): Promise<TrialCaseListItem[]> {
    await this.ensureCache();
    const normalizedQuery = query?.trim().toLowerCase();

    return this.trialCases
      .filter(({ trialCase, items }) => {
        if (!normalizedQuery) {
          return true;
        }

        return [
          trialCase.caseNo,
          trialCase.clientCompanyName,
          trialCase.clientContactName ?? '',
          trialCase.responsibleUser,
          ...items.map((i) => i.productName),
        ]
          .join(' ')
          .toLowerCase()
          .includes(normalizedQuery);
      })
      .map(({ trialCase, items }) => this.toListItem(trialCase, items));
  }

  async getTrialCasesWorkspace(query?: string): Promise<TrialCasesWorkspace> {
    await this.ensureCache();
    const items = await this.listTrialCases(query);
    const now = new Date().toISOString();

    return {
      summary: {
        open: items.filter((i) => i.status === 'open').length,
        awaitingReport: items.filter((i) => i.status === 'awaiting_report').length,
        overdue: items.filter(
          (i) =>
            i.isOverdue &&
            (i.status === 'open' || i.status === 'awaiting_report'),
        ).length,
        total: items.length,
      },
      items,
    };
  }

  async getTrialCaseWorkspace(caseId: string): Promise<TrialCaseWorkspace> {
    await this.ensureCache();
    const record = this.getRecord(caseId);

    return {
      trialCase: record.trialCase,
      items: record.items,
      timeline: record.timeline,
    };
  }

  async createTrialCase(
    input: CreateTrialCaseRequest,
    actor: AuthUser,
  ): Promise<TrialCaseWorkspace> {
    const caseId = randomUUID();
    // Max-based per-tenant numbering (BUG-138) — array-length reused numbers
    // after deletes/restart and raced under concurrency.
    const casePrefix = `TRL-${new Date().getFullYear()}-`;
    let maxCase = 0;
    for (const t of this.trialCases) {
      if (!t.trialCase.caseNo.startsWith(casePrefix)) continue;
      const n = parseInt(t.trialCase.caseNo.slice(casePrefix.length), 10);
      if (Number.isFinite(n) && n > maxCase) maxCase = n;
    }
    const caseNo = `${casePrefix}${String(maxCase + 1).padStart(4, '0')}`;
    const now = new Date().toISOString();

    const items: TrialItemRecord[] = input.items.map((item, idx) => ({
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

    const trialCase: TrialCaseDetail = {
      id: caseId,
      caseNo,
      status: 'open',
      clientCompanyId: input.clientCompanyId,
      clientCompanyName: input.clientCompanyName,
      clientContactName: input.clientContactName ?? null,
      responsibleUser: input.responsibleUser,
      issuedAt: now,
      dueAt: input.dueAt ?? null,
      reportText: null,
      reportSubmittedAt: null,
      outcomeNote: null,
      convertedToOrderId: null,
      convertedToOrderNo: null,
      notes: input.notes ?? null,
      isOverdue: false,
      nextAction: 'Tools issued. Await customer report or follow up on due date.',
    };

    const record: TrialCaseRecord = {
      trialCase,
      items,
      timeline: [
        {
          at: now,
          label: `Trial case created. ${items.length} item(s) issued to ${input.clientCompanyName}.`,
          actor: actor.displayName,
        },
      ],
    };

    this.trialCases.unshift(record);

    // Post trial_out inventory movements for each item
    for (const item of items) {
      if (item.productId) {
        await this.inventoryService.createTrialMovement({
          caseId,
          caseNo,
          productId: item.productId,
          productName: item.productName,
          quantity: item.quantity,
          uomCode: item.uomCode,
          eventType: 'trial_out',
          actorName: actor.displayName,
        });
      }
    }

    await this.persistTrialCase(record);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'trial_case.created',
      entityType: 'trial_case',
      entityId: caseId,
      entityLabel: caseNo,
      detail: {
        clientCompanyName: input.clientCompanyName,
        itemsCount: items.length,
        dueAt: input.dueAt ?? null,
      },
    });

    return this.getTrialCaseWorkspace(caseId);
  }

  async submitReport(
    caseId: string,
    input: SubmitTrialReportRequest,
    actor: AuthUser,
  ): Promise<TrialCaseWorkspace> {
    const record = this.getRecord(caseId);
    this.assertTransition(record.trialCase.status, 'awaiting_report');

    const now = new Date().toISOString();
    record.trialCase.status = 'awaiting_report';
    record.trialCase.reportText = input.reportText.trim();
    record.trialCase.reportSubmittedAt = now;
    record.trialCase.nextAction =
      'Report received. Resolve outcome: successful, unsuccessful, or inconclusive.';

    record.timeline.unshift({
      at: now,
      label: 'Trial report submitted.',
      actor: actor.displayName,
    });

    await this.persistTrialCase(record);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'trial_case.report_submitted',
      entityType: 'trial_case',
      entityId: caseId,
      entityLabel: record.trialCase.caseNo,
      detail: {},
    });

    return this.getTrialCaseWorkspace(caseId);
  }

  async resolveOutcome(
    caseId: string,
    input: ResolveTrialOutcomeRequest,
    actor: AuthUser,
  ): Promise<TrialCaseWorkspace> {
    const record = this.getRecord(caseId);
    this.assertTransition(record.trialCase.status, input.outcome);

    const now = new Date().toISOString();
    record.trialCase.status = input.outcome;
    record.trialCase.outcomeNote = input.outcomeNote ?? null;
    record.trialCase.nextAction = this.nextActionForOutcome(input.outcome);

    record.timeline.unshift({
      at: now,
      label: `Outcome resolved: ${input.outcome}.${input.outcomeNote ? ` Note: ${input.outcomeNote}` : ''}`,
      actor: actor.displayName,
    });

    await this.persistTrialCase(record);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'trial_case.outcome_resolved',
      entityType: 'trial_case',
      entityId: caseId,
      entityLabel: record.trialCase.caseNo,
      detail: { outcome: input.outcome, outcomeNote: input.outcomeNote ?? null },
    });

    return this.getTrialCaseWorkspace(caseId);
  }

  async convertToSale(
    caseId: string,
    actor: AuthUser,
  ): Promise<TrialCaseWorkspace> {
    const record = this.getRecord(caseId);
    this.assertTransition(record.trialCase.status, 'converted');

    const now = new Date().toISOString();
    const orderId = randomUUID();
    let orderNo = `SO-TRL-${String(Date.now()).slice(-6)}`;

    const totalAmount = record.items
      .reduce((sum, item) => {
        const price = parseFloat(item.unitPrice ?? '0');
        return sum + price * item.quantity;
      }, 0)
      .toFixed(2);

    const currencyCode =
      record.items.find((i) => i.currencyCode)?.currencyCode ?? 'USD';

    // Build the sales order record (pure — not yet persisted or cached).
    const orderRecord = this.salesOrdersService.buildTrialOrderRecord({
      orderId,
      orderNo,
      caseNo: record.trialCase.caseNo,
      caseId,
      clientCompanyName: record.trialCase.clientCompanyName,
      responsibleUser: record.trialCase.responsibleUser,
      currencyCode,
      totalAmount,
      lines: record.items.map((item) => ({
        id: randomUUID(),
        requestedText: item.productName,
        productName: item.productName,
        quantity: item.quantity,
        uom: item.uomCode,
        unitPrice: item.unitPrice ?? '0',
        lineTotal: (parseFloat(item.unitPrice ?? '0') * item.quantity).toFixed(2),
        reservedQty: 0,
        procuredQty: 0,
        deliveredQty: 0,
        shippedQty: 0,
        backOrderQty: 0,
        openQty: item.quantity,
      })),
      actorDisplayName: actor.displayName,
    });

    // BUG-168: persist the new sales order AND the trial-case conversion in ONE
    // transaction (both services share the same PrismaService client), so a
    // failure of the second write rolls back the first — no orphaned sales order
    // and no best-effort compensation needed. The trial-case mutation is applied
    // to a CLONE for serialization so the live cached record is untouched until
    // the tx commits; caches are mutated only AFTER commit. When the DB is
    // disabled (unit tests) the tx is skipped and caches update directly.
    const buildConvertedCase = (nextOrderNo: string): TrialCaseRecord => ({
      ...record,
      trialCase: {
        ...record.trialCase,
        status: 'converted',
        convertedToOrderId: orderId,
        convertedToOrderNo: nextOrderNo,
        nextAction: `Converted to sales order ${nextOrderNo}. Process order fulfillment.`,
      },
      timeline: [
        {
          at: now,
          label: `Trial converted to sale. Sales order ${nextOrderNo} created.`,
          actor: actor.displayName,
        },
        ...record.timeline,
      ],
    });
    let convertedCase = buildConvertedCase(orderNo);

    if (this.prismaService.connectionEnabled) {
      await this.prismaService.$transaction(async (tx) => {
        orderNo = await this.salesOrdersService.allocateSalesOrderNoTx(tx);
        orderRecord.order.orderNo = orderNo;
        convertedCase = buildConvertedCase(orderNo);
        await this.salesOrdersService.writeSalesOrderTx(tx, orderRecord);
        await this.writeTrialCaseWith(tx, convertedCase);
      });
    }

    // Post-commit: mutate both caches (the order and the live trial-case record).
    await this.salesOrdersService.addTrialOrderToCache(orderRecord);
    record.trialCase.status = 'converted';
    record.trialCase.convertedToOrderId = orderId;
    record.trialCase.convertedToOrderNo = orderNo;
    record.trialCase.nextAction = `Converted to sales order ${orderNo}. Process order fulfillment.`;
    record.timeline.unshift({
      at: now,
      label: `Trial converted to sale. Sales order ${orderNo} created.`,
      actor: actor.displayName,
    });

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'trial_case.converted_to_sale',
      entityType: 'trial_case',
      entityId: caseId,
      entityLabel: record.trialCase.caseNo,
      detail: { orderId, orderNo },
    });

    return this.getTrialCaseWorkspace(caseId);
  }

  async returnFromTrial(
    caseId: string,
    actor: AuthUser,
  ): Promise<TrialCaseWorkspace> {
    const record = this.getRecord(caseId);
    this.assertTransition(record.trialCase.status, 'returned');

    const now = new Date().toISOString();
    record.trialCase.status = 'returned';
    record.trialCase.nextAction = 'Tools returned. Case closed.';

    record.timeline.unshift({
      at: now,
      label: 'Trial tools returned. Case closed.',
      actor: actor.displayName,
    });

    // Post trial_return inventory movements
    for (const item of record.items) {
      if (item.productId) {
        await this.inventoryService.createTrialMovement({
          caseId,
          caseNo: record.trialCase.caseNo,
          productId: item.productId,
          productName: item.productName,
          quantity: item.quantity,
          uomCode: item.uomCode,
          eventType: 'trial_return',
          actorName: actor.displayName,
        });
      }
    }

    await this.persistTrialCase(record);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'trial_case.returned',
      entityType: 'trial_case',
      entityId: caseId,
      entityLabel: record.trialCase.caseNo,
      detail: {},
    });

    return this.getTrialCaseWorkspace(caseId);
  }

  private toListItem(
    trialCase: TrialCaseDetail,
    items: TrialItemRecord[],
  ): TrialCaseListItem {
    return {
      id: trialCase.id,
      caseNo: trialCase.caseNo,
      status: trialCase.status,
      clientCompanyId: trialCase.clientCompanyId,
      clientCompanyName: trialCase.clientCompanyName,
      clientContactName: trialCase.clientContactName,
      responsibleUser: trialCase.responsibleUser,
      issuedAt: trialCase.issuedAt,
      dueAt: trialCase.dueAt,
      itemsCount: items.length,
      isOverdue: trialCase.isOverdue,
    };
  }

  private assertTransition(currentStatus: string, targetStatus: string): void {
    const allowed = ALLOWED_TRANSITIONS[currentStatus] ?? [];

    if (!allowed.includes(targetStatus)) {
      throw new BadRequestException(
        `Transition from '${currentStatus}' to '${targetStatus}' is not allowed`,
      );
    }
  }

  private nextActionForOutcome(outcome: string): string {
    if (outcome === 'successful') {
      return 'Outcome successful. Convert to sale or close with notes.';
    }

    if (outcome === 'unsuccessful') {
      return 'Outcome unsuccessful. Arrange tool return and close case.';
    }

    return 'Outcome inconclusive. Extend trial or arrange return.';
  }

  private getRecord(caseId: string): TrialCaseRecord {
    const record = this.trialCases.find((r) => r.trialCase.id === caseId);

    if (!record) {
      throw new NotFoundException('Trial case not found');
    }

    return record;
  }

  private isOverdue(trialCase: TrialCaseDetail): boolean {
    if (!trialCase.dueAt) {
      return false;
    }

    const active = trialCase.status === 'open' || trialCase.status === 'awaiting_report';

    return active && new Date(trialCase.dueAt) < new Date();
  }

  private async raiseOverdueAlerts(): Promise<void> {
    const overdueCases = this.trialCases.filter(({ trialCase }) =>
      this.isOverdue(trialCase),
    );

    for (const { trialCase } of overdueCases) {
      trialCase.isOverdue = true;
      await this.alertsService.createAlert({
        severity: 'attention',
        category: 'trial_overdue',
        title: `Trial overdue: ${trialCase.caseNo}`,
        detail: `Client: ${trialCase.clientCompanyName}. Report or return not received by due date.`,
        dueAt: trialCase.dueAt ?? undefined,
        entityType: 'trial_case',
        entityId: trialCase.id,
        entityLabel: trialCase.caseNo,
      });
    }
  }

  async seedIfNeeded(force = false): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();
    const existingCount = await this.prismaService.trialCase.count({
      where: { tenantId },
    });

    if (!force && process.env.DATABASE_BASELINE_SEED !== 'force' && (existingCount > 0 || process.env.DATABASE_BASELINE_SEED === 'false')) {
      return;
    }

    const seedIds = DEFAULT_TRIAL_CASES.map((entry) => entry.trialCase.id);
    const existingSeedRows = await this.prismaService.trialCase.findMany({
      where: { id: { in: seedIds } },
      select: { id: true, tenantId: true },
    });
    const foreignSeedRows = existingSeedRows.filter(
      (row) => row.tenantId !== tenantId,
    );
    if (foreignSeedRows.length > 0) {
      throw new Error(
        `Baseline trial seed refused: fixed seed IDs are owned by another tenant: ${foreignSeedRows
          .map((row) => `${row.id} (${row.tenantId})`)
          .join(', ')}`,
      );
    }

    for (const entry of DEFAULT_TRIAL_CASES) {
      const itemWrites = entry.items.map((item) => ({
        id: item.id,
        lineNo: item.lineNo,
        productId: item.productId,
        productName: item.productName,
        quantity: item.quantity,
        uomCode: item.uomCode,
        unitPrice: item.unitPrice ? parseFloat(item.unitPrice) : null,
        currencyCode: item.currencyCode,
        notes: item.notes,
      }));
      const trialWrite = {
        caseNo: entry.trialCase.caseNo,
        status: entry.trialCase.status,
        clientCompanyId: entry.trialCase.clientCompanyId,
        clientCompanyName: entry.trialCase.clientCompanyName,
        clientContactName: entry.trialCase.clientContactName,
        responsibleUser: entry.trialCase.responsibleUser,
        issuedAt: new Date(entry.trialCase.issuedAt),
        dueAt: entry.trialCase.dueAt ? new Date(entry.trialCase.dueAt) : null,
        reportText: entry.trialCase.reportText,
        reportSubmittedAt: entry.trialCase.reportSubmittedAt
          ? new Date(entry.trialCase.reportSubmittedAt)
          : null,
        outcomeNote: entry.trialCase.outcomeNote,
        convertedToOrderId: entry.trialCase.convertedToOrderId,
        convertedToOrderNo: entry.trialCase.convertedToOrderNo,
        notes: entry.trialCase.notes,
        timelineJson: entry.timeline as Prisma.InputJsonValue,
      };
      await this.prismaService.trialCase.upsert({
        where: { id: entry.trialCase.id },
        update: {
          ...trialWrite,
          items: {
            upsert: itemWrites.map(({ id, ...item }) => ({
              where: { id },
              update: item,
              create: { id, ...item },
            })),
          },
        },
        create: {
          id: entry.trialCase.id,
          tenantId,
          ...trialWrite,
          items: {
            create: itemWrites,
          },
        },
      });
    }
  }

  async clearSeedData(): Promise<void> {
    const ids = DEFAULT_TRIAL_CASES.map((e) => e.trialCase.id);
    await this.prismaService.trialCase.deleteMany({ where: { id: { in: ids } } });
    this.trialCases = await this.loadFromPrisma();
  }

  private async loadFromPrisma(): Promise<TrialCaseRecord[]> {
    const cases = await this.prismaService.trialCase.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      include: { items: { orderBy: { lineNo: 'asc' } } },
      orderBy: { createdAt: 'desc' },
    });

    return cases.map((entry) => {
      const trialCase: TrialCaseDetail = {
        id: entry.id,
        caseNo: entry.caseNo,
        status: entry.status as TrialCaseDetail['status'],
        clientCompanyId: entry.clientCompanyId,
        clientCompanyName: entry.clientCompanyName,
        clientContactName: entry.clientContactName,
        responsibleUser: entry.responsibleUser,
        issuedAt: entry.issuedAt.toISOString(),
        dueAt: entry.dueAt?.toISOString() ?? null,
        reportText: entry.reportText,
        reportSubmittedAt: entry.reportSubmittedAt?.toISOString() ?? null,
        outcomeNote: entry.outcomeNote,
        convertedToOrderId: entry.convertedToOrderId,
        convertedToOrderNo: entry.convertedToOrderNo,
        notes: entry.notes,
        isOverdue: false,
        nextAction: '',
      };

      trialCase.isOverdue = this.isOverdue(trialCase);
      trialCase.nextAction = this.deriveNextAction(trialCase);

      const items: TrialItemRecord[] = entry.items.map((item) => ({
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
        trialCase,
        items,
        timeline: (entry.timelineJson as Array<{ at: string; label: string; actor: string }>) ?? [],
      };
    });
  }

  private deriveNextAction(trialCase: TrialCaseDetail): string {
    if (trialCase.isOverdue) {
      return 'Report overdue. Contact client immediately to collect feedback or arrange return.';
    }

    switch (trialCase.status) {
      case 'open':
        return 'Await customer report on due date.';
      case 'awaiting_report':
        return 'Report received. Resolve outcome: successful, unsuccessful, or inconclusive.';
      case 'successful':
        return 'Outcome successful. Convert to sale or close with notes.';
      case 'unsuccessful':
        return 'Outcome unsuccessful. Arrange tool return and close case.';
      case 'inconclusive':
        return 'Outcome inconclusive. Extend trial or arrange return.';
      case 'converted':
        return `Converted to sales order ${trialCase.convertedToOrderNo ?? ''}. Process fulfillment.`;
      case 'returned':
        return 'Case closed. Tools returned.';
      default:
        return '';
    }
  }

  private async persistTrialCase(record: TrialCaseRecord): Promise<void> {
    await this.writeTrialCaseWith(this.prismaService, record);
  }

  // BUG-168: client-injectable core write. Accepts the root PrismaService or an
  // interactive-transaction client so the trial-case mutation can commit in the
  // SAME transaction as the sales order it spawns (convertToSale).
  private async writeTrialCaseWith(
    client: Prisma.TransactionClient,
    record: TrialCaseRecord,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled) {
      return;
    }

    await client.trialCase.upsert({
      where: { id: record.trialCase.id },
      update: {
        status: record.trialCase.status,
        reportText: record.trialCase.reportText,
        reportSubmittedAt: record.trialCase.reportSubmittedAt
          ? new Date(record.trialCase.reportSubmittedAt)
          : null,
        outcomeNote: record.trialCase.outcomeNote,
        convertedToOrderId: record.trialCase.convertedToOrderId,
        convertedToOrderNo: record.trialCase.convertedToOrderNo,
        timelineJson: record.timeline as Prisma.InputJsonValue,
      },
      create: {
        id: record.trialCase.id,
        tenantId: this.tenantContext.getTenantId(),
        caseNo: record.trialCase.caseNo,
        status: record.trialCase.status,
        clientCompanyId: record.trialCase.clientCompanyId,
        clientCompanyName: record.trialCase.clientCompanyName,
        clientContactName: record.trialCase.clientContactName,
        responsibleUser: record.trialCase.responsibleUser,
        issuedAt: new Date(record.trialCase.issuedAt),
        dueAt: record.trialCase.dueAt ? new Date(record.trialCase.dueAt) : null,
        reportText: record.trialCase.reportText,
        reportSubmittedAt: record.trialCase.reportSubmittedAt
          ? new Date(record.trialCase.reportSubmittedAt)
          : null,
        outcomeNote: record.trialCase.outcomeNote,
        convertedToOrderId: record.trialCase.convertedToOrderId,
        convertedToOrderNo: record.trialCase.convertedToOrderNo,
        notes: record.trialCase.notes,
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
  }
}

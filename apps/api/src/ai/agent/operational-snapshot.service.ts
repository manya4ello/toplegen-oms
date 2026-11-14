import { Injectable, Logger } from '@nestjs/common';
import { AlertsService } from '../../alerts/alerts.service';
import { BalancesService } from '../../balances/balances.service';
import { CompaniesService } from '../../companies/companies.service';
import { LogisticsService } from '../../logistics/logistics.service';
import { PricingService } from '../../pricing/pricing.service';
import { ProductsService } from '../../products/products.service';
import { QuotationsService } from '../../quotations/quotations.service';
import { RfqsService } from '../../rfqs/rfqs.service';
import { TasksService } from '../../tasks/tasks.service';
import type { AuthUser } from '../../auth/auth.types';
import type { AgentInvokeRequest, OperationalSnapshot, SkillId } from './agent.types';

@Injectable()
export class OperationalSnapshotService {
  private readonly logger = new Logger(OperationalSnapshotService.name);

  constructor(
    private readonly rfqsService: RfqsService,
    private readonly quotationsService: QuotationsService,
    private readonly logisticsService: LogisticsService,
    private readonly companiesService: CompaniesService,
    private readonly productsService: ProductsService,
    private readonly pricingService: PricingService,
    private readonly tasksService: TasksService,
    private readonly alertsService: AlertsService,
    private readonly balancesService: BalancesService,
  ) {}

  async buildForSkill(
    skillId: SkillId,
    input: AgentInvokeRequest,
    user: AuthUser,
  ): Promise<OperationalSnapshot> {
    const snapshot: OperationalSnapshot = {
      tenantId: user.tenantId ?? 'unknown',
      userId: user.id,
      userLogin: user.login,
      userPermissions: user.permissions,
    };

    try {
      switch (skillId) {
        case 'ask_anything':
          // Free-form Q&A — light snapshot; the agent will call searchWiki /
          // lookupCompany / getRfqLines etc. on demand based on the question.
          // Seeding a small set of companies helps the LLM recognize mentions.
          await this.addCompaniesIfAllowed(user, snapshot, input.userMessage);
          break;

        case 'email_to_rfq':
          await this.addCompaniesIfAllowed(user, snapshot, input.emailThreadText);
          break;

        case 'daily_digest':
          await this.addMyTasksIfAllowed(user, snapshot);
          await this.addOpenRfqsIfAllowed(user, snapshot);
          await this.addOpenAlertsIfAllowed(user, snapshot);
          await this.addPendingApprovalsIfAllowed(user, snapshot);
          break;

        case 'receivables_digest':
          snapshot.receivables = await this.getReceivables(user);
          break;

        case 'quotation_draft':
          if (input.rfqId && user.permissions.includes('rfq.read')) {
            try {
              const ws = await this.rfqsService.getRfqWorkspace(input.rfqId);
              snapshot.rfqDetail = {
                id: ws.rfq.id,
                rfqNo: ws.rfq.rfqNo,
                company: ws.rfq.requesterCompanyName,
                lines: ws.lines.map((l) => ({
                  productName: l.productName ?? l.requestedText ?? 'Unknown',
                  qty: l.quantity,
                  uom: l.uom,
                  targetPrice: l.targetPrice ? parseFloat(l.targetPrice) : undefined,
                })),
              };
            } catch (e) {
              this.logger.warn(`Failed to load RFQ ${input.rfqId}: ${e}`);
            }
          }
          if (user.permissions.includes('pricing.manage')) {
            try {
              const rules = await this.pricingService.getRulesWorkspace();
              snapshot.pricingRules = rules.rules.slice(0, 5).map((r) => ({
                id: r.id,
                name: r.name,
                ruleType: r.ruleType,
                ruleValue: r.ruleValue,
                notes: r.notes ?? undefined,
              }));
            } catch (e) {
              this.logger.warn(`Failed to load pricing rules: ${e}`);
            }
          }
          break;

        case 'claim_intake':
          // Snapshot provides context — actual extraction is done by LLM tools
          if (user.permissions.includes('companies.read')) {
            await this.addCompaniesIfAllowed(user, snapshot, input.emailThreadText);
          }
          break;

        case 'shipment_summary':
          await this.addShipmentIfAllowed(user, snapshot, input);
          break;
      }
    } catch (e) {
      this.logger.error(`Snapshot build error for skill ${skillId}: ${e}`);
    }

    return snapshot;
  }

  private async addMyTasksIfAllowed(user: AuthUser, snapshot: OperationalSnapshot): Promise<void> {
    try {
      const workspace = await this.tasksService.getMyTasks(user.id);
      snapshot.myTasks = workspace.items
        .filter((t) => t.assigneeId === user.id)
        .slice(0, 20)
        .map((t) => ({
          id: t.id,
          title: t.title,
          dueDate: t.dueDate ?? undefined,
          priority: t.priority ?? undefined,
          status: t.status,
          nextAction: t.nextAction ?? undefined,
          exceptionReason: t.exceptionReason ?? undefined,
          sourceType: t.sourceType,
          sourceId: t.sourceId ?? undefined,
          sourceLabel: t.sourceLabel ?? undefined,
          processKey: t.processKey ?? undefined,
          isException: t.isException,
          waitingReason: t.waitingReason ?? undefined,
        }));
    } catch (e) {
      this.logger.warn(`Failed to load tasks for ${user.login}: ${e}`);
    }
  }

  private async addOpenRfqsIfAllowed(user: AuthUser, snapshot: OperationalSnapshot): Promise<void> {
    if (!user.permissions.includes('rfq.read')) return;
    try {
      const rfqs = await this.rfqsService.listRfqs(undefined, 'open');
      snapshot.openRfqs = rfqs
        .filter((r) => !r.responsibleUser || r.responsibleUser === user.login)
        .slice(0, 10)
        .map((r) => ({
          id: r.id,
          rfqNo: r.rfqNo,
          status: r.status,
          company: r.requesterCompanyName ?? '',
          createdAt: r.receivedAt,
        }));
    } catch (e) {
      this.logger.warn(`Failed to load RFQs: ${e}`);
    }
  }

  private async addOpenAlertsIfAllowed(user: AuthUser, snapshot: OperationalSnapshot): Promise<void> {
    if (!user.permissions.includes('dashboard.read')) return;
    try {
      const workspace = await this.alertsService.getAlertsWorkspace();
      snapshot.openAlerts = workspace.items
        .filter((a) => a.status === 'open')
        .slice(0, 10)
        .map((a) => ({
          id: a.id,
          title: a.title,
          severity: a.severity,
          createdAt: a.dueAt ?? undefined,
        }));
    } catch (e) {
      this.logger.warn(`Failed to load alerts: ${e}`);
    }
  }

  private async addPendingApprovalsIfAllowed(user: AuthUser, snapshot: OperationalSnapshot): Promise<void> {
    if (!user.permissions.includes('quotation.read')) return;
    try {
      const quotations = await this.quotationsService.listQuotations(undefined, undefined, 'pending_approval');
      const pendingItems = quotations.slice(0, 5).map((q) => ({
        id: q.id,
        rfqNo: q.linkedRfqNo ?? q.quotationNo,
        status: q.status,
        company: q.requesterCompanyName ?? '',
        createdAt: q.validUntil, // best available date field on list item
      }));
      if (!snapshot.openAlerts) snapshot.openAlerts = [];
      // Append as advisory items
      snapshot.openAlerts = [
        ...snapshot.openAlerts,
        ...pendingItems.map((q) => ({
          id: q.id,
          title: `Quotation ${q.rfqNo} pending approval`,
          severity: 'medium' as const,
          createdAt: q.createdAt,
        })),
      ];
    } catch (e) {
      this.logger.warn(`Failed to load pending approvals: ${e}`);
    }
  }

  private async addCompaniesIfAllowed(
    user: AuthUser,
    snapshot: OperationalSnapshot,
    searchHint?: string,
  ): Promise<void> {
    if (!user.permissions.includes('companies.read')) return;
    try {
      // Use search hint from email text if available for better matching
      const companies = searchHint
        ? await this.companiesService.listCompanies(searchHint.slice(0, 50))
        : await this.companiesService.listCompanies();
      snapshot.matchedCompanies = companies.slice(0, 15).map((c) => ({
        id: c.id,
        displayName: c.displayName,
        legalName: c.legalName ?? '',
      }));
    } catch (e) {
      this.logger.warn(`Failed to load companies: ${e}`);
    }
  }

  private async addShipmentIfAllowed(
    user: AuthUser,
    snapshot: OperationalSnapshot,
    input: AgentInvokeRequest,
  ): Promise<void> {
    if (!user.permissions.includes('shipment.read')) return;
    try {
      const resolveShipment = (ws: Awaited<ReturnType<LogisticsService['getShipmentWorkspace']>>) => ({
        id: ws.shipment.id,
        shipmentNo: ws.shipment.shipmentNo,
        status: ws.shipment.status,
        company: ws.linkedPurchaseOrder?.supplierCompanyName
          ?? ws.linkedSalesOrder?.customerCompanyName
          ?? 'Unknown',
        route: ws.shipment.routeLabel,
        eta: ws.shipment.etaDate ?? undefined,
        loads: (ws.loads ?? []).map((l) => ({ id: l.id, status: l.status })),
      });

      if (input.shipmentId) {
        const ws = await this.logisticsService.getShipmentWorkspace(input.shipmentId);
        snapshot.shipmentDetail = resolveShipment(ws);
      } else if (input.companyName) {
        const shipments = await this.logisticsService.listShipments(input.companyName);
        const recent = shipments[0];
        if (recent) {
          const ws = await this.logisticsService.getShipmentWorkspace(recent.id);
          snapshot.shipmentDetail = resolveShipment(ws);
        }
      }
    } catch (e) {
      this.logger.warn(`Failed to load shipment: ${e}`);
    }
  }

  // Called by agent tools at runtime (not pre-built snapshot)
  async lookupCompanies(query: string, user: AuthUser): Promise<Array<{ id: string; displayName: string; legalName: string }>> {
    if (!user.permissions.includes('companies.read')) return [];
    return (await this.companiesService
      .listCompanies(query))
      .slice(0, 5)
      .map((c) => ({ id: c.id, displayName: c.displayName, legalName: c.legalName ?? '' }));
  }

  async findProducts(query: string, user: AuthUser): Promise<Array<{ id: string; name: string; sku?: string }>> {
    if (!user.permissions.includes('products.read')) return [];
    return (await this.productsService
      .listProducts(query))
      .slice(0, 5)
      .map((p) => ({ id: p.id, name: p.defaultName, sku: p.internalCode ?? undefined }));
  }

  async getRfqLines(rfqId: string, user: AuthUser) {
    if (!user.permissions.includes('rfq.read')) return [];
    try {
      const ws = await this.rfqsService.getRfqWorkspace(rfqId);
      return ws.lines.map((l) => ({
        productName: l.productName ?? l.requestedText ?? 'Unknown',
        qty: l.quantity,
        uom: l.uom,
        targetPrice: l.targetPrice ? parseFloat(l.targetPrice) : undefined,
      }));
    } catch {
      return [];
    }
  }

  async getPricingRules(user: AuthUser) {
    if (!user.permissions.includes('pricing.manage')) return [];
    try {
      const ws = await this.pricingService.getRulesWorkspace();
      return ws.rules.map((r) => ({
        id: r.id,
        name: r.name,
        ruleType: r.ruleType,
        ruleValue: r.ruleValue,
        notes: r.notes ?? undefined,
      }));
    } catch {
      return [];
    }
  }

  async getReceivables(user: AuthUser): Promise<NonNullable<OperationalSnapshot['receivables']>> {
    if (!user.permissions.includes('balances.read')) {
      return {
        totalsByCurrency: [],
        overdueCount: 0,
        itemsWithFollowUp: 0,
        criticalFollowUps: 0,
        sourceEntryCount: 0,
        sourceEntryLimit: 100,
        truncated: false,
        entries: [],
      };
    }
    const workspace = await this.balancesService.getBalancesWorkspace({
      limit: 100,
      offset: 0,
    });
    const receivables = workspace.receivables.filter(
      (entry) => entry.status !== 'settled',
    );
    return {
      totalsByCurrency: workspace.summary.arByCurrency.map((line) => ({
        currency: line.currency,
        openAmount: line.native,
      })),
      overdueCount: receivables.filter((entry) => entry.status === 'overdue').length,
      itemsWithFollowUp: receivables.filter((entry) => entry.nextFollowUpAt).length,
      criticalFollowUps: receivables.filter(
        (entry) => entry.followUpPriority === 'critical',
      ).length,
      sourceEntryCount: receivables.length,
      sourceEntryLimit: 100,
      truncated: workspace.receivables.length === 100,
      entries: receivables
        .sort((left, right) => {
          const priority = { critical: 0, attention: 1, normal: 2 } as const;
          const leftRank = (left.status === 'overdue' ? 0 : 3)
            + priority[left.followUpPriority ?? 'normal'];
          const rightRank = (right.status === 'overdue' ? 0 : 3)
            + priority[right.followUpPriority ?? 'normal'];
          return leftRank - rightRank || left.dueDate.localeCompare(right.dueDate);
        })
        .slice(0, 20)
        .map((entry) => ({
          id: entry.id,
          companyName: entry.companyName,
          referenceNo: entry.referenceNo,
          currencyCode: entry.currencyCode,
          openAmount: entry.openAmount ?? entry.amount,
          dueDate: entry.dueDate,
          status: entry.status,
          followUpPriority: entry.followUpPriority ?? undefined,
          nextFollowUpAt: entry.nextFollowUpAt ?? undefined,
          reconciliationState: entry.reconciliationState,
        })),
    };
  }
}

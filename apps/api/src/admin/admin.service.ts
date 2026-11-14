import { Injectable } from '@nestjs/common';
import { AlertsService } from '../alerts/alerts.service';
import { BalancesService } from '../balances/balances.service';
import { ClaimsService } from '../claims/claims.service';
import { TenantContextService } from '../common/tenant-context.service';
import { CompaniesService } from '../companies/companies.service';
import { DEFAULT_COMPANIES } from '../companies/companies.seed';
import { PrismaService } from '../database/prisma.service';
import { DocumentsService } from '../documents/documents.service';
import { InboxService } from '../inbox/inbox.service';
import { InventoryService } from '../inventory/inventory.service';
import { LogisticsService } from '../logistics/logistics.service';
import { ProcurementService } from '../procurement/procurement.service';
import { ProductsService } from '../products/products.service';
import { QuotationsService } from '../quotations/quotations.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { TrialsService } from '../trials/trials.service';

@Injectable()
export class AdminService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly companiesService: CompaniesService,
    private readonly productsService: ProductsService,
    private readonly rfqsService: RfqsService,
    private readonly quotationsService: QuotationsService,
    private readonly salesOrdersService: SalesOrdersService,
    private readonly procurementService: ProcurementService,
    private readonly logisticsService: LogisticsService,
    private readonly inboxService: InboxService,
    private readonly alertsService: AlertsService,
    private readonly balancesService: BalancesService,
    private readonly trialsService: TrialsService,
    private readonly claimsService: ClaimsService,
    private readonly documentsService: DocumentsService,
    private readonly inventoryService: InventoryService,
  ) {}

  async getDemoStatus(): Promise<{ hasDemoData: boolean; hasRealData: boolean }> {
    const tenantId = this.tenantContext.getTenantId();
    const demoCompanyIds = DEFAULT_COMPANIES.map((e) => e.company.id);

    const [demoCount, totalCompanies, totalRfqs, totalOrders] = await Promise.all([
      this.prismaService.crmCompany.count({ where: { tenantId, id: { in: demoCompanyIds } } }),
      this.prismaService.crmCompany.count({ where: { tenantId } }),
      this.prismaService.salesRfq.count({ where: { tenantId } }),
      this.prismaService.salesOrder.count({ where: { tenantId } }),
    ]);

    const hasDemoData = demoCount > 0;
    // "real data" = has companies or transactions beyond the demo set
    const hasRealData = totalCompanies > demoCount || totalRfqs > 0 || totalOrders > 0;

    return { hasDemoData, hasRealData };
  }

  async loadDemoData(): Promise<{ seeded: string[] }> {
    const services: Array<{ name: string; service: { seedIfNeeded: (force: boolean) => Promise<void> } }> = [
      { name: 'companies', service: this.companiesService },
      { name: 'products', service: this.productsService },
      { name: 'rfqs', service: this.rfqsService },
      { name: 'quotations', service: this.quotationsService },
      { name: 'sales-orders', service: this.salesOrdersService },
      { name: 'procurement', service: this.procurementService },
      { name: 'logistics', service: this.logisticsService },
      { name: 'inbox', service: this.inboxService },
      { name: 'alerts', service: this.alertsService },
      { name: 'balances', service: this.balancesService },
      { name: 'trials', service: this.trialsService },
      { name: 'claims', service: this.claimsService },
      { name: 'documents', service: this.documentsService },
      { name: 'inventory', service: this.inventoryService },
    ];

    const seeded: string[] = [];
    for (const { name, service } of services) {
      await service.seedIfNeeded(true);
      seeded.push(name);
    }

    return { seeded };
  }

  async clearDemoData(): Promise<{ cleared: string[] }> {
    // Delete in dependency order (children before parents)
    await this.documentsService.clearSeedData();
    await this.inventoryService.clearSeedData();
    await this.balancesService.clearSeedData();
    await this.alertsService.clearSeedData();
    await this.procurementService.clearSeedData();
    await this.logisticsService.clearSeedData();
    await this.inboxService.clearSeedData();
    await this.salesOrdersService.clearSeedData();
    await this.quotationsService.clearSeedData();
    await this.rfqsService.clearSeedData();
    await this.claimsService.clearSeedData();
    await this.trialsService.clearSeedData();
    await this.productsService.clearSeedData();
    await this.companiesService.clearSeedData();

    return {
      cleared: [
        'documents', 'inventory', 'balances', 'alerts', 'procurement',
        'logistics', 'inbox', 'sales-orders', 'quotations', 'rfqs',
        'claims', 'trials', 'products', 'companies',
      ],
    };
  }
}

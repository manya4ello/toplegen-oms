import { Module } from '@nestjs/common';
import { AlertsModule } from '../alerts/alerts.module';
import { AuthModule } from '../auth/auth.module';
import { InternalAuthModule } from '../internal-auth/internal-auth.module';
import { BalancesModule } from '../balances/balances.module';
import { ClaimsModule } from '../claims/claims.module';
import { CommonModule } from '../common/common.module';
import { CompaniesModule } from '../companies/companies.module';
import { DatabaseModule } from '../database/database.module';
import { DocumentsModule } from '../documents/documents.module';
import { InboxModule } from '../inbox/inbox.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LogisticsModule } from '../logistics/logistics.module';
import { ProcurementModule } from '../procurement/procurement.module';
import { ProductsModule } from '../products/products.module';
import { QuotationsModule } from '../quotations/quotations.module';
import { RfqsModule } from '../rfqs/rfqs.module';
import { SalesOrdersModule } from '../sales-orders/sales-orders.module';
import { TenantsModule } from '../tenants/tenants.module';
import { TrialsModule } from '../trials/trials.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AdminStatsService } from './admin-stats.service';
import { AdminDashboardService } from './admin-dashboard.service';
import { AdminSearchService } from './admin-search.service';
import { PlatformSettingsService } from './platform-settings.service';

@Module({
  imports: [
    AuthModule,
    InternalAuthModule,
    CommonModule,
    DatabaseModule,
    CompaniesModule,
    ProductsModule,
    RfqsModule,
    QuotationsModule,
    SalesOrdersModule,
    ProcurementModule,
    LogisticsModule,
    InboxModule,
    AlertsModule,
    BalancesModule,
    TenantsModule,
    TrialsModule,
    ClaimsModule,
    DocumentsModule,
    InventoryModule,
  ],
  controllers: [AdminController],
  providers: [
    AdminService,
    AdminStatsService,
    AdminDashboardService,
    AdminSearchService,
    PlatformSettingsService,
  ],
  exports: [PlatformSettingsService],
})
export class AdminModule {}

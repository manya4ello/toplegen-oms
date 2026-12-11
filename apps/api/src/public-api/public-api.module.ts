import { PublicSupplierResponseController } from './public-supplier-response.controller';
import { ReferencesModule } from '../references/references.module';
import { PublicReferenceDataController } from './public-reference-data.controller';
import { DocumentsModule } from '../documents/documents.module';
import { ServicePrincipalReadController } from './service-principal-read.controller';
import { ServicePrincipalReadService } from './service-principal-read.service';
import { PublicDocumentArtifactsController } from './public-document-artifacts.controller';
import { InboxExtractionActionsModule } from '../inbox/inbox-extraction-actions.module';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BalancesModule } from '../balances/balances.module';
import { CompaniesModule } from '../companies/companies.module';
import { LogisticsModule } from '../logistics/logistics.module';
import { ProcurementModule } from '../procurement/procurement.module';
import { ProductsModule } from '../products/products.module';
import { QuotationsModule } from '../quotations/quotations.module';
import { ReportsModule } from '../reports/reports.module';
import { RfqsModule } from '../rfqs/rfqs.module';
import { SalesOrdersModule } from '../sales-orders/sales-orders.module';
import { TasksModule } from '../tasks/tasks.module';
import { InboxModule } from '../inbox/inbox.module';
import { OperationalApiController } from './operational-api.controller';
import { SalesOrderStatusService } from './sales-order-status.service';
import { PublicApiController } from './public-api.controller';
import { PublicInboxController } from './public-inbox.controller';
import { SettingsModule } from '../settings/settings.module';
import { PublicEmailExtractionSettingsController } from './public-email-extraction-settings.controller';
import { InventoryModule } from '../inventory/inventory.module';
import { PublicInventoryActionsController } from './public-inventory-actions.controller';

@Module({
  imports: [
    DocumentsModule,
    ReferencesModule,
    AuthModule,
    BalancesModule,
    CompaniesModule,
    LogisticsModule,
    ProcurementModule,
    ProductsModule,
    QuotationsModule,
    ReportsModule,
    RfqsModule,
    SalesOrdersModule,
    TasksModule,
    InboxModule,
    InboxExtractionActionsModule,
    SettingsModule,
    InventoryModule,
  ],
  controllers: [PublicSupplierResponseController, PublicReferenceDataController, ServicePrincipalReadController, PublicDocumentArtifactsController, PublicApiController, OperationalApiController, PublicInboxController, PublicEmailExtractionSettingsController, PublicInventoryActionsController],
  providers: [SalesOrderStatusService, ServicePrincipalReadService],
})
export class PublicApiModule {}

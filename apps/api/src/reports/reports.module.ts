import { Module } from '@nestjs/common';
import { AlertsModule } from '../alerts/alerts.module';
import { AuthModule } from '../auth/auth.module';
import { BalancesModule } from '../balances/balances.module';
import { CurrenciesModule } from '../currencies/currencies.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { CaptureModule } from '../capture/capture.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LogisticsModule } from '../logistics/logistics.module';
import { QuotationsModule } from '../quotations/quotations.module';
import { RfqsModule } from '../rfqs/rfqs.module';
import { SalesOrdersModule } from '../sales-orders/sales-orders.module';
import { VatModule } from '../vat/vat.module';
import { WorkItemsModule } from '../work-items/work-items.module';
import { MeetingReportController } from './meeting-report.controller';
import { MeetingReportService } from './meeting-report.service';
import { MeetingShipmentsService } from './meeting-shipments.service';
import { MeetingClassificationService } from './meeting-classification.service';
import { MeetingFunnelService } from './meeting-funnel.service';
import { ReportsController } from './reports.controller';
import { ManagementPictureService } from './management-picture.service';
import { ReportsService } from './reports.service';
import { ReportsExportService } from './reports-export.service';
import { TradeAnalyticsService } from './trade-analytics.service';
import { TradeAnalyticsController } from './trade-analytics.controller';

import { CashAnalyticsService } from './cash-analytics.service';

import { StockAnalyticsService } from './stock-analytics.service';

import { FunnelAnalyticsService } from './funnel-analytics.service';

@Module({
  imports: [
    AuthModule,
    AlertsModule,
    BalancesModule,
    CaptureModule,
    CurrenciesModule,
    IntegrationsModule,
    InventoryModule,
    LogisticsModule,
    RfqsModule,
    QuotationsModule,
    SalesOrdersModule,
    VatModule,
    WorkItemsModule,
  ],
  controllers: [ReportsController, TradeAnalyticsController, MeetingReportController],
  providers: [
    MeetingReportService,
    MeetingShipmentsService,
    MeetingClassificationService,
    MeetingFunnelService,
    FunnelAnalyticsService,
    StockAnalyticsService,
    CashAnalyticsService,
    ReportsService,
    ReportsExportService,
    ManagementPictureService,
    TradeAnalyticsService,
  ],
  exports: [ReportsService],
})
export class ReportsModule {}

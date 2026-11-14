import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CompaniesModule } from '../companies/companies.module';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { BalancesModule } from '../balances/balances.module';
import { AlertsModule } from '../alerts/alerts.module';

// config
import { IntegrationConfigService } from './config/integration-config.service';
import { IntegrationConfigController } from './config/integration-config.controller';

// icount
import { ICountClient } from './icount/icount.client';

// sync
import { SyncService } from './sync/sync.service';
import { SyncController } from './sync/sync.controller';
import { ICountSyncSchedulerService } from './sync/icount-sync-scheduler.service';

// billing
import { BillingService } from './billing/billing.service';
import { BillingController } from './billing/billing.controller';
import { FiscalDocumentService } from './billing/fiscal-document.service';

@Module({
  imports: [AuthModule, CompaniesModule, BalancesModule, AlertsModule],
  controllers: [
    IntegrationConfigController,
    SyncController,
    BillingController,
  ],
  providers: [
    AuthGuard,
    PermissionsGuard,
    ICountClient,
    IntegrationConfigService,
    SyncService,
    ICountSyncSchedulerService,
    BillingService,
    FiscalDocumentService,
  ],
  exports: [
    BillingService,
    FiscalDocumentService,
    IntegrationConfigService,
  ],
})
export class IntegrationsModule {}

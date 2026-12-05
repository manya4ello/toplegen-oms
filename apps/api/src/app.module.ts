import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CommonModule } from './common/common.module';
import { RequestContextMiddleware } from './common/request-context.middleware';
import { TenantInjectionMiddleware } from './common/tenant-injection.middleware';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { ClientIpThrottlerGuard } from './security/client-ip-throttler.guard';
import { TenantGuard } from './common/tenant.guard';
import { AlertsModule } from './alerts/alerts.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { BalancesModule } from './balances/balances.module';
import { ClaimsModule } from './claims/claims.module';
import { CurrenciesModule } from './currencies/currencies.module';
import { AttachmentsModule } from './attachments/attachments.module';
import { ReturnsModule } from './returns/returns.module';
import { LandedCostModule } from './landed-cost/landed-cost.module';
import { CompaniesModule } from './companies/companies.module';
import { ContractsModule } from './contracts/contracts.module';
import { DatabaseModule } from './database/database.module';
import { DocumentGenerationModule } from './document-generation/document-generation.module';
import { DocumentsModule } from './documents/documents.module';
import { EmailModule } from './email/email.module';
import { InboxModule } from './inbox/inbox.module';
import { InboxExtractionActionsModule } from './inbox/inbox-extraction-actions.module';
import { InventoryModule } from './inventory/inventory.module';
import { LogisticsModule } from './logistics/logistics.module';
import { ProcurementModule } from './procurement/procurement.module';
import { ProductsModule } from './products/products.module';
import { QuotationsModule } from './quotations/quotations.module';
import { ReferencesModule } from './references/references.module';
import { ReportsModule } from './reports/reports.module';
import { RfqsModule } from './rfqs/rfqs.module';
import { SalesOrdersModule } from './sales-orders/sales-orders.module';
import { SeedIntegrityService } from './seed-integrity.service';
import { MessengerModule } from './messenger/messenger.module';
import { NotificationsModule } from './notifications/notifications.module';
import { CommunicationModule } from './communication/communication.module';
import { PortalModule } from './portal/portal.module';
import { PriceListsModule } from './price-lists/price-lists.module';
import { PricingModule } from './pricing/pricing.module';
import { TrialsModule } from './trials/trials.module';
import { UsersModule } from './users/users.module';
import { MigrationModule } from './migration/migration.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { SettingsModule } from './settings/settings.module';
import { HealthModule } from './health/health.module';
import { TenantsModule } from './tenants/tenants.module';
import { AdminModule } from './admin/admin.module';
import { SearchModule } from './search/search.module';
import { PricingEngineModule } from './pricing-engine/pricing-engine.module';
import { SupportModule } from './support/support.module';
import { WorkItemsModule } from './work-items/work-items.module';
import { EventsModule } from './events/events.module';
import { HelpModule } from './help/help.module';
import { PrivacyComplianceModule } from './privacy-compliance/privacy-compliance.module';
import { SecurityComplianceModule } from './security-compliance/security-compliance.module';
import { LegalDocumentsModule } from './legal-documents/legal-documents.module';
import { PiiErasureModule } from './pii-erasure/pii-erasure.module';
import { RetentionPolicyModule } from './retention-policy/retention-policy.module';
import { VatModule } from './vat/vat.module';
import { AiModule } from './ai/ai.module';
import { AgentModule } from './ai/agent/agent.module';
import { InternalAuthModule } from './internal-auth/internal-auth.module';
import { LandingModule } from './landing/landing.module';
import { TasksModule } from './tasks/tasks.module';
import { HandoffsModule } from './handoffs/handoffs.module';
import { NavigationModule } from './navigation/navigation.module';
import { SavedViewsModule } from './saved-views/saved-views.module';
import { RegistrationModule } from './registration/registration.module';
import { WikiModule } from './wiki/wiki.module';
import { StorageQuotaModule } from './storage-quota/storage-quota.module';
import { SecurityModule } from './security/security.module';
import { TestUtilsModule } from './test-utils/test-utils.module';
import { PublicApiModule } from './public-api/public-api.module';
import { CaptureModule } from './capture/capture.module';

const isPlaywrightE2e =
  process.env.NODE_ENV !== 'production' && process.env.PLAYWRIGHT_E2E === 'true';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    // Browser smoke visits the entire app from one local IP. Keep production
    // protection unchanged while preventing the explicit E2E harness from
    // invalidating its own session halfway through the route inventory.
    ThrottlerModule.forRoot([
      { ttl: 60_000, limit: isPlaywrightE2e ? 10_000 : 60 },
    ]),
    CommonModule,
    AuthModule,
    DatabaseModule,
    AlertsModule,
    BalancesModule,
    ClaimsModule,
    AttachmentsModule,
    ReturnsModule,
    UsersModule,
    ReferencesModule,
    ReportsModule,
    CompaniesModule,
    ContractsModule,
    DocumentGenerationModule,
    DocumentsModule,
    ProductsModule,
    EmailModule,
    InboxModule,
    InboxExtractionActionsModule,
    RfqsModule,
    QuotationsModule,
    SalesOrdersModule,
    ProcurementModule,
    LogisticsModule,
    InventoryModule,
    TrialsModule,
    PriceListsModule,
    PricingModule,
    CurrenciesModule,
    LandedCostModule,
    MessengerModule,
    NotificationsModule,
    CommunicationModule,
    PortalModule,
    MigrationModule,
    IntegrationsModule,
    SettingsModule,
    HealthModule,
    TenantsModule,
    AdminModule,
    SearchModule,
    PricingEngineModule,
    SupportModule,
    WorkItemsModule,
    EventsModule,
    HelpModule,
    PrivacyComplianceModule,
    SecurityComplianceModule,
    LegalDocumentsModule,
    PiiErasureModule,
    RetentionPolicyModule,
    VatModule,
    AiModule,
    AgentModule,
    InternalAuthModule,
    TasksModule,
    HandoffsModule,
    NavigationModule,
    SavedViewsModule,
    LandingModule,
    RegistrationModule,
    WikiModule,
    StorageQuotaModule,
    SecurityModule,
    PublicApiModule,
    CaptureModule,
    // Test-only endpoints (POST /test/setup, /test/teardown, etc.) are only
    // mounted when TEST_CLEANUP_SECRET is set. Production (.env.production)
    // never sets it, so the controller is absent from the route table — even
    // if the per-request secret check were ever bypassed.
    ...(process.env.NODE_ENV !== 'production' && process.env.TEST_CLEANUP_SECRET ? [TestUtilsModule] : []),
  ],
  controllers: [AppController],
  providers: [
    AppService,
    SeedIntegrityService,
    // Apply ThrottlerGuard globally so @Throttle() decorators work on any route
    { provide: APP_GUARD, useClass: ClientIpThrottlerGuard },
    // Block requests from tenants with expired trial or blocked status
    { provide: APP_GUARD, useClass: TenantGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestContextMiddleware, TenantInjectionMiddleware).forRoutes('*');
  }
}

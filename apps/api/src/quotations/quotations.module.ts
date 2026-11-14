import { Module, forwardRef } from '@nestjs/common';
import { AlertsModule } from '../alerts/alerts.module';
import { AuthModule } from '../auth/auth.module';
import { CurrenciesModule } from '../currencies/currencies.module';
import { DocumentGenerationModule } from '../document-generation/document-generation.module';
import { OutboundEmailModule } from '../email/outbound-email.module';
import { HandoffsModule } from '../handoffs/handoffs.module';
import { PricingModule } from '../pricing/pricing.module';
import { RfqsModule } from '../rfqs/rfqs.module';
import { SalesOrdersModule } from '../sales-orders/sales-orders.module';
import { UsersModule } from '../users/users.module';
import { VatModule } from '../vat/vat.module';
import { QuotationsController } from './quotations.controller';
import { QuotationDeliveryService } from './quotation-delivery.service';
import { QuotationsService } from './quotations.service';

@Module({
  imports: [
    AuthModule,
    forwardRef(() => AlertsModule),
    CurrenciesModule,
    forwardRef(() => DocumentGenerationModule),
    HandoffsModule,
    OutboundEmailModule,
    RfqsModule,
    UsersModule,
    PricingModule,
    forwardRef(() => SalesOrdersModule),
    VatModule,
  ],
  controllers: [QuotationsController],
  providers: [QuotationsService, QuotationDeliveryService],
  exports: [QuotationsService, QuotationDeliveryService],
})
export class QuotationsModule {}

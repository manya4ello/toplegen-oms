import { Module, forwardRef } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LogisticsModule } from '../logistics/logistics.module';
import { QuotationsModule } from '../quotations/quotations.module';
import { SalesOrdersModule } from '../sales-orders/sales-orders.module';
import { UsersModule } from '../users/users.module';
import { SettingsModule } from '../settings/settings.module';
import { VatModule } from '../vat/vat.module';
import { DocumentGenerationController } from './document-generation.controller';
import { DocumentGenerationService } from './document-generation.service';
import { DocumentPdfRenderer } from './document-pdf.renderer';
import { LanguagePolicyService } from './language-policy.service';

@Module({
  imports: [
    AuthModule,
    UsersModule,
    forwardRef(() => QuotationsModule),
    SettingsModule,
    forwardRef(() => SalesOrdersModule),
    LogisticsModule,
    VatModule,
  ],
  controllers: [DocumentGenerationController],
  providers: [
    DocumentGenerationService,
    DocumentPdfRenderer,
    LanguagePolicyService,
  ],
  exports: [DocumentGenerationService, LanguagePolicyService],
})
export class DocumentGenerationModule {}

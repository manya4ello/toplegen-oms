import { Module, forwardRef } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AlertsModule } from '../alerts/alerts.module';
import { HandoffsModule } from '../handoffs/handoffs.module';
import { LandedCostModule } from '../landed-cost/landed-cost.module';
import { QuotationsModule } from '../quotations/quotations.module';
import { UsersModule } from '../users/users.module';
import { PortalModule } from '../portal/portal.module';
import { CompaniesModule } from '../companies/companies.module';
import { AttachmentsModule } from '../attachments/attachments.module';
import { ExternalIntakeModule } from '../external-intake/external-intake.module';
import { SalesOrdersController } from './sales-orders.controller';
import { SalesOrdersService } from './sales-orders.service';
import { CustomerPoBuyerController } from './customer-po-buyer.controller';
import { CustomerPoBuyerService } from './customer-po-buyer.service';
import { CustomerPoImportController } from './customer-po-import.controller';
import { CustomerPoImportService } from './customer-po-import.service';
import { SalesOrderDocumentaryLinksController } from './sales-order-documentary-links.controller';
import { SalesOrderDocumentaryLinksService } from './sales-order-documentary-links.service';
import { SUPPLIER_PDF_PARSER, SupplierDocumentExtractionService } from '../procurement/supplier-document-extraction.service';
import { configuredSupplierPdfParser } from '../procurement/supplier-pdf-worker.client';

@Module({
  imports: [AuthModule, UsersModule, CompaniesModule, AttachmentsModule, ExternalIntakeModule, forwardRef(() => AlertsModule), HandoffsModule, LandedCostModule, forwardRef(() => QuotationsModule), forwardRef(() => PortalModule)],
  controllers: [SalesOrdersController, CustomerPoImportController, CustomerPoBuyerController, SalesOrderDocumentaryLinksController],
  providers: [
    SalesOrdersService, CustomerPoImportService, CustomerPoBuyerService, SalesOrderDocumentaryLinksService,
    SupplierDocumentExtractionService, { provide: SUPPLIER_PDF_PARSER, useFactory: configuredSupplierPdfParser },
  ],
  exports: [SalesOrdersService],
})
export class SalesOrdersModule {}

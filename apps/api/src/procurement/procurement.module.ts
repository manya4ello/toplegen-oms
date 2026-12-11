import { DirectTradeDraftService } from './direct-trade-draft.service';
import { DirectTradeContractController } from './direct-trade-contract.controller';
import { Module, forwardRef } from '@nestjs/common';
import { AlertsModule } from '../alerts/alerts.module';
import { AuthModule } from '../auth/auth.module';
import { CompaniesModule } from '../companies/companies.module';
import { CurrenciesModule } from '../currencies/currencies.module';
import { HandoffsModule } from '../handoffs/handoffs.module';
import { SalesOrdersModule } from '../sales-orders/sales-orders.module';
import { UsersModule } from '../users/users.module';
import { TasksModule } from '../tasks/tasks.module';
import { EmailConnectorAccessModule } from '../email/email-connector-access.module';
import { DirectTradeSourceMailService } from './direct-trade-source-mail';
import { OutboundEmailModule } from '../email/outbound-email.module';
import { AiModule } from '../ai/ai.module';
import { AttachmentsModule } from '../attachments/attachments.module';
import { ProcurementController } from './procurement.controller';
import { ProcurementService } from './procurement.service';
import { ProcurementComparisonService } from './comparison.service';
import { SalesOrderDemandSourcingService } from './sales-order-demand-sourcing.service';
import { ProcurementSourcingService } from './sourcing.service';
import { SupplierInquiryDeliveryService } from './supplier-inquiry-delivery.service';
import {
  SUPPLIER_PDF_PARSER,
  SupplierDocumentExtractionService,
} from './supplier-document-extraction.service';
import { configuredSupplierPdfParser } from './supplier-pdf-worker.client';
import { SupplierResponseEvidenceService } from './supplier-response-evidence.service';
import {
  OpenAiSupplierResponseOcrProvider,
  SupplierResponseOcrProvider,
} from './supplier-response-ocr.provider';
import {
  ClamdSupplierEvidenceMalwareScanner,
  SupplierEvidenceMalwareScanner,
} from './supplier-evidence-malware-scanner';
import { SupplierEvidenceRetentionSweepService } from './supplier-evidence-retention-sweep.service';
import { PurchaseOrderCommitmentService } from './purchase-order-commitment.service';
import { DirectTradeModeController } from './direct-trade-mode.controller';
import { DirectTradeModeService } from './direct-trade-mode.service';
import { DirectTradeRecordService } from './direct-trade-record.service';
import { PurchaseOrderReceiptImportService } from './purchase-order-receipt-import.service';
import { PurchaseOrderReceiptReversalService } from './purchase-order-receipt-reversal.service';
import { InventoryModule } from '../inventory/inventory.module';
import { ExternalIntakeModule } from '../external-intake/external-intake.module';
import { ExternalPurchaseOrderService } from './external-purchase-order.service';
import { ExternalPurchaseOrderController } from './external-purchase-order.controller';
import { SupplierQualificationController } from './supplier-qualification.controller';

import { DirectTradePaymentController } from './direct-trade-payment.controller';
import { DirectTradePaymentService } from './direct-trade-payment';
import { BalancesModule } from '../balances/balances.module';

@Module({
  imports: [
    forwardRef(() => BalancesModule),
    ExternalIntakeModule,
    forwardRef(() => AlertsModule),
    AiModule,
    AttachmentsModule,
    AuthModule,
    CompaniesModule,
    CurrenciesModule,
    HandoffsModule,
    forwardRef(() => InventoryModule),
    OutboundEmailModule,
    EmailConnectorAccessModule,
    SalesOrdersModule,
    TasksModule,
    UsersModule,
  ],
  controllers: [DirectTradeContractController, DirectTradePaymentController, DirectTradeModeController, ProcurementController, ExternalPurchaseOrderController, SupplierQualificationController],
  providers: [
    DirectTradePaymentService,
    DirectTradeModeService,
    ExternalPurchaseOrderService,
    ProcurementService,
    ProcurementComparisonService,
    SalesOrderDemandSourcingService,
    ProcurementSourcingService,
    PurchaseOrderCommitmentService,
    DirectTradeRecordService,
    DirectTradeDraftService,
    DirectTradeSourceMailService,
    PurchaseOrderReceiptImportService,
    PurchaseOrderReceiptReversalService,
    SupplierInquiryDeliveryService,
    {
      provide: SUPPLIER_PDF_PARSER,
      useFactory: configuredSupplierPdfParser,
    },
    SupplierDocumentExtractionService,
    {
      provide: SupplierEvidenceMalwareScanner,
      useFactory: () => new ClamdSupplierEvidenceMalwareScanner(),
    },
    SupplierResponseEvidenceService,
    SupplierEvidenceRetentionSweepService,
    OpenAiSupplierResponseOcrProvider,
    {
      provide: SupplierResponseOcrProvider,
      useExisting: OpenAiSupplierResponseOcrProvider,
    },
  ],
  exports: [
    ExternalPurchaseOrderService,
    ProcurementService,
    ProcurementComparisonService,
    ProcurementSourcingService,
    PurchaseOrderCommitmentService,
    DirectTradeRecordService,
    DirectTradeDraftService,
    PurchaseOrderReceiptImportService,
    PurchaseOrderReceiptReversalService,
    SupplierInquiryDeliveryService,
    SupplierDocumentExtractionService,
    SupplierEvidenceMalwareScanner,
    SupplierResponseEvidenceService,
  ],
})
export class ProcurementModule {}

import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CompaniesModule } from '../companies/companies.module';
import { AiModule } from '../ai/ai.module';
import { DatabaseModule } from '../database/database.module';
import { UsersModule } from '../users/users.module';
import { EventsModule } from '../events/events.module';
import {
  InboxController,
  SupplierResponseController,
  SupplierOfferRevisionController,
  InboxCleanupController,
} from './inbox.controller';
import { InboxExtractionController } from './inbox-extraction.controller';
import { InboxService } from './inbox.service';
import { InboxWorkMatchService } from './inbox-work-match.service';
import { InboxClassifierService } from './inbox-classifier.service';
import { InboxDraftService } from './inbox-draft.service';
import { EmailDraftService } from '../communication/email-draft.service';
import { EmailDraftController } from '../communication/email-draft.controller';
import { InboxEntityLinkService } from './inbox-entity-link.service';
import { InboxSupplierParserService } from './inbox-supplier-parser.service';
import { InboxSupplierOfferWorkflowService } from './inbox-supplier-offer-workflow.service';
import { ProcurementModule } from '../procurement/procurement.module';
import { CaptureModule } from '../capture/capture.module';
import { CurrenciesModule } from '../currencies/currencies.module';
import { TasksModule } from '../tasks/tasks.module';
import { InboxEmailAttachmentService } from './inbox-email-attachment.service';
import { InboundEmailAttachmentStorageService } from '../attachments/inbound-email-attachment-storage.service';
import { AttachmentsModule } from '../attachments/attachments.module';
import { CommunicationModule } from '../communication/communication.module';
import { InboundEmailContentSafetyService } from './inbound-email-content-safety.service';
import { EmailConnectorAccessModule } from '../email/email-connector-access.module';
import { InboxMachineMessagePolicyService } from './inbox-machine-message-policy.service';
import { InboxOutcomeService } from './inbox-outcome.service';
import { InboxCleanupService } from './inbox-cleanup.service';
import { InboxExtractionService } from './inbox-extraction.service';
import { InboxExtractionReviewService } from './inbox-extraction-review.service';
import { InboxExtractionSourceService } from './extraction/inbox-extraction-source.service';
import { InboxDocxSourceService } from './extraction/inbox-docx-source.service';
import { InboxLegacyWordSourceService } from './extraction/inbox-legacy-word-source.service';
import { InboxOcrProvider } from './extraction/inbox-ocr.provider';
import { RemoteLegacyWordParser } from '../common/legacy-word-worker.client';
import { SettingsModule } from '../settings/settings.module';
import { ProductMatcherService } from './extraction/product-matcher.service';
import { CompanyMatcherService } from './extraction/company-matcher.service';
import { InboxCandidateRerankProvider } from './extraction/inbox-candidate-rerank.provider';

import { InboxExtractionAutomationController } from './inbox-extraction-automation.controller';
import { InboxExtractionQueueService } from './extraction/inbox-extraction-queue.service';
import { InboxExtractionWorkerService } from './extraction/inbox-extraction-worker.service';

@Module({
  imports: [
    AiModule,
    SettingsModule,
    AuthModule,
    CaptureModule,
    CompaniesModule,
    CurrenciesModule,
    DatabaseModule,
    UsersModule,
    EventsModule,
    TasksModule,
    ProcurementModule,
    AttachmentsModule,
    CommunicationModule,
    EmailConnectorAccessModule,
  ],
  controllers: [
    EmailDraftController,
    InboxController,
    SupplierResponseController,
    SupplierOfferRevisionController,
    InboxCleanupController,
    InboxExtractionController,
    InboxExtractionAutomationController,
  ],
  providers: [
    EmailDraftService,
    {
      provide: RemoteLegacyWordParser,
      useFactory: () => new RemoteLegacyWordParser(),
    },
    InboxService,
    InboxClassifierService,
    InboxExtractionQueueService,
    InboxExtractionWorkerService,
    InboxWorkMatchService,
    InboxDraftService,
    InboxEntityLinkService,
    InboxSupplierParserService,
    InboxSupplierOfferWorkflowService,
    InboxEmailAttachmentService,
    InboundEmailAttachmentStorageService,
    InboundEmailContentSafetyService,
    InboxMachineMessagePolicyService,
    InboxOutcomeService,
    InboxCleanupService,
    InboxExtractionService,
    InboxExtractionReviewService,
    ProductMatcherService,
    CompanyMatcherService,
    InboxCandidateRerankProvider,
    InboxExtractionSourceService,
    InboxDocxSourceService,
    InboxLegacyWordSourceService,
    InboxOcrProvider,
  ],
  exports: [
    InboxSupplierOfferWorkflowService,
    InboxService,
    InboxExtractionService,
    InboxExtractionReviewService,
    InboxOutcomeService,
    InboxEntityLinkService,
    InboundEmailContentSafetyService,
  ],
})
export class InboxModule {}

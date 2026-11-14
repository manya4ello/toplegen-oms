import { MessengerModule } from '../messenger/messenger.module';
import { PiiErasureJournalService } from './pii-erasure-journal.service';
import { PiiMessengerErasureService } from './pii-messenger-erasure.service';
import { Module } from '@nestjs/common';
import { QuotationsModule } from '../quotations/quotations.module';
import { AuthModule } from '../auth/auth.module';
import { UsersModule } from '../users/users.module';
import { PiiErasureController } from './pii-erasure.controller';
import { PiiErasureService } from './pii-erasure.service';
import { PiiErasureAssessmentService } from './pii-erasure-assessment.service';
import { PiiResidualErasureController } from './pii-residual-erasure.controller';
import { PiiResidualErasureService } from './pii-residual-erasure.service';
import { PiiFileErasureService } from './pii-file-erasure.service';
import { PiiPortalErasureService } from './pii-portal-erasure.service';
import { PiiIdentityErasureService } from './pii-identity-erasure.service';
import { RfqsModule } from '../rfqs/rfqs.module';
import { InboxModule } from '../inbox/inbox.module';
import { EmailConnectorAccessModule } from '../email/email-connector-access.module';

@Module({
  imports: [QuotationsModule, MessengerModule, AuthModule, UsersModule, RfqsModule, InboxModule, EmailConnectorAccessModule],
  controllers: [PiiErasureController, PiiResidualErasureController],
  providers: [PiiErasureJournalService, PiiMessengerErasureService, PiiErasureService, PiiErasureAssessmentService, PiiResidualErasureService, PiiFileErasureService, PiiIdentityErasureService, PiiPortalErasureService],
  exports: [PiiErasureService, PiiErasureJournalService],
})
export class PiiErasureModule {}


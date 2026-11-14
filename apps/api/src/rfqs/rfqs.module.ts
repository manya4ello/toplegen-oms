import { Module, forwardRef } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { InboxModule } from '../inbox/inbox.module';
import { UsersModule } from '../users/users.module';
import { AlertsModule } from '../alerts/alerts.module';
import { HandoffsModule } from '../handoffs/handoffs.module';
import { RfqsController } from './rfqs.controller';
import { RfqsService } from './rfqs.service';
import { CaptureModule } from '../capture/capture.module';
import { EmailConnectorAccessModule } from '../email/email-connector-access.module';

@Module({
  imports: [AuthModule, CaptureModule, EmailConnectorAccessModule, forwardRef(() => InboxModule), UsersModule, forwardRef(() => AlertsModule), HandoffsModule],
  controllers: [RfqsController],
  providers: [RfqsService],
  exports: [RfqsService],
})
export class RfqsModule {}

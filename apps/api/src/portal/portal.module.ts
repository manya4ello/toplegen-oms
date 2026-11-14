import { MessengerModule } from '../messenger/messenger.module';
import { PortalTelegramLinkService } from './portal-telegram-link.service';
import { PortalTelegramController, PortalTelegramWebhookController } from './portal-telegram.controller';
import { Module, forwardRef } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { QuotationsModule } from '../quotations/quotations.module';
import { AttachmentsModule } from '../attachments/attachments.module';
import {
  PortalApiTokensController,
  PortalAuthController,
  PortalController,
  PortalInviteController,
  PortalPublicApiController,
} from './portal.controller';
import { PortalAuthService } from './portal-auth.service';
import { PortalAuthGuard } from './portal-auth.guard';
import { PortalService } from './portal.service';
import { PortalNotificationService } from './portal-notification.service';
import { PortalIdempotencyService } from './portal-idempotency.service';
import { CaptureModule } from '../capture/capture.module';
import { DocumentsModule } from '../documents/documents.module';

@Module({
  imports: [forwardRef(() => MessengerModule), AuthModule, CaptureModule, DatabaseModule, forwardRef(() => QuotationsModule), AttachmentsModule, DocumentsModule],
  controllers: [
    PortalAuthController,
    PortalTelegramController, PortalTelegramWebhookController,
    PortalController,
    PortalInviteController,
    PortalPublicApiController,
    PortalApiTokensController,
  ],
  providers: [
    PortalAuthService,
    PortalTelegramLinkService,
    PortalAuthGuard,
    PortalService,
    PortalNotificationService,
    PortalIdempotencyService,
  ],
  exports: [PortalAuthService, PortalNotificationService],
})
export class PortalModule {}

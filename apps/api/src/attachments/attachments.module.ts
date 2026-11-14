import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { UsersModule } from '../users/users.module';
import { StorageQuotaModule } from '../storage-quota/storage-quota.module';
import { AttachmentsController } from './attachments.controller';
import { AttachmentsService } from './attachments.service';
import { EmailConnectorAccessModule } from '../email/email-connector-access.module';

@Module({
  imports: [
    AuthModule,
    UsersModule,
    StorageQuotaModule,
    EmailConnectorAccessModule,
  ],
  controllers: [AttachmentsController],
  providers: [AttachmentsService],
  exports: [AttachmentsService],
})
export class AttachmentsModule {}

import { TelegramBindingService } from './telegram-binding.service';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { UsersModule } from '../users/users.module';
import { InboxModule } from '../inbox/inbox.module';
import { MessengerController } from './messenger.controller';
import { MessengerService } from './messenger.service';
import { CaptureModule } from '../capture/capture.module';

@Module({
  imports: [AuthModule, CaptureModule, UsersModule, InboxModule],
  controllers: [MessengerController],
  providers: [MessengerService, TelegramBindingService],
  exports: [MessengerService, TelegramBindingService],
})
export class MessengerModule {}

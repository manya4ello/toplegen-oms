import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { UsersModule } from '../users/users.module';
import { EventsController } from './events.controller';
import { SseConnectionLimitService } from './sse-connection-limit.service';
import { SseService } from './sse.service';

@Module({
  imports: [AuthModule, UsersModule],
  controllers: [EventsController],
  providers: [SseService, SseConnectionLimitService],
  exports: [SseService],
})
export class EventsModule {}

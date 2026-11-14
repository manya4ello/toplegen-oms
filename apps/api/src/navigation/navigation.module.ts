import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { InboxModule } from '../inbox/inbox.module';
import { RfqsModule } from '../rfqs/rfqs.module';
import { AlertsModule } from '../alerts/alerts.module';
import { TasksModule } from '../tasks/tasks.module';
import { SupportModule } from '../support/support.module';
import { ClaimsModule } from '../claims/claims.module';
import { NavigationController } from './navigation.controller';

@Module({
  imports: [AuthModule, InboxModule, RfqsModule, AlertsModule, TasksModule, SupportModule, ClaimsModule],
  controllers: [NavigationController],
})
export class NavigationModule {}
